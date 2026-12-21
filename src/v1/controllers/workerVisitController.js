import CHWVisit from "../../models/chwVisit.js";
import Patient from "../../models/patient.js";
import { emitEvent } from "../../messaging/outbox.js";
import { sendProblem, sendSuccess } from "../../utils/problem.js";
import { notFound } from "../utils/access.js";
import { ownedPatient, workerProfile } from "../utils/workerContext.js";
import { paginationMeta } from "../validation/common.js";

const serializeVisit = (v, patientName) => ({
  id: v._id, patientId: v.patientId, patientName: patientName ?? v.patientId?.name ?? "", visitDate: v.visitDate, visitType: v.visitType,
  status: v.status, notes: v.notes, contact: v.contact, antinentalVisitDate: v.antinentalVisitDate, completedAt: v.completedAt, cancelledAt: v.cancelledAt,
});

/** One reminder, 1 hour before a planned visit. It re-checks the visit when it fires. Generic text: no patient name on a lock screen. */
async function scheduleReminder(visit) {
  if (visit.status !== "planned") return;
  const fireAt = new Date(visit.visitDate).getTime() - 3600_000;
  if (fireAt <= Date.now()) return;
  await emitEvent("reminder.due", { kind: "chw_visit", visitId: String(visit._id), scheduledFor: new Date(visit.visitDate).toISOString(), lead: "1h" },
    { delayMs: fireAt - Date.now(), dedupeKey: `chw-visit-reminder:${visit._id}:${new Date(visit.visitDate).toISOString()}` });
}

async function ownedVisit(req, res, hw) {
  const visit = await CHWVisit.findOne({ _id: req.validated.params.visitId, chwId: hw._id, deletedAt: null });
  if (!visit) notFound(res, req, "Visit not found", "visitId");
  return visit;
}
const patientIsActive = (v) => Patient.exists({ _id: v.patientId, linkedHealthWorker: v.chwId, deletedAt: null });

export async function listWorkerVisits(req, res) {
  const hw = await workerProfile(req, res);
  if (!hw) return;
  const { page, limit, status, patientId, from, to, order } = req.validated.query;
  const activeIds = patientId ? [patientId] : await Patient.distinct("_id", { linkedHealthWorker: hw._id, deletedAt: null });
  const filter = {
    chwId: hw._id, deletedAt: null, patientId: { $in: activeIds }, ...(status ? { status } : {}),
    ...(from || to ? { visitDate: { ...(from ? { $gte: new Date(from) } : {}), ...(to ? { $lte: new Date(to) } : {}) } } : {}),
  };
  const [docs, total] = await Promise.all([
    CHWVisit.find(filter).sort({ visitDate: order === "desc" ? -1 : 1 }).skip((page - 1) * limit).limit(limit).populate({ path: "patientId", select: "name" }).lean(),
    CHWVisit.countDocuments(filter),
  ]);
  return sendSuccess(res, {
    message: "Visits loaded.",
    data: docs.map((v) => ({ ...serializeVisit({ ...v, patientId: v.patientId?._id }, v.patientId?.name || "") })),
    meta: paginationMeta({ page, limit, total }),
  });
}

export async function getWorkerVisit(req, res) {
  const hw = await workerProfile(req, res);
  if (!hw) return;
  const visit = await ownedVisit(req, res, hw);
  if (!visit || !(await patientIsActive(visit))) return visit && notFound(res, req, "Visit not found", "visitId");
  const patient = await Patient.findById(visit.patientId).select("name").lean();
  return sendSuccess(res, { message: "Visit loaded.", data: serializeVisit(visit, patient?.name || "") });
}

/** Used by both POST /healthworker/visits (patientId in body) and POST /healthworker/patients/:patientId/visits. */
export async function createWorkerVisit(req, res) {
  const hw = await workerProfile(req, res);
  if (!hw) return;
  const b = req.validated.body;
  const patient = await ownedPatient(req, res, hw, req.validated.params?.patientId || b.patientId);
  if (!patient) return;

  const status = b.status || "completed";
  const visitDate = b.visitDate ? new Date(b.visitDate) : new Date();
  if (status === "planned" && visitDate <= new Date()) {
    return sendProblem(res, req, { type: "/problems/validation-error", title: "Validation failed", status: 422, detail: "A planned visit must be in the future.", errors: [{ field: "visitDate", code: "must_be_future" }] });
  }
  if (status === "completed" && visitDate > new Date(Date.now() + 5 * 60_000)) {
    return sendProblem(res, req, { type: "/problems/validation-error", title: "Validation failed", status: 422, detail: "A completed visit cannot be in the future.", errors: [{ field: "visitDate", code: "future_completed" }] });
  }

  const visit = await CHWVisit.create({
    chwId: hw._id, patientId: patient._id, visitDate, status, visitType: b.visitType || "anc", notes: b.notes || "",
    contact: b.contact || patient.contact, antinentalVisitDate: b.antinentalVisitDate || null, completedAt: status === "completed" ? new Date() : null,
  });
  await Patient.updateOne({ _id: patient._id }, { $push: { visits: visit._id } });
  await scheduleReminder(visit);
  return sendSuccess(res, { status: 201, message: "Visit saved successfully.", data: serializeVisit(visit, patient.name) });
}

export async function updateWorkerVisit(req, res) {
  const hw = await workerProfile(req, res);
  if (!hw) return;
  const visit = await ownedVisit(req, res, hw);
  if (!visit) return;
  if (visit.status === "cancelled") {
    return sendProblem(res, req, { type: "/problems/conflict", title: "Visit is cancelled", status: 409, detail: "Reopen the visit before editing it.", errors: [{ field: "status", code: "cancelled" }] });
  }
  const b = req.validated.body;
  if (b.visitDate && visit.status === "planned" && new Date(b.visitDate) <= new Date()) {
    return sendProblem(res, req, { type: "/problems/validation-error", title: "Validation failed", status: 422, detail: "A planned visit must be in the future.", errors: [{ field: "visitDate", code: "must_be_future" }] });
  }
  visit.set(b);
  await visit.save();
  await scheduleReminder(visit);
  const patient = await Patient.findById(visit.patientId).select("name").lean();
  return sendSuccess(res, { message: "Visit updated.", data: serializeVisit(visit, patient?.name || "") });
}

const ALLOWED = { planned: ["completed", "cancelled"], cancelled: ["planned"], completed: [] };

export async function setWorkerVisitStatus(req, res) {
  const hw = await workerProfile(req, res);
  if (!hw) return;
  const visit = await ownedVisit(req, res, hw);
  if (!visit) return;
  const { status, reason, visitDate } = req.validated.body;
  if (visit.status === status) return sendSuccess(res, { message: "Visit status unchanged.", data: serializeVisit(visit) });
  if (!ALLOWED[visit.status].includes(status)) {
    return sendProblem(res, req, { type: "/problems/conflict", title: "Invalid status change", status: 409, detail: `A ${visit.status} visit cannot become ${status}.`, errors: [{ field: "status", code: "invalid_transition" }] });
  }
  if (status === "planned") {
    if (!visitDate || new Date(visitDate) <= new Date()) {
      return sendProblem(res, req, { type: "/problems/validation-error", title: "Validation failed", status: 422, detail: "A future date is required to reopen a visit.", errors: [{ field: "visitDate", code: "required_future" }] });
    }
    visit.visitDate = visitDate; visit.cancelledAt = null; visit.cancelReason = "";
  }
  if (status === "completed") visit.completedAt = new Date();
  if (status === "cancelled") { visit.cancelledAt = new Date(); visit.cancelReason = reason || ""; }
  visit.status = status;
  await visit.save();
  await scheduleReminder(visit);
  return sendSuccess(res, { message: "Visit status updated.", data: serializeVisit(visit) });
}

export async function archiveWorkerVisit(req, res) {
  const hw = await workerProfile(req, res);
  if (!hw) return;
  const visit = await ownedVisit(req, res, hw);
  if (!visit) return;
  if (visit.status === "planned") {
    return sendProblem(res, req, { type: "/problems/conflict", title: "Cancel the visit first", status: 409, detail: "Cancel a planned visit before removing it.", errors: [{ field: "status", code: "still_planned" }] });
  }
  visit.deletedAt = new Date();
  visit.deletedBy = req.account._id;
  await visit.save();
  return sendSuccess(res, { message: "Visit removed.", data: { id: visit._id } });
}
