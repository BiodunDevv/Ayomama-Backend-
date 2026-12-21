import Patient from "../../models/patient.js";
import HealthLog from "../../models/healthlogs.js";
import CHWVisit from "../../models/chwVisit.js";
import CareGrant from "../../models/CareGrant.js";
import HealthWorkerProfile from "../../models/HealthWorkerProfile.js";
import { sendProblem, sendSuccess } from "../../utils/problem.js";

function notFound(res, req, title, field) {
  return sendProblem(res, req, {
    type: "/problems/not-found",
    title,
    status: 404,
    detail: `${title}.`,
    errors: [{ field, code: "not_found" }],
  });
}

async function requireWorkerProfile(req, res) {
  const profile = await HealthWorkerProfile.findOne({ account: req.account._id });
  if (!profile) notFound(res, req, "Health worker profile not found", "account");
  return profile;
}

/** A patient is only visible to the worker that owns it (and only while active). */
async function findOwnedPatient(req, res, hwProfile) {
  const patient = await Patient.findOne({
    _id: req.params.patientId,
    linkedHealthWorker: hwProfile._id,
    deletedAt: null,
  });
  if (!patient) notFound(res, req, "Patient not found", "patientId");
  return patient;
}

export async function createPatient(req, res) {
  const hwProfile = await requireWorkerProfile(req, res);
  if (!hwProfile) return;

  const body = req.validated.body;

  const duplicate = await Patient.exists({
    linkedHealthWorker: hwProfile._id,
    contact: body.contact,
    name: body.name,
    deletedAt: null,
  });
  if (duplicate) {
    return sendProblem(res, req, {
      type: "/problems/conflict",
      title: "Patient already exists",
      status: 409,
      detail: "You already have a patient with this name and phone number.",
      errors: [{ field: "contact", code: "duplicate" }],
    });
  }

  const patient = await Patient.create({
    name: body.name,
    pregnancyStage: body.pregnancyStage || "",
    patientVisitDate: body.patientVisitDate || new Date(),
    antinentalVisitDate: body.antinentalVisitDate || null,
    contact: body.contact,
    linkedHealthWorker: hwProfile._id,
  });

  return sendSuccess(res, {
    status: 201,
    message: "Patient created successfully.",
    data: { id: patient._id, name: patient.name },
  });
}

export async function addHealthLog(req, res) {
  const hwProfile = await requireWorkerProfile(req, res);
  if (!hwProfile) return;
  const patient = await findOwnedPatient(req, res, hwProfile);
  if (!patient) return;

  const body = req.validated.body;
  const healthLog = await HealthLog.create({
    patientId: patient._id,
    authorWorkerId: hwProfile._id,
    pregnancyStage: body.pregnancyStage || patient.pregnancyStage || "",
    visitDate: body.visitDate || new Date(),
    riskStatus: body.riskStatus,
    medicalHistory: body.medicalHistory || "",
    patientInformation: {
      temperature: body.temperature ?? null,
      weight: body.weight ?? null,
      bloodLevel: body.bloodLevel ?? null,
      bloodPressure: body.bloodPressure || "",
    },
  });

  await Patient.updateOne({ _id: patient._id }, { $push: { healthLogs: healthLog._id } });

  return sendSuccess(res, {
    status: 201,
    message: "Health log added successfully.",
    data: { id: healthLog._id },
  });
}

const RISK_RANK = { urgent: 0, monitor: 1 };

function weekRange(now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7)); // Monday 00:00 UTC
  const end = new Date(start.getTime() + 7 * 86_400_000);
  return { start, end };
}

const visitRow = (v) => ({ id: v._id, patientId: v.patientId?._id || null, patientName: v.patientId?.name || "", visitDate: v.visitDate, visitType: v.visitType, status: v.status });

export async function getUpcomingVisits(req, res) {
  const hwProfile = await requireWorkerProfile(req, res);
  if (!hwProfile) return;
  const activeIds = await Patient.distinct("_id", { linkedHealthWorker: hwProfile._id, deletedAt: null });
  const visits = await CHWVisit.find({ chwId: hwProfile._id, patientId: { $in: activeIds }, deletedAt: null, status: "planned", visitDate: { $gte: new Date() } })
    .sort({ visitDate: 1 }).limit(5).populate({ path: "patientId", select: "name" }).lean();
  return sendSuccess(res, { message: "Upcoming visits loaded.", data: visits.map((v) => ({ ...visitRow(v), type: "visit", date: v.visitDate, title: v.patientId?.name || "Patient" })) });
}

export async function getHealthWorkerDashboardSummary(req, res) {
  const hw = await requireWorkerProfile(req, res);
  if (!hw) return;

  const patients = await Patient.find({ linkedHealthWorker: hw._id, deletedAt: null }).select("_id name pregnancyStage").lean();
  const patientIds = patients.map((p) => p._id);
  const nameById = new Map(patients.map((p) => [String(p._id), p]));

  // Risk = the LATEST log per patient (not every historical log).
  const latest = patientIds.length
    ? await HealthLog.aggregate([
        { $match: { patientId: { $in: patientIds }, deletedAt: null } },
        { $sort: { visitDate: -1, createdAt: -1 } },
        { $group: { _id: "$patientId", riskStatus: { $first: "$riskStatus" }, visitDate: { $first: "$visitDate" }, vitals: { $first: "$patientInformation" } } },
      ])
    : [];
  const riskCounts = { safe: 0, monitor: 0, urgent: 0, unassessed: 0 };
  for (const row of latest) if (row.riskStatus in riskCounts) riskCounts[row.riskStatus] += 1;
  riskCounts.unassessed = Math.max(0, patientIds.length - latest.length);

  const attention = latest
    .filter((r) => r.riskStatus in RISK_RANK)
    .sort((a, b) => RISK_RANK[a.riskStatus] - RISK_RANK[b.riskStatus] || b.visitDate - a.visitDate)
    .slice(0, 10);
  const attentionIds = attention.map((a) => a._id);

  const now = new Date();
  const { start, end } = weekRange(now);
  const base = { chwId: hw._id, patientId: { $in: patientIds }, deletedAt: null };
  const [lastVisits, nextVisits, recent, upcoming, completedThisWeek, plannedThisWeek, careActive, carePending] = await Promise.all([
    CHWVisit.aggregate([{ $match: { ...base, patientId: { $in: attentionIds }, status: "completed" } }, { $sort: { visitDate: -1 } }, { $group: { _id: "$patientId", visitDate: { $first: "$visitDate" } } }]),
    CHWVisit.aggregate([{ $match: { ...base, patientId: { $in: attentionIds }, status: "planned", visitDate: { $gte: now } } }, { $sort: { visitDate: 1 } }, { $group: { _id: "$patientId", visitDate: { $first: "$visitDate" } } }]),
    CHWVisit.find({ ...base, status: "completed" }).sort({ visitDate: -1 }).limit(5).populate({ path: "patientId", select: "name" }).lean(),
    CHWVisit.find({ ...base, status: "planned", visitDate: { $gte: now } }).sort({ visitDate: 1 }).limit(5).populate({ path: "patientId", select: "name" }).lean(),
    CHWVisit.countDocuments({ ...base, status: "completed", visitDate: { $gte: start, $lt: end } }),
    CHWVisit.countDocuments({ ...base, status: "planned", visitDate: { $gte: start, $lt: end } }),
    CareGrant.countDocuments({ worker: req.account._id, status: "active" }),
    CareGrant.countDocuments({ worker: req.account._id, status: "pending" }),
  ]);
  const lastBy = new Map(lastVisits.map((v) => [String(v._id), v.visitDate]));
  const nextBy = new Map(nextVisits.map((v) => [String(v._id), v.visitDate]));
  const target = hw.weeklyVisitTarget ?? null;

  return sendSuccess(res, {
    message: "Health worker dashboard loaded.",
    data: {
      viewerRole: req.account.role,
      healthWorker: { id: hw._id, fullName: hw.fullName, facilityName: hw.facilityName, facilityCode: hw.facilityCode },
      totalPatients: patientIds.length,
      riskCounts,
      needsAttention: attention.map((a) => ({
        patientId: a._id, name: nameById.get(String(a._id))?.name || "", pregnancyStage: nameById.get(String(a._id))?.pregnancyStage || "",
        risk: a.riskStatus, lastLogDate: a.visitDate, latestVitals: a.vitals, lastVisitDate: lastBy.get(String(a._id)) || null, nextVisitDate: nextBy.get(String(a._id)) || null,
      })),
      upcoming: upcoming.map((v) => ({ ...visitRow(v), type: "visit", date: v.visitDate, title: v.patientId?.name || "Patient" })),
      recentVisits: recent.map(visitRow),
      weeklyVisits: {
        periodStart: start, periodEnd: end, timeZone: "UTC", completed: completedThisWeek, planned: plannedThisWeek,
        target, percentOfTarget: target ? Math.round((completedThisWeek / target) * 100) : null, // null until the worker sets a target
      },
      careTeam: { active: careActive, pendingRequests: carePending },
    },
  });
}

export default {};
