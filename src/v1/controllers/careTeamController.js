import mongoose from "mongoose";
import CareGrant, { CARE_SCOPES } from "../../models/CareGrant.js";
import HealthWorkerProfile from "../../models/HealthWorkerProfile.js";
import Patient from "../../models/patient.js";
import { emitEvent } from "../../messaging/outbox.js";
import { sendProblem, sendSuccess } from "../../utils/problem.js";
import { notFound } from "../utils/access.js";
import { ownedPatient } from "../utils/workerContext.js";
import { CODE_TTL_MS, MAX_FAILED_REDEEMS, audit, authorizeWorkerForGrant, generateCareCode, hashCareCode, recentFailedRedeems, serializeGrant } from "../services/careTeam.js";
import { ensureActivePregnancy } from "../services/pregnancy.js";
import { buildSharedOverview } from "../services/sharedOverview.js";

const DEFAULT_SCOPES = ["profile", "pregnancy", "visits"];
const problem = (res, req, status, title, detail, code, field = "id") =>
  sendProblem(res, req, { type: `/problems/${status === 409 ? "conflict" : status === 429 ? "too-many-requests" : "validation-error"}`, title, status, detail, errors: [{ field, code }] });

const notify = (recipient, title, body, data) =>
  emitEvent("notification.requested", { recipientAccountIds: [String(recipient)], category: "care_team", title, body, data });

// ================= mother side =================================================================

/** POST /me/care-codes — a short-lived, single-use code the mother shows to her worker. */
export async function createCareCode(req, res) {
  const pregnancy = await ensureActivePregnancy(req.account._id);
  if (!pregnancy) return problem(res, req, 409, "No active pregnancy", "Start a pregnancy before inviting a health worker.", "no_active_pregnancy", "pregnancy");

  const now = new Date();
  await CareGrant.updateMany({ mother: req.account._id, status: "offered", codeExpiresAt: { $lte: now } }, { $set: { status: "expired", codeHash: null } });
  if ((await CareGrant.countDocuments({ mother: req.account._id, status: "offered" })) >= 3) {
    return problem(res, req, 429, "Too many open codes", "Cancel or wait for an open code to expire.", "too_many_codes", "code");
  }

  const code = generateCareCode();
  const grant = await CareGrant.create({
    mother: req.account._id, pregnancy: pregnancy._id, origin: "mother_code", status: "offered",
    codeHash: hashCareCode(code), codeExpiresAt: new Date(now.getTime() + CODE_TTL_MS), requestedScopes: req.validated.body.scopes || DEFAULT_SCOPES,
  });
  await audit({ actor: req.account._id, action: "care_code.created", subjectType: "CareGrant", subjectId: grant._id, onBehalfOf: req.account._id });
  // The plain code is returned ONCE and never stored.
  return sendSuccess(res, { status: 201, message: "Care code created.", data: { grantId: grant._id, code, qrPayload: `ayomama://care?code=${code}`, expiresAt: grant.codeExpiresAt } });
}

/** GET /me/care-requests — workers waiting for her approval, plus her open codes. */
export async function listCareRequests(req, res) {
  const grants = await CareGrant.find({ mother: req.account._id, status: { $in: ["pending", "offered"] } }).sort({ createdAt: -1 }).lean();
  const live = grants.filter((g) => g.status === "pending" || g.codeExpiresAt > new Date());
  return sendSuccess(res, { message: "Care requests loaded.", data: live.map((g) => serializeGrant(g, { codeExpiresAt: g.status === "offered" ? g.codeExpiresAt : undefined })) });
}

async function promoteLead(grant, session) {
  await CareGrant.updateMany({ pregnancy: grant.pregnancy, status: "active", isLead: true, _id: { $ne: grant._id } }, { $set: { isLead: false } }, { session });
}

export async function approveCareRequest(req, res) {
  const { grantedScopes, isLead, expiresAt } = req.validated.body;
  const session = await mongoose.startSession();
  let approved;
  try {
    await session.withTransaction(async () => {
      const grant = await CareGrant.findOne({ _id: req.validated.params.id, mother: req.account._id, status: "pending" }).session(session);
      if (!grant) return;
      const scopes = grantedScopes || grant.requestedScopes;
      if (!scopes.length) return;
      const hasLead = await CareGrant.exists({ pregnancy: grant.pregnancy, status: "active", isLead: true }).session(session);
      const makeLead = isLead ?? !hasLead; // the first approved worker leads unless she says otherwise
      if (makeLead) await promoteLead(grant, session);
      Object.assign(grant, { status: "active", grantedScopes: scopes, isLead: makeLead, expiresAt: expiresAt || null, grantedAt: new Date(), grantedBy: req.account._id });
      await grant.save({ session });
      approved = grant;
    });
  } finally { await session.endSession(); }

  if (!approved) return notFound(res, req, "Pending request not found");
  if (approved.workerPatient) await Patient.updateOne({ _id: approved.workerPatient, linkedHealthWorker: (await HealthWorkerProfile.findOne({ account: approved.worker }).select("_id").lean())?._id }, { $set: { careGrant: approved._id } });
  await audit({ actor: req.account._id, action: "care_grant.approved", subjectType: "CareGrant", subjectId: approved._id, onBehalfOf: req.account._id, meta: { scopes: approved.grantedScopes, isLead: approved.isLead } });
  await notify(approved.worker, "Care request approved", "A mother approved your request to join her care team.", { type: "care_request_approved", grantId: String(approved._id) });
  return sendSuccess(res, { message: "Care request approved.", data: serializeGrant(approved) });
}

export async function declineCareRequest(req, res) {
  const grant = await CareGrant.findOneAndUpdate({ _id: req.validated.params.id, mother: req.account._id, status: "pending" }, { $set: { status: "declined" } }, { new: true });
  if (!grant) return notFound(res, req, "Pending request not found");
  await audit({ actor: req.account._id, action: "care_grant.declined", subjectType: "CareGrant", subjectId: grant._id, onBehalfOf: req.account._id });
  await notify(grant.worker, "Care request declined", "A mother declined your request to join her care team.", { type: "care_request_declined", grantId: String(grant._id) });
  return sendSuccess(res, { message: "Care request declined.", data: serializeGrant(grant) });
}

export async function listCareTeam(req, res) {
  const { pregnancyId } = req.validated.query;
  const grants = await CareGrant.find({ mother: req.account._id, status: { $in: ["active", "pending"] }, ...(pregnancyId ? { pregnancy: pregnancyId } : {}) }).sort({ isLead: -1, createdAt: 1 }).lean();
  return sendSuccess(res, { message: "Care team loaded.", data: grants.map((g) => serializeGrant(g)) });
}

export async function updateCareMember(req, res) {
  const { grantedScopes, isLead, expiresAt } = req.validated.body;
  const session = await mongoose.startSession();
  let updated;
  try {
    await session.withTransaction(async () => {
      const grant = await CareGrant.findOne({ _id: req.validated.params.id, mother: req.account._id, status: "active" }).session(session);
      if (!grant) return;
      if (isLead === true) await promoteLead(grant, session);
      if (isLead !== undefined) grant.isLead = isLead;
      if (grantedScopes) grant.grantedScopes = grantedScopes;
      if (expiresAt !== undefined) grant.expiresAt = expiresAt;
      await grant.save({ session });
      updated = grant;
    });
  } finally { await session.endSession(); }

  if (!updated) return notFound(res, req, "Care team member not found");
  await audit({ actor: req.account._id, action: "care_grant.updated", subjectType: "CareGrant", subjectId: updated._id, onBehalfOf: req.account._id, meta: { scopes: updated.grantedScopes, isLead: updated.isLead } });
  await notify(updated.worker, "Your care access changed", "A mother updated what you can see.", { type: "care_access_changed", grantId: String(updated._id) });
  return sendSuccess(res, { message: "Care team member updated.", data: serializeGrant(updated) });
}

async function revoke(filter, by, action) {
  const grants = await CareGrant.find({ ...filter, status: { $in: ["active", "pending", "offered"] } }).lean();
  if (!grants.length) return [];
  const ids = grants.map((g) => g._id);
  await CareGrant.updateMany({ _id: { $in: ids } }, { $set: { status: "revoked", revokedAt: new Date(), revokedBy: by, isLead: false, codeHash: null } });
  await Patient.updateMany({ careGrant: { $in: ids } }, { $set: { careGrant: null } }); // shared data stops immediately
  for (const g of grants) {
    await audit({ actor: by, action, subjectType: "CareGrant", subjectId: g._id, onBehalfOf: g.mother });
    if (g.worker && String(g.worker) !== String(by)) await notify(g.worker, "Care access ended", "A mother ended your access to her care team.", { type: "care_access_revoked", grantId: String(g._id) });
  }
  return grants;
}

export async function revokeCareMember(req, res) {
  const revoked = await revoke({ _id: req.validated.params.id, mother: req.account._id }, req.account._id, "care_grant.revoked");
  if (!revoked.length) return notFound(res, req, "Care team member not found");
  return sendSuccess(res, { message: "Access revoked.", data: { id: revoked[0]._id } });
}

export async function revokeAllCareMembers(req, res) {
  const { pregnancyId } = req.validated.query;
  const revoked = await revoke({ mother: req.account._id, ...(pregnancyId ? { pregnancy: pregnancyId } : {}) }, req.account._id, "care_grant.revoked");
  return sendSuccess(res, { message: "All access revoked.", data: { revoked: revoked.length } });
}

// ================= worker side =================================================================

/** POST /healthworker/care-requests { code, patientId?, scopes? } */
export async function redeemCareCode(req, res) {
  const worker = await HealthWorkerProfile.findOne({ account: req.account._id }).lean();
  if (!worker) return notFound(res, req, "Health worker profile not found", "account");
  if ((await recentFailedRedeems(req.account._id)) >= MAX_FAILED_REDEEMS) {
    return problem(res, req, 429, "Too many attempts", "Too many invalid codes. Try again in 15 minutes.", "rate_limited", "code");
  }
  const { code, patientId, scopes } = req.validated.body;

  if (patientId && !(await ownedPatient(req, res, worker, patientId))) return;

  let grant;
  try {
    grant = await CareGrant.findOneAndUpdate(
      { codeHash: hashCareCode(code), status: "offered", codeExpiresAt: { $gt: new Date() } },
      {
        $set: {
          worker: req.account._id, status: "pending", codeHash: null, // single use
          requestedScopes: scopes || DEFAULT_SCOPES, workerPatient: patientId || null,
          facilitySnapshot: { fullName: worker.fullName, occupation: worker.occupation, name: worker.facilityName, code: worker.facilityCode },
        },
      },
      { new: true },
    );
  } catch (error) {
    if (error?.code === 11000) return problem(res, req, 409, "Already requested", "You already have a request or access for this pregnancy.", "duplicate_grant", "code");
    throw error;
  }
  if (!grant) {
    await audit({ actor: req.account._id, action: "care_code.redeem_failed", subjectType: "CareGrant" });
    return sendProblem(res, req, { type: "/problems/not-found", title: "Code not valid", status: 404, detail: "This code is invalid, expired or already used.", errors: [{ field: "code", code: "invalid_or_expired" }] });
  }

  await audit({ actor: req.account._id, action: "care_code.redeemed", subjectType: "CareGrant", subjectId: grant._id, onBehalfOf: grant.mother });
  await notify(grant.mother, "New care request", `${worker.fullName || "A health worker"}${worker.facilityName ? ` (${worker.facilityName})` : ""} asked to join your care team.`, { type: "care_request", grantId: String(grant._id) });
  return sendSuccess(res, { status: 201, message: "Request sent. The mother must approve it.", data: serializeGrant(grant) });
}

export async function listMyCareTeams(req, res) {
  const grants = await CareGrant.find({ worker: req.account._id, status: { $in: ["pending", "active", "declined", "revoked"] } }).sort({ createdAt: -1 }).limit(50).lean();
  const now = new Date();
  return sendSuccess(res, { message: "Care teams loaded.", data: grants.map((g) => serializeGrant({ ...g, status: g.status === "active" && g.expiresAt && g.expiresAt <= now ? "expired" : g.status })) });
}

export async function getSharedOverview(req, res) {
  const grant = await authorizeWorkerForGrant(req.account._id, req.validated.params.grantId);
  if (!grant) return notFound(res, req, "Care access not found or no longer active", "grantId");
  await audit({ actor: req.account._id, action: "mother_data.read", subjectType: "CareGrant", subjectId: grant._id, onBehalfOf: grant.mother, meta: { scopes: grant.grantedScopes, via: "care_team_overview" } });
  return sendSuccess(res, { message: "Shared information loaded.", data: await buildSharedOverview(grant) });
}

export async function leaveCareTeam(req, res) {
  const revoked = await revoke({ _id: req.validated.params.grantId, worker: req.account._id }, req.account._id, "care_grant.left");
  if (!revoked.length) return notFound(res, req, "Care team not found", "grantId");
  await notify(revoked[0].mother, "A health worker left your care team", "A health worker is no longer on your care team.", { type: "care_worker_left" });
  return sendSuccess(res, { message: "You left this care team.", data: { id: revoked[0]._id } });
}

export { CARE_SCOPES };
