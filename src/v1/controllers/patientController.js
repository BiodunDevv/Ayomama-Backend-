import HealthLog from "../../models/healthlogs.js";
import CHWVisit from "../../models/chwVisit.js";
import Patient from "../../models/patient.js";
import { sendProblem, sendSuccess } from "../../utils/problem.js";
import { notFound } from "../utils/access.js";
import { escapeRegex, ownedPatient, workerProfile } from "../utils/workerContext.js";
import { audit, authorizeWorkerForGrant } from "../services/careTeam.js";
import { buildSharedOverview } from "../services/sharedOverview.js";
import { paginationMeta } from "../validation/common.js";

const RISK_RANK = { urgent: 0, monitor: 1, safe: 2, unassessed: 3 };

export const serializeLog = (l) => ({
  id: l._id, patientId: l.patientId, visitDate: l.visitDate, riskStatus: l.riskStatus, pregnancyStage: l.pregnancyStage,
  medicalHistory: l.medicalHistory, vitals: l.patientInformation, medicationInfo: l.medicationInfo, ward: l.ward,
  authorWorkerId: l.authorWorkerId, corrected: Boolean(l.revisions?.length), createdAt: l.createdAt, updatedAt: l.updatedAt,
});

async function latestLogFor(patientId) {
  return HealthLog.findOne({ patientId, deletedAt: null }).sort({ visitDate: -1, createdAt: -1 }).lean();
}

const serializePatient = (p, extra = {}) => ({
  id: p._id, name: p.name, contact: p.contact, pregnancyStage: p.pregnancyStage,
  patientVisitDate: p.patientVisitDate, antinentalVisitDate: p.antinentalVisitDate, linkedToMother: Boolean(p.careGrant), createdAt: p.createdAt, ...extra,
});

export async function listPatients(req, res) {
  const hw = await workerProfile(req, res);
  if (!hw) return;
  const { query, stage, risk, sort, page, limit } = req.validated.query;

  const match = {
    linkedHealthWorker: hw._id, deletedAt: null,
    ...(stage ? { pregnancyStage: stage } : {}),
    ...(query ? { $or: [{ name: { $regex: escapeRegex(query), $options: "i" } }, { contact: { $regex: escapeRegex(query) } }] } : {}),
  };
  const logs = HealthLog.collection.name;
  const visits = CHWVisit.collection.name;
  const lookup = (as, coll, extraMatch, sortBy, project) => ({
    $lookup: { from: coll, let: { pid: "$_id" }, as, pipeline: [{ $match: { $expr: { $eq: ["$patientId", "$$pid"] }, deletedAt: null, ...extraMatch } }, { $sort: sortBy }, { $limit: 1 }, { $project: project }] },
  });

  const pipeline = [
    { $match: match },
    lookup("latestLog", logs, {}, { visitDate: -1, createdAt: -1 }, { riskStatus: 1, visitDate: 1 }),
    lookup("lastVisit", visits, { status: "completed" }, { visitDate: -1 }, { visitDate: 1 }),
    lookup("nextVisit", visits, { status: "planned", visitDate: { $gte: new Date() } }, { visitDate: 1 }, { visitDate: 1 }),
    { $addFields: { risk: { $ifNull: [{ $arrayElemAt: ["$latestLog.riskStatus", 0] }, "unassessed"] } } },
    ...(risk ? [{ $match: { risk } }] : []),
    { $addFields: { riskRank: { $switch: { branches: Object.entries(RISK_RANK).map(([k, v]) => ({ case: { $eq: ["$risk", k] }, then: v })), default: 3 } } } },
    { $sort: sort === "risk" ? { riskRank: 1, name: 1 } : sort === "recent" ? { createdAt: -1 } : { name: 1 } },
    { $facet: { items: [{ $skip: (page - 1) * limit }, { $limit: limit }], total: [{ $count: "n" }] } },
  ];
  const [{ items, total }] = await Patient.aggregate(pipeline);

  return sendSuccess(res, {
    message: "Patients loaded.",
    data: items.map((p) => serializePatient(p, {
      risk: p.risk, lastVisitDate: p.lastVisit?.[0]?.visitDate || null, nextVisitDate: p.nextVisit?.[0]?.visitDate || null, lastLogDate: p.latestLog?.[0]?.visitDate || null,
    })),
    meta: paginationMeta({ page, limit, total: total[0]?.n || 0 }),
  });
}

export async function getPatient(req, res) {
  const hw = await workerProfile(req, res);
  if (!hw) return;
  const patient = await ownedPatient(req, res, hw, req.validated.params.patientId);
  if (!patient) return;

  const [latest, logs, visits] = await Promise.all([
    latestLogFor(patient._id),
    HealthLog.find({ patientId: patient._id, deletedAt: null }).sort({ visitDate: -1, createdAt: -1 }).limit(5).lean(),
    CHWVisit.find({ patientId: patient._id, deletedAt: null }).sort({ visitDate: -1 }).limit(5).lean(),
  ]);

  let shared = null;
  if (patient.careGrant) {
    const grant = await authorizeWorkerForGrant(req.account._id, patient.careGrant);
    if (grant) {
      shared = await buildSharedOverview(grant);
      await audit({ actor: req.account._id, action: "mother_data.read", subjectType: "CareGrant", subjectId: grant._id, onBehalfOf: grant.mother, meta: { scopes: grant.grantedScopes, via: "patient_detail" } });
    }
  }

  return sendSuccess(res, {
    message: "Patient loaded.",
    data: {
      ...serializePatient(patient, { risk: latest?.riskStatus || "unassessed" }),
      latestVitals: latest ? { ...latest.patientInformation, observedAt: latest.visitDate } : null,
      recentHealthLogs: logs.map(serializeLog),
      recentVisits: visits.map((v) => ({ id: v._id, visitDate: v.visitDate, status: v.status, visitType: v.visitType, notes: v.notes })),
      sharedByMother: shared, // null unless the mother approved a live grant
    },
  });
}

export async function patchPatient(req, res) {
  const hw = await workerProfile(req, res);
  if (!hw) return;
  const patient = await ownedPatient(req, res, hw, req.validated.params.patientId);
  if (!patient) return;
  const { careGrantId, ...fields } = req.validated.body;

  if (careGrantId !== undefined) {
    if (careGrantId === null) patient.careGrant = null;
    else {
      const grant = await authorizeWorkerForGrant(req.account._id, careGrantId);
      if (!grant) return notFound(res, req, "Care grant not found or not active", "careGrantId");
      patient.careGrant = grant._id;
    }
  }
  const name = fields.name ?? patient.name;
  const contact = fields.contact ?? patient.contact;
  if (fields.name !== undefined || fields.contact !== undefined) {
    const dup = await Patient.exists({ linkedHealthWorker: hw._id, name, contact, deletedAt: null, _id: { $ne: patient._id } });
    if (dup) return sendProblem(res, req, { type: "/problems/conflict", title: "Patient already exists", status: 409, detail: "You already have a patient with this name and phone number.", errors: [{ field: "contact", code: "duplicate" }] });
  }
  patient.set(fields);
  await patient.save();
  return sendSuccess(res, { message: "Patient updated.", data: serializePatient(patient) });
}

export async function archivePatient(req, res) {
  const hw = await workerProfile(req, res);
  if (!hw) return;
  const patient = await ownedPatient(req, res, hw, req.validated.params.patientId);
  if (!patient) return;
  patient.deletedAt = new Date();
  patient.deletedBy = req.account._id;
  patient.deleteReason = req.validated.body?.reason || "";
  await patient.save();
  await audit({ actor: req.account._id, action: "patient.archived", subjectType: "Patient", subjectId: patient._id });
  return sendSuccess(res, { message: "Patient archived.", data: { id: patient._id } });
}

// ---- health logs ----------------------------------------------------------------------------
export async function listHealthLogs(req, res) {
  const hw = await workerProfile(req, res);
  if (!hw) return;
  const patient = await ownedPatient(req, res, hw, req.validated.params.patientId);
  if (!patient) return;
  const { page, limit, risk, from, to } = req.validated.query;
  const filter = {
    patientId: patient._id, deletedAt: null, ...(risk ? { riskStatus: risk } : {}),
    ...(from || to ? { visitDate: { ...(from ? { $gte: new Date(from) } : {}), ...(to ? { $lte: new Date(to) } : {}) } } : {}),
  };
  const [docs, total] = await Promise.all([
    HealthLog.find(filter).sort({ visitDate: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    HealthLog.countDocuments(filter),
  ]);
  return sendSuccess(res, { message: "Health logs loaded.", data: docs.map(serializeLog), meta: paginationMeta({ page, limit, total }) });
}

async function ownedLog(req, res) {
  const hw = await workerProfile(req, res);
  if (!hw) return {};
  const patient = await ownedPatient(req, res, hw, req.validated.params.patientId);
  if (!patient) return {};
  const log = await HealthLog.findOne({ _id: req.validated.params.logId, patientId: patient._id, deletedAt: null });
  if (!log) notFound(res, req, "Health log not found", "logId");
  return { hw, patient, log };
}

export async function getHealthLog(req, res) {
  const { log } = await ownedLog(req, res);
  if (!log) return;
  return sendSuccess(res, { message: "Health log loaded.", data: { ...serializeLog(log), revisions: log.revisions } });
}

export async function correctHealthLog(req, res) {
  const { log } = await ownedLog(req, res);
  if (!log) return;
  const b = req.validated.body;
  log.revisions.push({ by: req.account._id, previous: { riskStatus: log.riskStatus, medicalHistory: log.medicalHistory, visitDate: log.visitDate, patientInformation: log.patientInformation?.toObject ? log.patientInformation.toObject() : { ...log.patientInformation }, pregnancyStage: log.pregnancyStage } }); // plain copy, not a live reference
  if (b.riskStatus) log.riskStatus = b.riskStatus;
  if (b.medicalHistory !== undefined) log.medicalHistory = b.medicalHistory;
  if (b.visitDate) log.visitDate = b.visitDate;
  if (b.pregnancyStage !== undefined) log.pregnancyStage = b.pregnancyStage;
  for (const key of ["temperature", "weight", "bloodLevel", "bloodPressure"]) {
    if (b[key] !== undefined) log.patientInformation[key] = b[key];
  }
  await log.save();
  await audit({ actor: req.account._id, action: "health_log.corrected", subjectType: "HealthLog", subjectId: log._id });
  return sendSuccess(res, { message: "Health log corrected.", data: serializeLog(log) });
}

export async function archiveHealthLog(req, res) {
  const { log } = await ownedLog(req, res);
  if (!log) return;
  log.deletedAt = new Date();
  log.deletedBy = req.account._id;
  log.deleteReason = req.validated.body?.reason || "";
  await log.save();
  await audit({ actor: req.account._id, action: "health_log.archived", subjectType: "HealthLog", subjectId: log._id });
  return sendSuccess(res, { message: "Health log archived.", data: { id: log._id } });
}
