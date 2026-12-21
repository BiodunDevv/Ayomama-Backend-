import { env } from "../../config/env.js";
import Account from "../../models/Account.js";
import MotherProfile from "../../models/MotherProfile.js";
import PartnerInvite from "../../models/PartnerInvite.js";
import PartnerProfile from "../../models/PartnerProfile.js";
import { hashValue } from "../../utils/authTokens.js";
import { sendProblem, sendSuccess } from "../../utils/problem.js";
import { notFound } from "../utils/access.js";
import { audit } from "../services/careTeam.js";
import {
  INVITE_DAYS, MAX_PARTNERS, activeFilter, canonicalCode, claimInvite, displayCode, findActiveInvite, linkedPartnerCount, maskEmail, newCode, notifyPartnerJoined, releaseInvite,
} from "../services/partnerInvites.js";

const conflict = (res, req, detail, code) => sendProblem(res, req, { type: "/problems/conflict", title: "Conflict", status: 409, detail, errors: [{ field: "invite", code }] });
const inviteUrl = (code) => `${env.frontendUrl.replace(/\/$/, "")}/auth/partner/signup?inviteToken=${code}`;
const statusOf = (i) => (i.acceptedByAccount || i.usedAt ? "used" : i.revokedAt ? "revoked" : i.expiresAt <= new Date() ? "expired" : "active");
const row = (i) => ({ id: i._id, status: statusOf(i), codeHint: i.codeHint || "", invitedEmail: i.invitedEmail || "", expiresAt: i.expiresAt, createdAt: i.createdAt, usedAt: i.usedAt || null });

/** A new invite replaces the previous active one (which is revoked), so a lost code can simply be re-issued. The code is shown once. */
export async function createPartnerInvite(req, res) {
  if (req.account.role !== "mother") {
    return sendProblem(res, req, { type: "/problems/forbidden", title: "Forbidden", status: 403, detail: "Only mothers can create partner invites.", errors: [{ field: "role", code: "forbidden_role" }] });
  }
  if ((await linkedPartnerCount(req.account._id)) >= MAX_PARTNERS) {
    return conflict(res, req, `You can link up to ${MAX_PARTNERS} partners. Remove one before inviting another.`, "partner_limit");
  }
  const code = newCode();
  await PartnerInvite.updateMany({ inviterAccount: req.account._id, ...activeFilter() }, { $set: { revokedAt: new Date() } });
  const invite = await PartnerInvite.create({
    inviterAccount: req.account._id, invitedEmail: (req.validated.body.invitedEmail || "").toLowerCase(),
    tokenHash: hashValue(code), codeHint: code.slice(-4), expiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000),
  });
  return sendSuccess(res, {
    status: 201, message: "Partner invite created successfully.",
    data: { id: invite._id, token: code, inviteCode: displayCode(code), inviteUrl: inviteUrl(code), expiresAt: invite.expiresAt, invitedEmail: invite.invitedEmail },
  });
}

export async function listPartnerInvites(req, res) {
  const [invites, partners] = await Promise.all([
    PartnerInvite.find({ inviterAccount: req.account._id }).sort({ createdAt: -1 }).limit(20).lean(),
    PartnerProfile.find({ linkedMotherAccount: req.account._id }).select("account fullName relationshipLabel inviteAcceptedAt").lean(),
  ]);
  return sendSuccess(res, {
    message: "Invites loaded.",
    data: { invites: invites.map(row), partners: partners.map((p) => ({ accountId: p.account, fullName: p.fullName, relationshipLabel: p.relationshipLabel, joinedAt: p.inviteAcceptedAt })), limits: { maxPartners: MAX_PARTNERS, inviteValidDays: INVITE_DAYS } },
  });
}

export async function revokePartnerInvite(req, res) {
  const r = await PartnerInvite.updateOne({ _id: req.validated.params.id, inviterAccount: req.account._id, ...activeFilter() }, { $set: { revokedAt: new Date() } });
  if (!r.modifiedCount) return notFound(res, req, "Active invite not found");
  return sendSuccess(res, { message: "Invite cancelled.", data: { id: req.validated.params.id } });
}

/** Public, so a partner can preview an invite before signing up. Shows a first name only: no email, no account details. */
export async function getPartnerInvite(req, res) {
  const invite = await findActiveInvite(req.validated.params.token);
  if (!invite) {
    return sendProblem(res, req, { type: "/problems/invite-invalid", title: "Invite is invalid", status: 404, detail: "This partner invite is invalid or expired.", errors: [{ field: "token", code: "invalid_invite" }] });
  }
  const profile = await MotherProfile.findOne({ account: invite.inviterAccount }).select("fullName").lean();
  return sendSuccess(res, {
    message: "Partner invite fetched successfully.",
    data: { invitedEmailHint: maskEmail(invite.invitedEmail), expiresAt: invite.expiresAt, inviter: { firstName: String(profile?.fullName || "").trim().split(/\s+/)[0] || "A mother" } },
  });
}

/** An existing partner account joins a mother. (New partners join by registering with the code.) */
export async function acceptPartnerInvite(req, res) {
  if (req.account.role !== "partner") {
    return sendProblem(res, req, { type: "/problems/forbidden", title: "Forbidden", status: 403, detail: "Only partner accounts can accept partner invites.", errors: [{ field: "role", code: "forbidden_role" }] });
  }
  const found = await findActiveInvite(req.validated.params.token);
  const invalid = () => sendProblem(res, req, { type: "/problems/invite-invalid", title: "Invite is invalid", status: 404, detail: "This partner invite is invalid or expired.", errors: [{ field: "token", code: "invalid_invite" }] });
  if (!found) return invalid();
  if (found.invitedEmail && found.invitedEmail !== req.account.email) return conflict(res, req, "This invite was sent to a different email address.", "invite_email_mismatch");

  const profile = await PartnerProfile.findOne({ account: req.account._id });
  if (profile?.linkedMotherAccount && String(profile.linkedMotherAccount) !== String(found.inviterAccount)) {
    return conflict(res, req, "You are already linked to another mother. Leave that link first.", "already_linked");
  }
  const invite = await claimInvite(found._id);
  if (!invite) return invalid();
  try {
    await PartnerProfile.findOneAndUpdate({ account: req.account._id }, { $set: { linkedMotherAccount: invite.inviterAccount, inviteAcceptedAt: new Date() } }, { upsert: true });
  } catch (e) { await releaseInvite(invite._id); throw e; }
  await PartnerInvite.updateOne({ _id: invite._id }, { $set: { acceptedByAccount: req.account._id } });
  await notifyPartnerJoined(invite.inviterAccount, profile?.fullName);
  await audit({ actor: req.account._id, action: "partner.linked", subjectType: "Account", subjectId: invite.inviterAccount });
  return sendSuccess(res, { message: "Partner invite accepted successfully.", data: { acceptedAt: invite.usedAt } });
}

/** The mother removes a partner's access. */
export async function removePartner(req, res) {
  const p = await PartnerProfile.findOneAndUpdate({ account: req.validated.params.accountId, linkedMotherAccount: req.account._id }, { $set: { linkedMotherAccount: null } });
  if (!p) return notFound(res, req, "Partner not found");
  await audit({ actor: req.account._id, action: "partner.unlinked", subjectType: "Account", subjectId: p.account, meta: { by: "mother" } });
  return sendSuccess(res, { message: "Partner removed. They can no longer see your information.", data: { accountId: p.account } });
}

/** A partner steps away from the link themselves. */
export async function leaveMother(req, res) {
  const p = await PartnerProfile.findOneAndUpdate({ account: req.account._id, linkedMotherAccount: { $ne: null } }, { $set: { linkedMotherAccount: null } });
  if (!p) return notFound(res, req, "You are not linked to a mother");
  await audit({ actor: req.account._id, action: "partner.unlinked", subjectType: "Account", subjectId: p.linkedMotherAccount, meta: { by: "partner" } });
  return sendSuccess(res, { message: "You have left. You no longer see her information.", data: null });
}
