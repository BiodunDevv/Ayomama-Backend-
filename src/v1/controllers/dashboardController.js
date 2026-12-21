import { replaceContacts } from "../services/emergencyContacts.js";
import { z } from "zod";
import BlogPost from "../../models/BlogPost.js";
import ChecklistItem, { ChecklistLog } from "../../models/ChecklistItem.js";
import JournalEntry from "../../models/JournalEntry.js";
import Meal from "../../models/Meal.js";
import MedicationReminder from "../../models/MedicationReminder.js";
import MotherProfile from "../../models/MotherProfile.js";
import PartnerProfile from "../../models/PartnerProfile.js";
import Vital from "../../models/Vital.js";
import { sendProblem, sendSuccess } from "../../utils/problem.js";
import { resolveMotherScope, notFound } from "../utils/access.js";
import { getLinkedMotherAccountId } from "../utils/motherContext.js";
import { getTimeZone, localDay } from "../services/dates.js";
import { parseTimeOfDay, ensureMotherData } from "../services/motherData.js";
import { buildMotherSummary } from "../services/motherSummary.js";
import { syncProfileToPregnancy } from "../services/pregnancy.js";
import { parseBloodPressure, parseHemoglobin, parseTemperatureC, parseWeightKg } from "../services/vitalsFormat.js";

function displayName(account, profile) {
  return profile?.fullName || account.email.split("@")[0];
}

export async function getDashboardSummary(req, res) {
  const motherId = await getLinkedMotherAccountId(req.account);
  if (!motherId) {
    return sendProblem(res, req, {
      type: "/problems/forbidden",
      title: "Mother context unavailable",
      status: 403,
      detail: "This account does not have access to a mother dashboard summary.",
      errors: [{ field: "role", code: "mother_context_unavailable" }],
    });
  }

  const [summary, motherProfile, partnerProfile, blogs] = await Promise.all([
    buildMotherSummary(motherId),
    MotherProfile.findOne({ account: motherId }).lean(),
    PartnerProfile.findOne({ linkedMotherAccount: motherId }).lean(),
    BlogPost.find({ status: "published", deletedAt: null }).sort({ publishedAt: -1 }).limit(3).lean(),
  ]);
  if (!summary) return notFound(res, req, "Mother profile not found", "account");

  const motherAccount = req.account.role === "mother" ? req.account : await (await import("../../models/Account.js")).default.findById(motherId).lean();

  return sendSuccess(res, {
    message: "Dashboard summary loaded successfully.",
    data: {
      viewerRole: req.account.role,
      mother: {
        fullName: displayName(motherAccount, motherProfile),
        motherType: summary.motherType,
        dueDate: summary.dueDate,
        babyBirthDate: summary.babyBirthDate,
        babyBirthHospital: summary.babyBirthHospital,
        linkedPartner: partnerProfile ? { fullName: partnerProfile.fullName, relationshipLabel: partnerProfile.relationshipLabel } : null,
      },
      summary,
      nextAppointment: summary.nextAppointment,
      publishedBlogs: blogs.map((b) => ({ id: b._id, title: b.title, excerpt: b.excerpt, category: b.category, coverImage: b.coverImage, publishedAt: b.publishedAt })),
    },
  });
}

/** Legacy toggle kept for the current app. New clients use PATCH /me/checklist-items/:id. */
export async function toggleChecklistItem(req, res) {
  const motherId = await resolveMotherScope(req, res, { write: true });
  if (!motherId) return;
  await ensureMotherData(motherId);

  const ref = req.params.itemId;
  const item = await ChecklistItem.findOne({ mother: motherId, deletedAt: null, $or: [{ key: ref }, ...(ref.match(/^[a-f\d]{24}$/i) ? [{ _id: ref }] : [])] });
  if (!item) return notFound(res, req, "Checklist item not found", "itemId");

  const date = localDay(new Date(), await getTimeZone(motherId));
  const existing = await ChecklistLog.findOne({ item: item._id, date });
  const completed = !(existing?.completed);
  await ChecklistLog.updateOne({ item: item._id, date }, { $set: { mother: motherId, completed, completedBy: req.account._id } }, { upsert: true });

  return sendSuccess(res, { message: "Checklist item updated successfully.", data: { itemId: item.key, completed } });
}

// ---- legacy whole-array PATCH, now validated and reconciled per record --------------------------
const idField = z.string().regex(/^[a-f\d]{24}$/i).optional();
const legacyBody = z.object({
  dueDate: z.string().datetime().nullable().optional().or(z.literal("")),
  babyName: z.string().trim().max(120).optional(),
  medicationReminders: z.array(z.object({
    id: idField, _id: idField, title: z.string().trim().min(1).max(120), dosage: z.string().trim().max(120).optional().default(""),
    timeLabel: z.string().trim().max(20).optional().default(""), startDate: z.string().datetime().nullable().optional(),
    endDate: z.string().datetime().nullable().optional(), enabled: z.boolean().optional().default(true),
  })).max(50).optional(),
  vitalsOverview: z.object({
    bloodPressure: z.string().optional(), weight: z.string().optional(), temperature: z.string().optional(), bloodLevel: z.string().optional(),
  }).optional(),
  nutritionPlan: z.array(z.object({
    id: idField, _id: idField, category: z.enum(["Breakfast", "Lunch", "Dinner", "Snack"]).optional().default("Breakfast"),
    meal: z.string().trim().min(1).max(200), weight: z.string().max(30).optional().default(""),
    macroA: z.string().max(40).optional().default(""), macroB: z.string().max(40).optional().default(""), macroC: z.string().max(40).optional().default(""),
  })).max(100).optional(),
  journalEntries: z.array(z.object({ id: idField, _id: idField, body: z.string().trim().min(1).max(5000) })).max(500).optional(),
  checklistItems: z.array(z.object({
    id: idField, itemId: z.string().trim().min(1).max(60), label: z.string().trim().min(1).max(140), iconKey: z.string().max(40).optional().default(""),
  })).max(50).optional(),
  emergencyContacts: z.array(z.object({
    name: z.string().trim().max(120).optional().default(""), phoneNumber: z.string().trim().max(30).optional().default(""), relationship: z.string().trim().max(60).optional().default(""),
  })).max(10).optional(),
  wellnessActivities: z.array(z.object({
    activityId: z.string().max(60).optional().default(""), title: z.string().max(120).optional().default(""),
    meta: z.string().max(120).optional().default(""), icon: z.string().max(60).optional().default(""), enabled: z.boolean().optional().default(true),
  })).max(30).optional(),
});

/** Make the stored set equal `incoming`: update known ids, create new ones, soft-delete the rest. */
async function reconcile(Model, motherId, incoming, toDoc) {
  const existing = await Model.find({ mother: motherId, deletedAt: null }).select("_id").lean();
  const known = new Set(existing.map((d) => String(d._id)));
  const keep = new Set();
  for (const entry of incoming) {
    const id = entry.id || entry._id;
    if (id && known.has(String(id))) {
      keep.add(String(id));
      await Model.updateOne({ _id: id, mother: motherId }, { $set: toDoc(entry) });
    } else {
      const created = await Model.create({ mother: motherId, ...toDoc(entry) });
      keep.add(String(created._id));
    }
  }
  const drop = [...known].filter((id) => !keep.has(id));
  if (drop.length) await Model.updateMany({ _id: { $in: drop }, mother: motherId }, { $set: { deletedAt: new Date() } });
}

export async function updateDashboardState(req, res) {
  const motherId = await resolveMotherScope(req, res, { write: true });
  if (!motherId) return;

  const parsed = legacyBody.safeParse(req.body || {});
  if (!parsed.success) {
    return sendProblem(res, req, {
      type: "/problems/validation-error", title: "Validation failed", status: 422,
      detail: "One or more fields are invalid.",
      errors: parsed.error.issues.map((i) => ({ field: i.path.join("."), code: i.code, message: i.message })),
    });
  }
  const p = parsed.data;

  let vital = null;
  if (p.vitalsOverview) {
    const bp = p.vitalsOverview.bloodPressure ? parseBloodPressure(p.vitalsOverview.bloodPressure) : null;
    const candidate = {
      ...(bp || {}),
      weightKg: p.vitalsOverview.weight ? parseWeightKg(p.vitalsOverview.weight) : null,
      temperatureC: p.vitalsOverview.temperature ? parseTemperatureC(p.vitalsOverview.temperature) : null,
      hemoglobinGdl: p.vitalsOverview.bloodLevel ? parseHemoglobin(p.vitalsOverview.bloodLevel) : null,
    };
    const bad = [
      ["bloodPressure", p.vitalsOverview.bloodPressure && !bp],
      ["weight", p.vitalsOverview.weight && candidate.weightKg == null],
      ["temperature", p.vitalsOverview.temperature && candidate.temperatureC == null],
      ["bloodLevel", p.vitalsOverview.bloodLevel && candidate.hemoglobinGdl == null],
    ].filter(([, isBad]) => isBad);
    if (bad.length) {
      return sendProblem(res, req, {
        type: "/problems/validation-error", title: "Validation failed", status: 422, detail: "A vital sign could not be read.",
        errors: bad.map(([field]) => ({ field: `vitalsOverview.${field}`, code: "invalid_format" })),
      });
    }
    if ([candidate.systolic, candidate.weightKg, candidate.temperatureC, candidate.hemoglobinGdl].some((x) => x != null)) vital = candidate;
  }

  await ensureMotherData(motherId);

  if (typeof p.dueDate !== "undefined" || typeof p.babyName !== "undefined") {
    const profileSet = {
      ...(typeof p.dueDate !== "undefined" ? { dueDate: p.dueDate || null } : {}),
      ...(typeof p.babyName !== "undefined" ? { babyName: p.babyName } : {}),
    };
    await MotherProfile.updateOne({ account: motherId }, { $set: profileSet });
    await syncProfileToPregnancy(motherId, { ...(typeof p.dueDate !== "undefined" ? { dueDate: p.dueDate || null } : {}), ...(typeof p.babyName !== "undefined" ? { babyName: p.babyName } : {}) });
  }
  if (p.emergencyContacts) await replaceContacts(motherId, p.emergencyContacts);
  if (p.wellnessActivities) await MotherProfile.updateOne({ account: motherId }, { $set: { wellnessActivities: p.wellnessActivities } });

  if (p.medicationReminders) {
    await reconcile(MedicationReminder, motherId, p.medicationReminders, (r) => ({
      title: r.title, dosage: r.dosage, timeLabel: r.timeLabel, timeOfDay: parseTimeOfDay(r.timeLabel),
      startDate: r.startDate || null, endDate: r.endDate || null, enabled: r.enabled,
    }));
  }
  if (p.nutritionPlan) {
    await reconcile(Meal, motherId, p.nutritionPlan, (m) => ({ category: m.category, meal: m.meal, weight: m.weight, macroA: m.macroA, macroB: m.macroB, macroC: m.macroC }));
  }
  if (p.journalEntries) {
    await reconcile(JournalEntry, motherId, p.journalEntries, (j) => ({ body: j.body }));
  }
  if (p.checklistItems) {
    const existing = await ChecklistItem.find({ mother: motherId }).lean();
    const byKey = new Map(existing.map((i) => [i.key, i]));
    const keepKeys = new Set();
    for (const [order, item] of p.checklistItems.entries()) {
      keepKeys.add(item.itemId);
      if (byKey.has(item.itemId)) await ChecklistItem.updateOne({ _id: byKey.get(item.itemId)._id }, { $set: { label: item.label, iconKey: item.iconKey, order, deletedAt: null } });
      else await ChecklistItem.create({ mother: motherId, key: item.itemId, label: item.label, iconKey: item.iconKey, order });
    }
    await ChecklistItem.updateMany({ mother: motherId, key: { $nin: [...keepKeys] }, deletedAt: null }, { $set: { deletedAt: new Date() } });
  }
  if (vital) await Vital.create({ mother: motherId, source: "self", measuredAt: new Date(), ...vital });

  return sendSuccess(res, { message: "Dashboard data updated successfully.", data: await buildMotherSummary(motherId) });
}
