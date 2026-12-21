import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import Account from "../../models/Account.js";
import AdminProfile from "../../models/AdminProfile.js";
import HealthWorkerProfile from "../../models/HealthWorkerProfile.js";
import MotherProfile from "../../models/MotherProfile.js";
import PartnerInvite from "../../models/PartnerInvite.js";
import PartnerProfile from "../../models/PartnerProfile.js";
import { env } from "../../config/env.js";
import { emitEvent } from "../../messaging/outbox.js";
import { audit } from "../services/careTeam.js";
import { claimInvite, findActiveInvite, notifyPartnerJoined, releaseInvite } from "../services/partnerInvites.js";
import {
  generateOtp,
  hashOtp,
  hashValue,
  safeEqual,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from "../../utils/authTokens.js";
import { sendPasswordResetOtpEmail } from "../../utils/brevo.js";
import { sendProblem, sendSuccess } from "../../utils/problem.js";
import { serializeAccount } from "../utils/profileResolver.js";

const REFRESH_COOKIE = "ayomama_refresh_token";

function buildTokenPayload(account) {
  return {
    sub: account._id.toString(),
    role: account.role,
    motherType: account.motherType,
    healthWorkerType: account.healthWorkerType,
  };
}

function refreshCookieOptions() {
  return {
    httpOnly: true,
    sameSite: env.nodeEnv === "production" ? "none" : "lax",
    secure: env.nodeEnv === "production",
    path: "/",
    maxAge: 30 * 24 * 60 * 60 * 1000,
  };
}

export const BCRYPT_COST = Number(process.env.BCRYPT_COST) || 12;
export const MAX_SESSIONS = 5;
export const LOCK_AFTER = 5; // wrong passwords in a row
export const LOCK_MINUTES = 15;
export const OTP_MAX_ATTEMPTS = 5;
const clearRefreshCookie = (res) => {
  const o = refreshCookieOptions();
  res.clearCookie(REFRESH_COOKIE, { httpOnly: o.httpOnly, secure: o.secure, sameSite: o.sameSite, path: o.path });
};

/** Starts (or, with `family`, rotates) a login session. The access token is bound to it via `sid`. */
export async function issueSession(account, req, res, { family } = {}) {
  const sid = new mongoose.Types.ObjectId();
  const fam = family || String(sid);
  const base = { ...buildTokenPayload(account), sid: String(sid), fam };
  const accessToken = signAccessToken(base);
  const refreshToken = signRefreshToken(base);
  const decoded = verifyRefreshToken(refreshToken);
  const entry = { _id: sid, tokenHash: hashValue(refreshToken), expiresAt: new Date(decoded.exp * 1000), userAgent: String(req.headers["user-agent"] || "").slice(0, 200), lastUsedAt: new Date(), createdAt: new Date(), family: fam };

  // Atomic: concurrent logins can't overwrite each other, and the list never grows past MAX_SESSIONS.
  await Account.updateOne({ _id: account._id }, { $set: { lastLoginAt: new Date() }, $push: { refreshTokens: { $each: [entry], $slice: -MAX_SESSIONS } } });
  account.refreshTokens = [...(account.refreshTokens || []), entry].slice(-MAX_SESSIONS);

  if (account.role === "admin" || account.role === "super_admin") {
    res.cookie(REFRESH_COOKIE, refreshToken, refreshCookieOptions());
  }
  return { accessToken, refreshToken };
}

async function createAccount({ email, password, role, language, motherType = null, healthWorkerType = null }) {
  const existing = await Account.findOne({ email: email.toLowerCase() });
  if (existing) {
    return { error: "duplicate" };
  }

  const account = await Account.create({
    email: email.toLowerCase(),
    passwordHash: await bcrypt.hash(password, BCRYPT_COST),
    role,
    language: language || "en",
    motherType,
    healthWorkerType,
    status: "pending_onboarding",
  });

  return { account };
}

export async function registerMother(req, res) {
  const { body } = req.validated;
  const { account, error } = await createAccount({
    email: body.email,
    password: body.password,
    role: "mother",
    language: body.language,
    motherType: body.motherType,
  });

  if (error === "duplicate") {
    return sendProblem(res, req, {
      type: "https://veridom.com/problems/conflict",
      title: "Account already exists",
      status: 409,
      detail: "An account already exists with this email address.",
      errors: [{ field: "email", code: "duplicate_email" }],
    });
  }

  await MotherProfile.create({
    account: account._id,
    fullName: body.fullName,
    phoneNumber: body.phoneNumber,
    address: body.address,
    dueDate: body.dueDate || null,
    lastPeriodDate: body.lastPeriodDate || null,
    pregnancyWeek: body.pregnancyWeek ?? null,
    babyName: body.babyName,
    babyNickname: body.babyNickname,
    babyBirthDate: body.babyBirthDate || null,
    babyBirthWeight: body.babyBirthWeight,
    babyBirthHospital: body.babyBirthHospital,
    healthConcerns: body.healthConcerns,
    emergencyContacts: body.emergencyContacts,
  });

  const tokens = await issueSession(account, req, res);
  return sendSuccess(res, {
    status: 201,
    message: "Mother account created successfully.",
    data: {
      tokens,
      account: await serializeAccount(account),
    },
  });
}

export async function registerPartner(req, res) {
  const { body } = req.validated;
  const invalid = (code = "invalid_invite", detail = "This partner invite is invalid, expired, or has already been used.") => sendProblem(res, req, {
    type: "https://veridom.com/problems/invite-invalid", title: "Invite is invalid", status: 400, detail, errors: [{ field: "inviteToken", code }],
  });

  const found = await findActiveInvite(body.inviteToken);
  if (!found) return invalid();
  if (found.invitedEmail && found.invitedEmail.toLowerCase() !== body.email.toLowerCase()) {
    return invalid("invite_email_mismatch", "This invite was sent to a different email address.");
  }
  const invite = await claimInvite(found._id); // single winner even if two people submit at once
  if (!invite) return invalid();

  const { account, error } = await createAccount({ email: body.email, password: body.password, role: "partner", language: body.language });
  if (error === "duplicate") {
    await releaseInvite(invite._id);
    return sendProblem(res, req, {
      type: "https://veridom.com/problems/conflict", title: "Account already exists", status: 409,
      detail: "An account already exists with this email address.", errors: [{ field: "email", code: "duplicate_email" }],
    });
  }

  try {
    await PartnerProfile.create({
      account: account._id, fullName: body.fullName, phoneNumber: body.phoneNumber, relationshipLabel: body.relationshipLabel,
      linkedMotherAccount: invite.inviterAccount, inviteAcceptedAt: new Date(),
    });
  } catch (e) {
    await Account.deleteOne({ _id: account._id });
    await releaseInvite(invite._id);
    throw e;
  }
  await PartnerInvite.updateOne({ _id: invite._id }, { $set: { acceptedByAccount: account._id } });
  await notifyPartnerJoined(invite.inviterAccount, body.fullName);

  const tokens = await issueSession(account, req, res);
  return sendSuccess(res, { status: 201, message: "Partner account created successfully.", data: { tokens, account: await serializeAccount(account) } });
}

export async function registerHealthWorker(req, res) {
  const { body } = req.validated;
  const { account, error } = await createAccount({
    email: body.email,
    password: body.password,
    role: "health_worker",
    language: body.language,
    healthWorkerType: body.healthWorkerType,
  });

  if (error === "duplicate") {
    return sendProblem(res, req, {
      type: "https://veridom.com/problems/conflict",
      title: "Account already exists",
      status: 409,
      detail: "An account already exists with this email address.",
      errors: [{ field: "email", code: "duplicate_email" }],
    });
  }

  await HealthWorkerProfile.create({
    account: account._id,
    fullName: body.fullName,
    phoneNumber: body.phoneNumber,
    state: body.state,
    localGovernment: body.localGovernment,
    occupation: body.occupation,
    facilityName: body.facilityName,
    facilityCode: body.facilityCode,
  });

  const tokens = await issueSession(account, req, res);
  return sendSuccess(res, {
    status: 201,
    message: "Health worker account created successfully.",
    data: {
      tokens,
      account: await serializeAccount(account),
    },
  });
}

// A real hash to compare against when the email is unknown, so "no such account" costs the same time as "wrong password".
let dummyHash;
const getDummyHash = async () => (dummyHash ||= await bcrypt.hash("not-a-real-password", BCRYPT_COST));

const invalidCredentials = (req, res) => sendProblem(res, req, {
  type: "/problems/invalid-credentials", title: "Incorrect email or password", status: 401,
  detail: "The email or password is incorrect.", errors: [{ field: "password", code: "invalid_credentials" }],
});

/** Shared by login and admin login. Never says which of email/password was wrong. */
async function authenticate(req, res, { adminOnly }) {
  const { email, password } = req.validated.body;
  const account = await Account.findOne({ email: email.toLowerCase() });
  const eligible = account && (!adminOnly || ["admin", "super_admin"].includes(account.role));

  if (eligible && account.security?.lockedUntil && account.security.lockedUntil > new Date()) {
    res.setHeader("Retry-After", String(Math.ceil((account.security.lockedUntil - Date.now()) / 1000)));
    sendProblem(res, req, {
      type: "/problems/too-many-requests", title: "Account temporarily locked", status: 429,
      detail: `Too many incorrect attempts. Try again in ${Math.ceil((account.security.lockedUntil - Date.now()) / 60000)} minutes, or reset your password.`,
      errors: [{ field: "password", code: "account_locked" }],
    });
    return null;
  }

  const ok = await bcrypt.compare(password, eligible ? account.passwordHash : await getDummyHash());
  if (!eligible || !ok) {
    if (eligible) {
      const updated = await Account.findOneAndUpdate({ _id: account._id }, { $inc: { "security.failedLogins": 1 } }, { new: true });
      if (updated.security.failedLogins >= LOCK_AFTER) {
        await Account.updateOne({ _id: account._id }, { $set: { "security.failedLogins": 0, "security.lockedUntil": new Date(Date.now() + LOCK_MINUTES * 60_000) } });
        await audit({ actor: account._id, action: "auth.account_locked", subjectType: "Account", subjectId: account._id, meta: { minutes: LOCK_MINUTES } });
      }
    }
    invalidCredentials(req, res);
    return null;
  }

  if (account.status === "suspended") {
    sendProblem(res, req, { type: "/problems/forbidden", title: "Account suspended", status: 403, detail: "This account has been suspended. Please contact support.", errors: [{ field: "account", code: "suspended" }] });
    return null;
  }
  if (["admin", "super_admin"].includes(account.role) && !(await AdminProfile.findOne({ account: account._id }))) {
    sendProblem(res, req, { type: "https://veridom.com/problems/forbidden", title: "Admin profile missing", status: 403, detail: "This admin account is not configured correctly.", errors: [{ field: "role", code: "admin_profile_missing" }] });
    return null;
  }
  if (account.security?.failedLogins || account.security?.lockedUntil) {
    await Account.updateOne({ _id: account._id }, { $set: { "security.failedLogins": 0, "security.lockedUntil": null } });
  }
  return account;
}

export async function login(req, res) {
  const account = await authenticate(req, res, { adminOnly: false });
  if (!account) return;
  const tokens = await issueSession(account, req, res);
  return sendSuccess(res, { message: "Login successful.", data: { tokens, account: await serializeAccount(account) } });
}

export async function adminLogin(req, res) {
  const account = await authenticate(req, res, { adminOnly: true });
  if (!account) return;
  const tokens = await issueSession(account, req, res);
  return sendSuccess(res, { message: "Admin login successful.", data: { tokens, account: await serializeAccount(account) } });
}

const refreshInvalid = (req, res, code = "invalid") => sendProblem(res, req, {
  type: "https://veridom.com/problems/unauthorized", title: "Refresh token invalid", status: 401,
  detail: "This session has ended. Please sign in again.", errors: [{ field: "refreshToken", code }],
});

/** Rotating refresh tokens: each can be used exactly once. Presenting an already-used one means it leaked, so its whole login family is revoked. */
export async function refresh(req, res) {
  const incomingToken = req.body?.refreshToken || req.cookies?.[REFRESH_COOKIE];
  if (!incomingToken) {
    return sendProblem(res, req, {
      type: "https://veridom.com/problems/unauthorized", title: "Refresh token missing", status: 401,
      detail: "A refresh token is required to renew this session.", errors: [{ field: "refreshToken", code: "missing" }],
    });
  }

  let payload;
  try { payload = verifyRefreshToken(incomingToken); } catch { return refreshInvalid(req, res, "expired_or_invalid"); }
  const hash = hashValue(incomingToken);

  // Atomic take: of two simultaneous refreshes with the same token, only one gets the old entry back.
  const before = await Account.findOneAndUpdate({ _id: payload.sub, "refreshTokens.tokenHash": hash }, { $pull: { refreshTokens: { tokenHash: hash } } }, { new: false });
  if (!before) {
    if (payload.fam) {
      await Account.updateOne({ _id: payload.sub }, { $pull: { refreshTokens: { family: payload.fam } } });
      await audit({ actor: payload.sub, action: "auth.refresh_token_reuse", subjectType: "Account", subjectId: payload.sub, meta: { family: payload.fam } });
    }
    return refreshInvalid(req, res, "reused");
  }
  if (before.status === "suspended") {
    return sendProblem(res, req, { type: "/problems/forbidden", title: "Account suspended", status: 403, detail: "This account has been suspended. Please contact support.", errors: [{ field: "account", code: "suspended" }] });
  }

  const account = await Account.findById(before._id);
  const tokens = await issueSession(account, req, res, { family: payload.fam || undefined });
  return sendSuccess(res, { message: "Session refreshed.", data: { tokens, account: await serializeAccount(account) } });
}

export async function logout(req, res) {
  const incomingToken = req.body?.refreshToken || req.cookies?.[REFRESH_COOKIE];
  const pull = [{ _id: req.auth?.sessionId }];
  if (incomingToken) pull.push({ tokenHash: hashValue(incomingToken) });
  await Account.updateOne({ _id: req.account._id }, { $pull: { refreshTokens: { $or: pull } } }); // the access token stops working immediately too
  clearRefreshCookie(res);
  return sendSuccess(res, { message: "Logout successful.", data: null });
}

export async function logoutAll(req, res) {
  await Account.updateOne({ _id: req.account._id }, { $set: { refreshTokens: [] } });
  await audit({ actor: req.account._id, action: "auth.logout_all", subjectType: "Account", subjectId: req.account._id });
  clearRefreshCookie(res);
  return sendSuccess(res, { message: "Signed out of every device.", data: null });
}

export async function listSessions(req, res) {
  const now = new Date();
  const rows = (req.account.refreshTokens || []).filter((t) => t.expiresAt > now);
  return sendSuccess(res, {
    message: "Sessions loaded.",
    data: rows.map((t) => ({ id: t._id, device: t.userAgent || "Unknown device", signedInAt: t.createdAt || null, lastUsedAt: t.lastUsedAt, expiresAt: t.expiresAt, current: String(t._id) === req.auth.sessionId })).reverse(),
  });
}

export async function revokeSession(req, res) {
  const r = await Account.updateOne({ _id: req.account._id, "refreshTokens._id": req.validated.params.id }, { $pull: { refreshTokens: { _id: req.validated.params.id } } });
  if (!r.matchedCount) {
    return sendProblem(res, req, { type: "/problems/not-found", title: "Not found", status: 404, detail: "Session not found.", errors: [{ field: "id", code: "not_found" }] });
  }
  return sendSuccess(res, { message: "Session ended.", data: { id: req.validated.params.id } });
}

export async function me(req, res) {
  return sendSuccess(res, {
    message: "Current account fetched successfully.",
    data: await serializeAccount(req.account),
  });
}

const OTP_TTL_MS = 10 * 60 * 1000;
const RESEND_MS = 60 * 1000;
const otpInvalid = (req, res) => sendProblem(res, req, {
  type: "https://veridom.com/problems/otp-invalid", title: "Invalid or expired code", status: 400,
  detail: "The code is incorrect or has expired. Request a new one.", errors: [{ field: "otp", code: "invalid_otp" }],
});

/** Same answer whether or not the account exists, so this can't be used to find out who has an account. */
export async function forgotPassword(req, res) {
  const email = req.validated.body.email.toLowerCase();
  const generic = () => sendSuccess(res, { message: "If an account exists for this email, a reset code has been sent.", data: { email, expiresInSeconds: OTP_TTL_MS / 1000 } });
  const account = await Account.findOne({ email });
  if (!account || account.status === "suspended") return generic();

  const now = new Date();
  if (account.passwordReset?.resendAvailableAt && account.passwordReset.resendAvailableAt > now) return generic(); // cooldown, silently

  const otp = generateOtp();
  await Account.updateOne({ _id: account._id }, { $set: { passwordReset: { otpHash: hashOtp(email, otp), expiresAt: new Date(Date.now() + OTP_TTL_MS), attempts: 0, resendAvailableAt: new Date(Date.now() + RESEND_MS), verifiedAt: null } } });
  // Not awaited: a slow mail provider must not make "exists" distinguishable from "doesn't exist" by timing.
  sendPasswordResetOtpEmail({ email: account.email, otp }).catch((error) => console.error("reset email failed:", error?.message));
  return generic();
}

export async function adminForgotPassword(req, res) {
  const email = req.validated.body.email.toLowerCase();
  const account = await Account.findOne({ email, role: { $in: ["admin", "super_admin"] } }).select("_id");
  if (!account) return sendSuccess(res, { message: "If an account exists for this email, a reset code has been sent.", data: { email, expiresInSeconds: OTP_TTL_MS / 1000 } });
  return forgotPassword(req, res);
}

/**
 * Spends one of the attempts BEFORE comparing, in a single atomic step, so parallel guesses can't beat the limit.
 * Returns the account when the code matches; sends the error and returns null otherwise.
 */
async function spendOtpAttempt(req, res, { email, otp }) {
  const addr = email.toLowerCase();
  const doc = await Account.findOneAndUpdate(
    { email: addr, "passwordReset.otpHash": { $ne: null }, "passwordReset.expiresAt": { $gt: new Date() }, "passwordReset.attempts": { $lt: OTP_MAX_ATTEMPTS } },
    { $inc: { "passwordReset.attempts": 1 } },
    { new: true },
  );
  if (!doc) { otpInvalid(req, res); return null; }
  if (!safeEqual(doc.passwordReset.otpHash, hashOtp(addr, otp))) {
    if (doc.passwordReset.attempts >= OTP_MAX_ATTEMPTS) await Account.updateOne({ _id: doc._id }, { $set: { "passwordReset.otpHash": null } }); // burned: a new code is required
    otpInvalid(req, res);
    return null;
  }
  return doc;
}

export async function verifyResetOtp(req, res) {
  const account = await spendOtpAttempt(req, res, req.validated.body);
  if (!account) return;
  await Account.updateOne({ _id: account._id }, { $set: { "passwordReset.verifiedAt": new Date() } });
  return sendSuccess(res, { message: "OTP verified successfully.", data: { verified: true } });
}

export async function resetPassword(req, res) {
  const { newPassword } = req.validated.body;
  const account = await spendOtpAttempt(req, res, req.validated.body);
  if (!account) return;
  // Single use, even if the same valid code is submitted twice at once.
  const used = await Account.updateOne(
    { _id: account._id, "passwordReset.otpHash": account.passwordReset.otpHash },
    { $set: { passwordHash: await bcrypt.hash(newPassword, BCRYPT_COST), passwordReset: { otpHash: null, expiresAt: null, attempts: 0, resendAvailableAt: null, verifiedAt: null }, refreshTokens: [], "security.failedLogins": 0, "security.lockedUntil": null, "security.passwordChangedAt": new Date() } },
  );
  if (!used.modifiedCount) return otpInvalid(req, res);
  await emitEvent("notification.requested", { recipientAccountIds: [String(account._id)], category: "account_security", title: "Your password was changed", body: "If this wasn't you, reset your password again and contact support.", data: { type: "password_reset" } }, { dedupeKey: `pwreset:${account._id}:${Date.now()}` });
  return sendSuccess(res, { message: "Password reset successful.", data: null });
}

export async function adminResetPassword(req, res) {
  const account = await Account.findOne({ email: req.validated.body.email.toLowerCase(), role: { $in: ["admin", "super_admin"] } }).select("_id");
  if (!account) return otpInvalid(req, res);
  return resetPassword(req, res);
}
