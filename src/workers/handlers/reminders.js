import mongoose from "mongoose";
import Appointment from "../../models/Appointment.js";
import CHWVisit from "../../models/chwVisit.js";
import HealthWorkerProfile from "../../models/HealthWorkerProfile.js";
import PartnerProfile from "../../models/PartnerProfile.js";
import { emitEvent } from "../../messaging/outbox.js";
import { PermanentError } from "../../messaging/consumer.js";

/**
 * reminder.due { kind: "visit", visitId, scheduledFor, lead }
 * Fired by a delayed outbox event. It re-checks the visit NOW, so reminders for a visit that was
 * moved, cancelled, completed or deleted quietly do nothing.
 */
async function handleWorkerVisitReminder(payload, messageId) {
  const visit = await CHWVisit.findById(payload.visitId).lean();
  if (!visit || visit.deletedAt || visit.status !== "planned") return;
  if (new Date(visit.visitDate).toISOString() !== payload.scheduledFor) return;
  if (new Date(visit.visitDate) <= new Date()) return;
  const worker = await HealthWorkerProfile.findById(visit.chwId).select("account").lean();
  if (!worker) return;
  await emitEvent("notification.requested", {
    recipientAccountIds: [String(worker.account)], category: "visit", title: "Upcoming visit", body: "You have a patient visit in 1 hour.",
    data: { type: "chw_visit_reminder", visitId: String(visit._id) },
  }, { dedupeKey: `reminder-notify:${messageId}` });
}

export async function handleReminderDue(payload, { messageId }) {
  if (payload?.kind === "chw_visit" && mongoose.isValidObjectId(payload.visitId)) return handleWorkerVisitReminder(payload, messageId);
  if (payload?.kind !== "visit" || !mongoose.isValidObjectId(payload.visitId)) throw new PermanentError("unsupported reminder");

  const visit = await Appointment.findById(payload.visitId).lean();
  if (!visit || visit.deletedAt || visit.status !== "scheduled") return;
  if (new Date(visit.scheduledFor).toISOString() !== payload.scheduledFor) return; // rescheduled: a newer reminder exists
  if (new Date(visit.scheduledFor) <= new Date()) return; // already past

  const partners = await PartnerProfile.find({ linkedMotherAccount: visit.ownerMotherAccount }).select("account").lean();
  const lead = payload.lead === "2h" ? "in 2 hours" : "tomorrow";
  await emitEvent("notification.requested", {
    recipientAccountIds: [String(visit.ownerMotherAccount), ...partners.map((p) => String(p.account))],
    category: "visit", title: "Upcoming visit", body: `${visit.serviceType} ${lead}.`,
    data: { type: "visit_reminder", visitId: String(visit._id), lead: payload.lead },
  }, { dedupeKey: `reminder-notify:${messageId}` });
}
