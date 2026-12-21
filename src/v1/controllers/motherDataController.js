import mongoose from "mongoose";
import ChecklistItem, { ChecklistLog } from "../../models/ChecklistItem.js";
import JournalEntry from "../../models/JournalEntry.js";
import Meal from "../../models/Meal.js";
import MedicationReminder from "../../models/MedicationReminder.js";
import Vital from "../../models/Vital.js";
import { sendSuccess } from "../../utils/problem.js";
import { notFound, resolveMotherScope } from "../utils/access.js";
import { makeCrud } from "../utils/crudFactory.js";
import { getTimeZone, localDay, relativeLabel } from "../services/dates.js";
import { ensureMotherData, parseTimeOfDay } from "../services/motherData.js";
import { ensureActivePregnancy } from "../services/pregnancy.js";
import { formatVital } from "../services/vitalsFormat.js";

const id = (d) => d._id;

// ---- medication reminders (mother + partner can read) ----------------------------------------
export const reminders = makeCrud({
  Model: MedicationReminder, label: "Medication reminder", sort: { createdAt: 1 },
  serialize: (d) => ({ id: id(d), title: d.title, dosage: d.dosage, timeLabel: d.timeLabel, timeOfDay: d.timeOfDay, timeZone: d.timeZone, startDate: d.startDate, endDate: d.endDate, enabled: d.enabled, createdAt: d.createdAt, updatedAt: d.updatedAt }),
  listFilter: (q) => (q.enabled === undefined ? {} : { enabled: q.enabled }),
  toCreate: async (b, { motherId }) => ({ ...b, timeOfDay: b.timeOfDay ?? parseTimeOfDay(b.timeLabel), timeZone: b.timeZone || (await getTimeZone(motherId)) }),
  toUpdate: async (b) => ({ ...b, ...(b.timeLabel !== undefined && b.timeOfDay === undefined ? { timeOfDay: parseTimeOfDay(b.timeLabel) } : {}) }),
});

// ---- vitals (private: mother only) -----------------------------------------------------------
const serializeVital = (v) => ({
  id: id(v), measuredAt: v.measuredAt, systolic: v.systolic, diastolic: v.diastolic, weightKg: v.weightKg,
  temperatureC: v.temperatureC, hemoglobinGdl: v.hemoglobinGdl, source: v.source, note: v.note,
  display: formatVital(v), corrected: Boolean(v.correctedFrom), createdAt: v.createdAt,
});
export const vitals = makeCrud({
  Model: Vital, label: "Vital reading", privateData: true, sort: { measuredAt: -1 },
  serialize: serializeVital,
  listFilter: (q) => ({ ...(q.from || q.to ? { measuredAt: { ...(q.from ? { $gte: new Date(q.from) } : {}), ...(q.to ? { $lte: new Date(q.to) } : {}) } } : {}) }),
  toCreate: async (b, { motherId }) => ({ ...b, measuredAt: b.measuredAt ? new Date(b.measuredAt) : new Date(), pregnancy: (await ensureActivePregnancy(motherId))?._id ?? null }),
  toUpdate: async (b, current) => {
    const next = { ...b, ...(b.measuredAt ? { measuredAt: new Date(b.measuredAt) } : {}) };
    const merged = { ...current.toObject(), ...next };
    if ([merged.systolic, merged.weightKg, merged.temperatureC, merged.hemoglobinGdl].every((x) => x == null)) return new Error("A reading needs at least one value.");
    if ((merged.systolic == null) !== (merged.diastolic == null)) return new Error("Blood pressure needs both systolic and diastolic.");
    // keep the values being replaced so corrections stay auditable
    next.correctedFrom = { at: new Date(), systolic: current.systolic, diastolic: current.diastolic, weightKg: current.weightKg, temperatureC: current.temperatureC, hemoglobinGdl: current.hemoglobinGdl, note: current.note };
    return next;
  },
});

// ---- meals (private) -------------------------------------------------------------------------
export const meals = makeCrud({
  Model: Meal, label: "Meal", privateData: true, sort: { createdAt: 1 },
  serialize: (m) => ({ id: id(m), category: m.category, meal: m.meal, weight: m.weight, macroA: m.macroA, macroB: m.macroB, macroC: m.macroC, author: m.author }),
  listFilter: (q) => (q.category ? { category: q.category } : {}),
  toCreate: async (b) => b,
  toUpdate: async (b) => b,
});

// ---- journal (private by default) ------------------------------------------------------------
export const journal = makeCrud({
  Model: JournalEntry, label: "Journal entry", privateData: true, sort: { createdAt: -1 },
  serialize: (j) => ({ id: id(j), body: j.body, mood: j.mood, createdAt: j.createdAt, updatedAt: j.updatedAt, createdAtLabel: relativeLabel(j.createdAt) }),
  toCreate: async (b, { motherId }) => ({ ...b, pregnancy: (await ensureActivePregnancy(motherId))?._id ?? null }),
  toUpdate: async (b) => b,
});

// ---- checklist (mother writes; partner can read) ---------------------------------------------
async function logsFor(motherId, date) {
  const logs = await ChecklistLog.find({ mother: motherId, date, completed: true }).select("item").lean();
  return new Set(logs.map((l) => String(l.item)));
}
const serializeItem = (i, done) => ({ id: i._id, key: i.key, label: i.label, iconKey: i.iconKey, order: i.order, isDefault: i.isDefault, completed: done.has(String(i._id)) });

export async function listChecklist(req, res) {
  const motherId = await resolveMotherScope(req, res);
  if (!motherId) return;
  await ensureMotherData(motherId);
  const date = req.validated.query.date || localDay(new Date(), await getTimeZone(motherId));
  const [items, done] = await Promise.all([
    ChecklistItem.find({ mother: motherId, deletedAt: null }).sort({ order: 1, createdAt: 1 }).lean(),
    logsFor(motherId, date),
  ]);
  return sendSuccess(res, { message: "Checklist loaded.", data: items.map((i) => serializeItem(i, done)), meta: { date } });
}

export async function createChecklistItem(req, res) {
  const motherId = await resolveMotherScope(req, res, { write: true });
  if (!motherId) return;
  await ensureMotherData(motherId);
  const last = await ChecklistItem.findOne({ mother: motherId }).sort({ order: -1 }).select("order").lean();
  const item = await ChecklistItem.create({ mother: motherId, key: `custom-${new mongoose.Types.ObjectId()}`, label: req.validated.body.label, iconKey: req.validated.body.iconKey || "", order: (last?.order ?? -1) + 1 });
  return sendSuccess(res, { status: 201, message: "Checklist item created.", data: serializeItem(item, new Set()) });
}

/** PATCH { label?, iconKey?, order?, completed?, date? } — `completed` is the desired state, so retries are safe. */
export async function patchChecklistItem(req, res) {
  const motherId = await resolveMotherScope(req, res, { write: true });
  if (!motherId) return;
  const { completed, date, ...fields } = req.validated.body;
  const item = await ChecklistItem.findOne({ _id: req.validated.params.id, mother: motherId, deletedAt: null });
  if (!item) return notFound(res, req, "Checklist item not found");
  if (Object.keys(fields).length) await item.updateOne({ $set: fields });

  const tz = await getTimeZone(motherId);
  const day = date || localDay(new Date(), tz);
  if (typeof completed === "boolean") {
    await ChecklistLog.updateOne({ item: item._id, date: day }, { $set: { mother: motherId, completed, completedBy: req.account._id } }, { upsert: true });
  }
  const fresh = await ChecklistItem.findById(item._id).lean();
  return sendSuccess(res, { message: "Checklist item updated.", data: serializeItem(fresh, await logsFor(motherId, day)), meta: { date: day } });
}

export async function deleteChecklistItem(req, res) {
  const motherId = await resolveMotherScope(req, res, { write: true });
  if (!motherId) return;
  const item = await ChecklistItem.findOneAndUpdate({ _id: req.validated.params.id, mother: motherId, deletedAt: null }, { $set: { deletedAt: new Date() } });
  if (!item) return notFound(res, req, "Checklist item not found");
  return sendSuccess(res, { message: "Checklist item deleted.", data: { id: item._id } });
}
