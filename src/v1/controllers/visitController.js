import Appointment from "../../models/Appointment.js";
import PartnerProfile from "../../models/PartnerProfile.js";
import { emitEvent } from "../../messaging/outbox.js";
import { sendProblem, sendSuccess } from "../../utils/problem.js";
import { notFound, resolveMotherScope } from "../utils/access.js";
import { serializeAppointment } from "../services/motherSummary.js";
import { ensureActivePregnancy } from "../services/pregnancy.js";
import { paginationMeta } from "../validation/common.js";

const REMINDER_LEADS = [
  { lead: "24h", ms: 24 * 3600_000 },
  { lead: "2h", ms: 2 * 3600_000 },
];

async function recipients(motherId) {
  const partners = await PartnerProfile.find({ linkedMotherAccount: motherId }).select("account").lean();
  return [String(motherId), ...partners.map((p) => String(p.account))];
}

const when = (d) => new Date(d).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" });

/** Queues the user-visible notification and (re)schedules the reminders for a visit. */
export async function announce(visit, motherId, kind) {
  const titles = { created: "Visit scheduled", updated: "Visit updated", cancelled: "Visit cancelled", completed: "Visit completed" };
  const bodies = {
    created: `${visit.serviceType} on ${when(visit.scheduledFor)}.`,
    updated: `${visit.serviceType} is now on ${when(visit.scheduledFor)}.`,
    cancelled: `${visit.serviceType} on ${when(visit.scheduledFor)} was cancelled.`,
    completed: `${visit.serviceType} was marked as completed.`,
  };
  await emitEvent("notification.requested", {
    recipientAccountIds: await recipients(motherId),
    category: "visit", title: titles[kind], body: bodies[kind],
    data: { type: `visit_${kind}`, visitId: String(visit._id) },
  });

  if (kind === "created" || kind === "updated") {
    for (const { lead, ms } of REMINDER_LEADS) {
      const fireAt = new Date(visit.scheduledFor).getTime() - ms;
      if (fireAt <= Date.now()) continue;
      // dedupe on (visit, time, lead): rescheduling creates new reminders, the old ones self-cancel (handler re-checks)
      await emitEvent("reminder.due", { kind: "visit", visitId: String(visit._id), scheduledFor: new Date(visit.scheduledFor).toISOString(), lead },
        { delayMs: fireAt - Date.now(), dedupeKey: `visit-reminder:${visit._id}:${new Date(visit.scheduledFor).toISOString()}:${lead}` });
    }
  }
}

export async function listVisits(req, res) {
  const motherId = await resolveMotherScope(req, res);
  if (!motherId) return;
  const { page, limit, status, from, to, order } = req.validated.query;
  const filter = {
    ownerMotherAccount: motherId, deletedAt: null,
    ...(status ? { status } : {}),
    ...(from || to ? { scheduledFor: { ...(from ? { $gte: new Date(from) } : {}), ...(to ? { $lte: new Date(to) } : {}) } } : {}),
  };
  const [docs, total] = await Promise.all([
    Appointment.find(filter).sort({ scheduledFor: order === "desc" ? -1 : 1 }).skip((page - 1) * limit).limit(limit).lean(),
    Appointment.countDocuments(filter),
  ]);
  return sendSuccess(res, { message: "Visits loaded successfully.", data: docs.map(serializeAppointment), meta: paginationMeta({ page, limit, total }) });
}

export async function getVisit(req, res) {
  const motherId = await resolveMotherScope(req, res);
  if (!motherId) return;
  const visit = await Appointment.findOne({ _id: req.validated.params.visitId, ownerMotherAccount: motherId, deletedAt: null }).lean();
  if (!visit) return notFound(res, req, "Visit not found", "visitId");
  return sendSuccess(res, { message: "Visit loaded.", data: serializeAppointment(visit) });
}

export async function createVisit(req, res) {
  const motherId = await resolveMotherScope(req, res, { write: true });
  if (!motherId) return;
  const pregnancy = await ensureActivePregnancy(motherId);
  const visit = await Appointment.create({ account: req.account._id, ownerMotherAccount: motherId, pregnancy: pregnancy?._id ?? null, ...req.validated.body });
  await announce(visit, motherId, "created");
  return sendSuccess(res, { status: 201, message: "Visit created successfully.", data: serializeAppointment(visit) });
}

export async function updateVisit(req, res) {
  const motherId = await resolveMotherScope(req, res, { write: true });
  if (!motherId) return;
  const visit = await Appointment.findOne({ _id: req.validated.params.visitId, ownerMotherAccount: motherId, deletedAt: null });
  if (!visit) return notFound(res, req, "Visit not found", "visitId");
  if (visit.status !== "scheduled") {
    return sendProblem(res, req, { type: "/problems/conflict", title: "Visit is closed", status: 409, detail: "Only scheduled visits can be edited.", errors: [{ field: "status", code: "not_scheduled" }] });
  }
  visit.set(req.validated.body);
  await visit.save();
  await announce(visit, motherId, "updated");
  return sendSuccess(res, { message: "Visit updated successfully.", data: serializeAppointment(visit) });
}

const ALLOWED = { scheduled: ["completed", "cancelled"], cancelled: ["scheduled"], completed: [] };

export async function setVisitStatus(req, res) {
  const motherId = await resolveMotherScope(req, res, { write: true });
  if (!motherId) return;
  const { status, reason, scheduledFor } = req.validated.body;
  const visit = await Appointment.findOne({ _id: req.validated.params.visitId, ownerMotherAccount: motherId, deletedAt: null });
  if (!visit) return notFound(res, req, "Visit not found", "visitId");
  if (visit.status === status) return sendSuccess(res, { message: "Visit status unchanged.", data: serializeAppointment(visit) });
  if (!ALLOWED[visit.status].includes(status)) {
    return sendProblem(res, req, { type: "/problems/conflict", title: "Invalid status change", status: 409, detail: `A ${visit.status} visit cannot become ${status}.`, errors: [{ field: "status", code: "invalid_transition" }] });
  }
  if (status === "scheduled") {
    if (!scheduledFor) return sendProblem(res, req, { type: "/problems/validation-error", title: "Validation failed", status: 422, detail: "A new date is required to reopen a visit.", errors: [{ field: "scheduledFor", code: "required" }] });
    visit.scheduledFor = scheduledFor; visit.cancelledAt = null; visit.cancelReason = "";
  }
  if (status === "completed") visit.completedAt = new Date();
  if (status === "cancelled") { visit.cancelledAt = new Date(); visit.cancelReason = reason || ""; }
  visit.status = status;
  await visit.save();
  await announce(visit, motherId, status === "scheduled" ? "updated" : status);
  return sendSuccess(res, { message: "Visit status updated.", data: serializeAppointment(visit) });
}

export async function deleteVisit(req, res) {
  const motherId = await resolveMotherScope(req, res, { write: true });
  if (!motherId) return;
  const visit = await Appointment.findOne({ _id: req.validated.params.visitId, ownerMotherAccount: motherId, deletedAt: null });
  if (!visit) return notFound(res, req, "Visit not found", "visitId");
  if (visit.status === "scheduled") {
    return sendProblem(res, req, { type: "/problems/conflict", title: "Cancel the visit first", status: 409, detail: "Cancel a scheduled visit before removing it, so others are told.", errors: [{ field: "status", code: "still_scheduled" }] });
  }
  visit.deletedAt = new Date();
  await visit.save();
  return sendSuccess(res, { message: "Visit removed.", data: { id: visit._id } });
}
