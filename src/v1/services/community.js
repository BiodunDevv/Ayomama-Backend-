import Account from "../../models/Account.js";
import CommunityBlock from "../../models/CommunityBlock.js";
import HealthWorkerProfile from "../../models/HealthWorkerProfile.js";
import MotherProfile from "../../models/MotherProfile.js";
import PartnerProfile from "../../models/PartnerProfile.js";
import { sendProblem } from "../../utils/problem.js";

export const COMMUNITY_ROLES = ["mother", "partner", "health_worker"];
export const AUTO_HIDE_AT = 3; // distinct reporters before content is hidden pending review

/** "Ada Obi" -> "Ada O." for members; health workers keep their full professional name. */
function shortName(full) {
  const parts = String(full || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "AYOMAMA member";
  return parts.length === 1 ? parts[0] : `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

/** Public display info for many accounts in 4 queries. Never email, phone or address of mothers/partners. */
export async function displayMap(accountIds) {
  const ids = [...new Set(accountIds.filter(Boolean).map(String))];
  const accounts = await Account.find({ _id: { $in: ids } }).select("role profilePicture status").lean();
  const byRole = (role) => accounts.filter((a) => a.role === role).map((a) => a._id);
  const [mothers, partners, workers] = await Promise.all([
    MotherProfile.find({ account: { $in: byRole("mother") } }).select("account fullName").lean(),
    PartnerProfile.find({ account: { $in: byRole("partner") } }).select("account fullName").lean(),
    HealthWorkerProfile.find({ account: { $in: byRole("health_worker") } }).select("account fullName occupation facilityName phoneNumber state localGovernment").lean(),
  ]);
  const profile = new Map([...mothers, ...partners, ...workers].map((p) => [String(p.account), p]));
  return new Map(accounts.map((a) => {
    const p = profile.get(String(a._id));
    const isWorker = a.role === "health_worker";
    const base = { id: String(a._id), role: a.role, profilePicture: a.profilePicture || "" };
    if (a.role === "admin" || a.role === "super_admin") return [String(a._id), { ...base, fullName: "AYOMAMA team", label: "AYOMAMA team" }];
    return [String(a._id), {
      ...base, fullName: isWorker ? p?.fullName || "Health worker" : shortName(p?.fullName),
      label: isWorker ? p?.occupation || "Health worker" : a.role,
      ...(isWorker ? { facilityName: p?.facilityName || "", phone: p?.phoneNumber || "", address: [p?.localGovernment, p?.state].filter(Boolean).join(", ") } : {}),
    }];
  }));
}
export const nameOf = (map, id) => map.get(String(id))?.fullName || "AYOMAMA member";

/** Everyone the viewer blocked, or who blocked the viewer. Content from both is hidden from each other. */
export async function blockedIds(accountId) {
  const rows = await CommunityBlock.find({ $or: [{ blocker: accountId }, { blocked: accountId }] }).lean();
  return rows.map((r) => (String(r.blocker) === String(accountId) ? r.blocked : r.blocker));
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const digits = (s) => (s.match(/\d/g) || []).length;
/** Public posts must not carry contact details: keeps members safe from scams and strangers. */
export function containsContactDetails(text) {
  if (EMAIL.test(text)) return true;
  return (text.match(/\+?\d[\d\s().-]{7,}\d/g) || []).some((m) => digits(m) >= 9);
}

export function problem(res, req, status, title, detail, field, code) {
  const type = { 403: "forbidden", 404: "not-found", 409: "conflict", 429: "too-many-requests" }[status] || "validation-error";
  return sendProblem(res, req, { type: `/problems/${type}`, title, status, detail, errors: [{ field, code }] });
}

/** True when allowed; otherwise has already answered the request. */
export function assertCanParticipate(req, res) {
  if (!COMMUNITY_ROLES.includes(req.account.role)) { problem(res, req, 403, "Forbidden", "This account cannot take part in the community.", "role", "forbidden_role"); return false; }
  if (req.account.communityMutedUntil && req.account.communityMutedUntil > new Date()) {
    problem(res, req, 403, "Posting paused", `Your posting is paused until ${req.account.communityMutedUntil.toISOString().slice(0, 10)}. You can still read the community.`, "account", "muted");
    return false;
  }
  return true;
}

export function assertNoContactDetails(res, req, text, field = "content") {
  if (!containsContactDetails(text)) return true;
  problem(res, req, 422, "Please remove contact details", "For your safety, don't share phone numbers or email addresses in the community. Use private messages instead.", field, "contains_contact_details");
  return false;
}
