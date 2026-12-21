import mongoose from "mongoose";
import EmergencyAlert from "../../models/EmergencyAlert.js";
import EmergencyContact from "../../models/EmergencyContact.js";
import { emitEvent } from "../../messaging/outbox.js";
import { sendProblem, sendSuccess } from "../../utils/problem.js";
import { notFound } from "../utils/access.js";
import { paginationMeta } from "../validation/common.js";
import { contactChannels, importLegacyContacts } from "../services/emergencyContacts.js";
import { audit } from "../services/careTeam.js";

const MAX_ALERTS_PER_HOUR = 10;

export const serializeAlert = (a) => ({
  id: a._id, status: a.status, message: a.message, location: a.location?.latitude != null ? a.location : null, createdAt: a.createdAt, settledAt: a.settledAt,
  recipients: a.recipients.map((r) => ({
    contactId: r.contact, name: r.nameSnapshot,
    channels: r.channels.map((c) => ({ channel: c.channel, status: c.status, reason: c.reason || undefined, updatedAt: c.updatedAt })),
  })),
});

/** POST /emergency/alerts  { confirmed: true, idempotencyKey?, message?, location?, contactIds? } (Idempotency-Key header also accepted) */
export async function createAlert(req, res) {
  const b = req.validated.body;
  const key = String(req.get("Idempotency-Key") || b.idempotencyKey || "").trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(key)) {
    return sendProblem(res, req, { type: "/problems/validation-error", title: "Validation failed", status: 422, detail: "An Idempotency-Key of 8-80 letters, numbers, - or _ is required.", errors: [{ field: "idempotencyKey", code: "required" }] });
  }

  const existing = await EmergencyAlert.findOne({ sender: req.account._id, idempotencyKey: key });
  if (existing) return sendSuccess(res, { message: "Alert already sent.", data: serializeAlert(existing) }); // a repeated tap/retry never re-sends

  if ((await EmergencyAlert.countDocuments({ sender: req.account._id, createdAt: { $gt: new Date(Date.now() - 3600_000) } })) >= MAX_ALERTS_PER_HOUR) {
    return sendProblem(res, req, { type: "/problems/too-many-requests", title: "Too many alerts", status: 429, detail: "Too many alerts were sent in the last hour. Call your contacts or emergency services directly.", errors: [{ field: "alert", code: "rate_limited" }] });
  }

  await importLegacyContacts(req.account._id);
  const contacts = await EmergencyContact.find({ owner: req.account._id, deletedAt: null, ...(b.contactIds ? { _id: { $in: b.contactIds } } : {}) }).sort({ order: 1 }).lean();
  const reachable = contacts.filter((c) => contactChannels(c).length);
  if (!reachable.length) {
    return sendProblem(res, req, {
      type: "/problems/conflict", title: "No one to alert", status: 409,
      detail: "You have no emergency contacts who can be reached. Nothing was sent. Add a contact, or call emergency services directly.",
      errors: [{ field: "contacts", code: "no_reachable_contacts" }],
    });
  }

  const session = await mongoose.startSession();
  let alert;
  try {
    await session.withTransaction(async () => {
      [alert] = await EmergencyAlert.create([{
        sender: req.account._id, idempotencyKey: key, message: b.message || "", location: b.location || {}, status: "queued", confirmedAt: new Date(),
        recipients: reachable.map((c) => ({ contact: c._id, nameSnapshot: c.name, channels: contactChannels(c).map((channel) => ({ channel })) })),
      }], { session });
      await emitEvent("emergency.alert.requested", { alertId: String(alert._id) }, { session, priority: 9, dedupeKey: `emergency-alert:${alert._id}` });
    });
  } catch (error) {
    if (error?.code === 11000) { // lost a race with a concurrent identical request
      const winner = await EmergencyAlert.findOne({ sender: req.account._id, idempotencyKey: key });
      if (winner) return sendSuccess(res, { message: "Alert already sent.", data: serializeAlert(winner) });
    }
    throw error;
  } finally {
    await session.endSession();
  }

  await audit({ actor: req.account._id, action: "emergency.alert_created", subjectType: "EmergencyAlert", subjectId: alert._id, onBehalfOf: req.account._id });
  return sendSuccess(res, { status: 202, message: "Alert is being sent. Check its status for each contact.", data: serializeAlert(alert) });
}

export async function listAlerts(req, res) {
  const { page, limit } = req.validated.query;
  const filter = { sender: req.account._id };
  const [docs, total] = await Promise.all([
    EmergencyAlert.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    EmergencyAlert.countDocuments(filter),
  ]);
  return sendSuccess(res, { message: "Alerts loaded.", data: docs.map(serializeAlert), meta: paginationMeta({ page, limit, total }) });
}

export async function getAlert(req, res) {
  const alert = await EmergencyAlert.findOne({ _id: req.validated.params.id, sender: req.account._id }).lean();
  if (!alert) return notFound(res, req, "Alert not found");
  return sendSuccess(res, { message: "Alert loaded.", data: serializeAlert(alert) });
}
