import mongoose from "mongoose";
import Appointment from "../../models/Appointment.js";
import ChecklistItem from "../../models/ChecklistItem.js";
import PartnerUpdate from "../../models/PartnerUpdate.js";
import { emitEvent } from "../../messaging/outbox.js";
import { sendProblem, sendSuccess } from "../../utils/problem.js";
import { notFound } from "../utils/access.js";
import { getLinkedMotherAccountId } from "../utils/motherContext.js";
import { announce } from "./visitController.js";
import { ensureActivePregnancy } from "../services/pregnancy.js";
import { ensureMotherData } from "../services/motherData.js";
import { paginationMeta } from "../validation/common.js";

const DAILY_LIMIT = 20;

const serialize = (u) => ({
  id: u._id, type: u.type, message: u.message, suggestion: u.suggestion, status: u.status, createdAt: u.createdAt, respondedAt: u.respondedAt,
});
const problem = (res, req, status, title, detail, field, code) => sendProblem(res, req, { type: `/problems/${status === 409 ? "conflict" : status === 429 ? "too-many-requests" : "validation-error"}`, title, status, detail, errors: [{ field, code }] });

/** Partner -> linked mother. Content is NOT put on the lock screen; the notice is generic. */
export async function sendPartnerUpdate(req, res) {
  const motherId = await getLinkedMotherAccountId(req.account);
  if (!motherId) return problem(res, req, 409, "Not linked", "Link with a mother before sending updates.", "account", "no_linked_mother");
  const b = req.validated.body;
  const key = String(req.get("Idempotency-Key") || b.idempotencyKey || "").trim() || null;
  if (key) {
    const dup = await PartnerUpdate.findOne({ sender: req.account._id, idempotencyKey: key, deletedAt: null });
    if (dup) return sendSuccess(res, { message: "Update already sent.", data: serialize(dup) });
  }
  if ((await PartnerUpdate.countDocuments({ sender: req.account._id, createdAt: { $gt: new Date(Date.now() - 86_400_000) } })) >= DAILY_LIMIT) {
    return problem(res, req, 429, "Too many updates", "You have sent a lot of updates today. Try again tomorrow.", "update", "rate_limited");
  }
  if (b.type === "appointment_suggestion" && !b.suggestion?.scheduledFor) return problem(res, req, 422, "Validation failed", "An appointment suggestion needs a date.", "suggestion.scheduledFor", "required");
  if (b.type === "checklist_suggestion" && !b.suggestion?.label) return problem(res, req, 422, "Validation failed", "A checklist suggestion needs a label.", "suggestion.label", "required");

  const pregnancy = await ensureActivePregnancy(motherId);
  let update;
  try {
    update = await PartnerUpdate.create({ sender: req.account._id, mother: motherId, pregnancy: pregnancy?._id ?? null, type: b.type, message: b.message, suggestion: b.suggestion || null, status: "sent", idempotencyKey: key });
  } catch (error) {
    if (error?.code === 11000) return sendSuccess(res, { message: "Update already sent.", data: serialize(await PartnerUpdate.findOne({ sender: req.account._id, idempotencyKey: key })) });
    throw error;
  }
  await emitEvent("notification.requested", {
    recipientAccountIds: [String(motherId)], category: "partner_update", title: b.type === "support" ? "A message from your partner" : "A suggestion from your partner",
    body: "Open AYOMAMA to read it.", data: { type: "partner_update", updateId: String(update._id) },
  });
  return sendSuccess(res, { status: 201, message: "Update sent.", data: serialize(update) });
}

/** Partner sees what they sent; mother sees what she received. Everyone else: 403. */
export async function listPartnerUpdates(req, res) {
  const { page, limit, status } = req.validated.query;
  const role = req.account.role;
  if (role !== "partner" && role !== "mother") return sendProblem(res, req, { type: "/problems/forbidden", title: "Forbidden", status: 403, detail: "This account cannot use partner updates.", errors: [{ field: "role", code: "no_access" }] });
  const filter = { deletedAt: null, ...(role === "mother" ? { mother: req.account._id } : { sender: req.account._id }), ...(status ? { status } : {}) };
  const [docs, total, pending] = await Promise.all([
    PartnerUpdate.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    PartnerUpdate.countDocuments(filter),
    role === "mother" ? PartnerUpdate.countDocuments({ mother: req.account._id, deletedAt: null, status: "sent", type: { $ne: "support" } }) : null,
  ]);
  return sendSuccess(res, { message: "Updates loaded.", data: docs.map(serialize), meta: { ...paginationMeta({ page, limit, total }), ...(pending != null ? { pendingSuggestions: pending } : {}) } });
}

/** Partner withdraws something the mother has not answered yet. */
export async function withdrawPartnerUpdate(req, res) {
  const u = await PartnerUpdate.findOneAndUpdate(
    { _id: req.validated.params.id, sender: req.account._id, deletedAt: null, status: "sent" },
    { $set: { deletedAt: new Date(), deletedBy: req.account._id } },
  );
  if (!u) return notFound(res, req, "Update not found, or already answered");
  return sendSuccess(res, { message: "Update withdrawn.", data: { id: u._id } });
}

async function applySuggestion(update, motherId) {
  if (update.type === "checklist_suggestion") {
    await ensureMotherData(motherId);
    const last = await ChecklistItem.findOne({ mother: motherId }).sort({ order: -1 }).select("order").lean();
    const item = await ChecklistItem.create({ mother: motherId, key: `custom-${new mongoose.Types.ObjectId()}`, label: String(update.suggestion.label).slice(0, 140), iconKey: "", order: (last?.order ?? -1) + 1 });
    return { checklistItemId: item._id };
  }
  if (update.type === "appointment_suggestion") {
    const when = new Date(update.suggestion.scheduledFor);
    if (Number.isNaN(+when) || when <= new Date()) return { error: "That suggested time has already passed. Ask your partner for a new one." };
    const pregnancy = await ensureActivePregnancy(motherId);
    const visit = await Appointment.create({
      account: motherId, ownerMotherAccount: motherId, pregnancy: pregnancy?._id ?? null, scheduledFor: when,
      serviceType: String(update.suggestion.serviceType || "Clinic visit").slice(0, 120), hospitalName: String(update.suggestion.hospitalName || "To be confirmed").slice(0, 160),
      healthcareProvider: String(update.suggestion.healthcareProvider || "").slice(0, 120), status: "scheduled",
    });
    await announce(visit, motherId, "created");
    return { visitId: visit._id };
  }
  return {};
}

/** Mother answers. Only an ACCEPTED suggestion changes her data, and only the thing suggested. */
export async function respondToUpdate(req, res) {
  const accept = req.validated.body.decision === "accept";
  const update = await PartnerUpdate.findOneAndUpdate(
    { _id: req.validated.params.id, mother: req.account._id, deletedAt: null, status: "sent" },
    { $set: { status: accept ? "accepted" : "rejected", respondedAt: new Date() } },
  );
  if (!update) return notFound(res, req, "Update not found, or already answered");
  let applied = {};
  if (accept) {
    applied = await applySuggestion(update, req.account._id);
    if (applied.error) {
      await PartnerUpdate.updateOne({ _id: update._id }, { $set: { status: "sent", respondedAt: null } }); // nothing happened: leave it open
      return problem(res, req, 409, "Cannot accept this", applied.error, "suggestion", "expired");
    }
  }
  if (update.type !== "support") {
    await emitEvent("notification.requested", {
      recipientAccountIds: [String(update.sender)], category: "partner_update", title: accept ? "Suggestion accepted" : "Suggestion declined",
      body: accept ? "She accepted your suggestion." : "She chose not to use your suggestion this time.", data: { type: "partner_update_response", updateId: String(update._id), decision: req.validated.body.decision },
    });
  }
  return sendSuccess(res, { message: accept ? "Suggestion accepted." : "Suggestion declined.", data: { ...serialize({ ...update.toObject(), status: accept ? "accepted" : "rejected", respondedAt: new Date() }), applied } });
}
