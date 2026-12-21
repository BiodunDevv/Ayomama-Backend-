import crypto from "node:crypto";
import AuditEvent from "../../models/AuditEvent.js";
import CareGrant from "../../models/CareGrant.js";
import { hashValue } from "../../utils/authTokens.js";

export const CODE_TTL_MS = 15 * 60_000;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I
export const MAX_FAILED_REDEEMS = 5;

export function generateCareCode() {
  let code = "";
  for (let i = 0; i < 8; i += 1) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return code;
}
export const hashCareCode = (code) => hashValue(String(code).trim().toUpperCase());

/** Append-only audit record. Stores who/what, never clinical content. */
export function audit({ actor, action, subjectType, subjectId = null, onBehalfOf = null, meta = {}, ip = "" }) {
  return AuditEvent.create({ actor, action, subjectType, subjectId, onBehalfOf, meta, ip });
}

/** Failed code guesses by this worker in the last 15 minutes (brute-force guard, shared across instances). */
export async function recentFailedRedeems(workerId) {
  return AuditEvent.countDocuments({ actor: workerId, action: "care_code.redeem_failed", createdAt: { $gte: new Date(Date.now() - CODE_TTL_MS) } });
}

export const isLive = (grant, now = new Date()) =>
  Boolean(grant) && grant.status === "active" && !grant.revokedAt && (!grant.expiresAt || grant.expiresAt > now);

/**
 * Authorization is evaluated on EVERY request (not baked into the token): the grant must be
 * active, unexpired, unrevoked, belong to this worker, and include the scope.
 */
export async function authorizeWorkerForGrant(workerId, grantId, scope) {
  const grant = await CareGrant.findOne({ _id: grantId, worker: workerId }).lean();
  if (!isLive(grant)) return null;
  if (scope && !grant.grantedScopes.includes(scope)) return null;
  return grant;
}

export const serializeGrant = (g, extra = {}) => ({
  id: g._id, status: g.status, isLead: g.isLead, pregnancyId: g.pregnancy,
  requestedScopes: g.requestedScopes, grantedScopes: g.grantedScopes,
  expiresAt: g.expiresAt, grantedAt: g.grantedAt, revokedAt: g.revokedAt, createdAt: g.createdAt,
  worker: g.facilitySnapshot ? { fullName: g.facilitySnapshot.fullName, occupation: g.facilitySnapshot.occupation, facilityName: g.facilitySnapshot.name, facilityCode: g.facilitySnapshot.code } : null,
  ...extra,
});
