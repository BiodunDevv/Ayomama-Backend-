import Account from "../../models/Account.js";
import AdminProfile from "../../models/AdminProfile.js";
import AuditEvent from "../../models/AuditEvent.js";
import BlogPost from "../../models/BlogPost.js";
import CommunityComment from "../../models/CommunityComment.js";
import CommunityMessage from "../../models/CommunityMessage.js";
import CommunityPost from "../../models/CommunityPost.js";
import CommunityReport from "../../models/CommunityReport.js";
import HealthWorkerProfile from "../../models/HealthWorkerProfile.js";
import MotherProfile from "../../models/MotherProfile.js";
import PartnerProfile from "../../models/PartnerProfile.js";
import { emitEvent } from "../../messaging/outbox.js";
import { sendSuccess } from "../../utils/problem.js";
import { notFound } from "../utils/access.js";
import { audit } from "../services/careTeam.js";
import { adjustCommentCount } from "./communityController.js";
import { displayMap, nameOf, problem } from "../services/community.js";
import { paginationMeta } from "../validation/common.js";

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const MODELS = { post: CommunityPost, comment: CommunityComment, message: CommunityMessage };
const authorField = { post: "authorAccount", comment: "author", message: "sender" };
const EXCERPT = 280;

// ---------------------------------------------------------------- moderation queue
/** One row per reported item (not per report), most-reported and oldest first. */
export async function listReports(req, res) {
  const { page, limit, status, targetType } = req.validated.query;
  const match = { status, ...(targetType ? { targetType } : {}) };
  const [agg] = await CommunityReport.aggregate([
    { $match: match }, { $sort: { createdAt: 1 } },
    { $group: { _id: { t: "$targetType", id: "$targetId" }, reports: { $sum: 1 }, reasons: { $addToSet: "$reason" }, firstReportAt: { $min: "$createdAt" }, reportId: { $first: "$_id" }, author: { $first: "$targetAuthor" } } },
    { $sort: { reports: -1, firstReportAt: 1 } },
    { $facet: { rows: [{ $skip: (page - 1) * limit }, { $limit: limit }], total: [{ $count: "n" }] } },
  ]);
  const rows = agg.rows;
  const targets = await Promise.all(rows.map((r) => MODELS[r._id.t].findById(r._id.id).lean()));
  const map = await displayMap(rows.map((r) => r.author));
  return sendSuccess(res, {
    message: "Reports loaded.",
    data: rows.map((r, i) => {
      const t = targets[i];
      return {
        reportId: r.reportId, targetType: r._id.t, targetId: r._id.id, reports: r.reports, reasons: r.reasons, firstReportAt: r.firstReportAt,
        author: { id: String(r.author), fullName: nameOf(map, r.author) },
        content: t ? String(t.content || "").slice(0, EXCERPT) : null, contentStatus: t ? (t.deletedAt ? "deleted_by_author" : t.status) : "missing",
      };
    }),
    meta: paginationMeta({ page, limit, total: agg.total[0]?.n || 0 }),
  });
}

/** Moves content between visible / under_review / removed, keeping the comment counter honest. */
async function setContentStatus(type, target, next, by, note) {
  const prev = target.status;
  if (prev === next) return;
  const moderation = { by, at: new Date(), note: note || "" };
  await MODELS[type].updateOne({ _id: target._id }, { $set: { status: next, moderation } });
  if (type === "comment") {
    const wasCounted = prev === "visible", nowCounted = next === "visible";
    if (wasCounted && !nowCounted) await adjustCommentCount(target, -1);
    if (!wasCounted && nowCounted) await adjustCommentCount(target, 1);
  }
}

export async function resolveReport(req, res) {
  const { action, muteDays, note } = req.validated.body;
  const report = await CommunityReport.findById(req.validated.params.id);
  if (!report) return notFound(res, req, "Report not found");
  if (report.status !== "open") return problem(res, req, 409, "Already handled", "This report has already been handled.", "id", "already_resolved");
  const { targetType: type, targetId } = report;
  const target = await MODELS[type].findById(targetId);

  if (target) {
    if (action === "remove") await setContentStatus(type, target, "removed", req.account._id, note);
    else if (target.status === "under_review") await setContentStatus(type, target, "visible", req.account._id, note); // dismissed: hidden content returns
  }
  const handled = await CommunityReport.updateMany({ targetType: type, targetId, status: "open" }, { $set: { status: action === "remove" ? "actioned" : "dismissed", handledBy: req.account._id, handledAt: new Date(), resolution: note || action } });

  if (action === "remove" && muteDays) {
    const until = new Date(Date.now() + muteDays * 86_400_000);
    await Account.updateOne({ _id: report.targetAuthor, $or: [{ communityMutedUntil: null }, { communityMutedUntil: { $lt: until } }] }, { $set: { communityMutedUntil: until } });
    await audit({ actor: req.account._id, action: "account.community_muted", subjectType: "Account", subjectId: report.targetAuthor, meta: { days: muteDays, reason: note || "" } });
  }
  if (action === "remove") {
    await emitEvent("notification.requested", { recipientAccountIds: [String(report.targetAuthor)], category: "community", title: "Your content was removed", body: "It didn't follow the AYOMAMA community guidelines. Open the app for details.", data: { type: "community_content_removed" } }, { dedupeKey: `moderation:${type}:${targetId}` });
  }
  await audit({ actor: req.account._id, action: action === "remove" ? "moderation.content_removed" : "moderation.reports_dismissed", subjectType: type, subjectId: targetId, meta: { reports: handled.modifiedCount, muteDays: muteDays || 0 } });
  return sendSuccess(res, { message: action === "remove" ? "Content removed." : "Reports dismissed.", data: { targetType: type, targetId, reportsClosed: handled.modifiedCount } });
}

/** Undo a removal (or take something down without a report). */
export async function setContentModeration(req, res) {
  const { targetType: type, id } = req.validated.params;
  const target = await MODELS[type].findById(id);
  if (!target) return notFound(res, req, "Content not found");
  const next = req.validated.body.status;
  await setContentStatus(type, target, next, req.account._id, req.validated.body.note);
  await audit({ actor: req.account._id, action: next === "visible" ? "moderation.content_restored" : "moderation.content_removed", subjectType: type, subjectId: target._id, meta: { note: req.validated.body.note || "" } });
  return sendSuccess(res, { message: next === "visible" ? "Content restored." : "Content removed.", data: { targetType: type, targetId: target._id, status: next } });
}

// ---------------------------------------------------------------- accounts
const accountRow = (a) => ({ id: a._id, email: a.email, role: a.role, status: a.status, onboardingCompleted: a.onboardingCompleted, communityMutedUntil: a.communityMutedUntil, createdAt: a.createdAt, lastLoginAt: a.lastLoginAt });

export async function listAccounts(req, res) {
  const { page, limit, role, status, query } = req.validated.query;
  const filter = { ...(role ? { role } : {}), ...(status ? { status } : {}), ...(query ? { email: { $regex: escapeRegex(query.toLowerCase()), $options: "i" } } : {}) };
  const [rows, total] = await Promise.all([Account.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).select("email role status onboardingCompleted communityMutedUntil createdAt lastLoginAt").lean(), Account.countDocuments(filter)]);
  return sendSuccess(res, { message: "Accounts loaded.", data: rows.map(accountRow), meta: paginationMeta({ page, limit, total }) });
}

/** Operational view only: who they are and moderation history. No health data, ever. */
export async function getAccount(req, res) {
  const a = await Account.findById(req.validated.params.id).select("email role status onboardingCompleted communityMutedUntil createdAt lastLoginAt").lean();
  if (!a) return notFound(res, req, "Account not found");
  const profile = await ({ mother: MotherProfile, partner: PartnerProfile, health_worker: HealthWorkerProfile, admin: AdminProfile, super_admin: AdminProfile }[a.role]).findOne({ account: a._id }).select("fullName").lean();
  const [posts, comments, reportsAgainst, reportsMade] = await Promise.all([
    CommunityPost.countDocuments({ authorAccount: a._id, deletedAt: null }), CommunityComment.countDocuments({ author: a._id, deletedAt: null }),
    CommunityReport.countDocuments({ targetAuthor: a._id }), CommunityReport.countDocuments({ reporter: a._id }),
  ]);
  return sendSuccess(res, { message: "Account loaded.", data: { ...accountRow(a), fullName: profile?.fullName || "", activity: { posts, comments, reportsAgainst, reportsMade } } });
}

export async function muteAccount(req, res) {
  const { days, reason } = req.validated.body;
  const acct = await Account.findOneAndUpdate({ _id: req.validated.params.id, role: { $in: ["mother", "partner", "health_worker"] } }, { $set: { communityMutedUntil: new Date(Date.now() + days * 86_400_000) } }, { new: true });
  if (!acct) return notFound(res, req, "Account not found");
  await audit({ actor: req.account._id, action: "account.community_muted", subjectType: "Account", subjectId: acct._id, meta: { days, reason: reason || "" } });
  return sendSuccess(res, { message: "Posting paused for this account.", data: accountRow(acct) });
}
export async function unmuteAccount(req, res) {
  const acct = await Account.findOneAndUpdate({ _id: req.validated.params.id }, { $set: { communityMutedUntil: null } }, { new: true });
  if (!acct) return notFound(res, req, "Account not found");
  await audit({ actor: req.account._id, action: "account.community_unmuted", subjectType: "Account", subjectId: acct._id });
  return sendSuccess(res, { message: "Posting restored for this account.", data: accountRow(acct) });
}

// ---------------------------------------------------------------- audit log & overview
const ADMIN_VISIBLE = /^(blog|moderation|account)\./;
/** super_admin sees everything; admin sees content, moderation and account actions only. */
export async function listAuditEvents(req, res) {
  const { page, limit, action, actor, from, to } = req.validated.query;
  const filter = {
    ...(req.account.role === "super_admin" ? {} : { action: { $regex: ADMIN_VISIBLE } }),
    ...(action ? { action: req.account.role === "super_admin" || ADMIN_VISIBLE.test(action) ? action : "__none__" } : {}),
    ...(actor ? { actor } : {}), ...(from || to ? { createdAt: { ...(from ? { $gte: new Date(from) } : {}), ...(to ? { $lte: new Date(to) } : {}) } } : {}),
  };
  const [rows, total] = await Promise.all([AuditEvent.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).select("-onBehalfOf -ip").lean(), AuditEvent.countDocuments(filter)]);
  return sendSuccess(res, { message: "Audit events loaded.", data: rows.map((e) => ({ id: e._id, at: e.createdAt, actor: e.actor, action: e.action, subjectType: e.subjectType, subjectId: e.subjectId, meta: e.meta })), meta: paginationMeta({ page, limit, total }) });
}

export async function overview(_req, res) {
  const weekAgo = new Date(Date.now() - 7 * 86_400_000);
  const [byRole, byStatus, signups, openTargets, blogs] = await Promise.all([
    Account.aggregate([{ $group: { _id: "$role", n: { $sum: 1 } } }]),
    Account.aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }]),
    Account.countDocuments({ createdAt: { $gte: weekAgo } }),
    CommunityReport.aggregate([{ $match: { status: "open" } }, { $group: { _id: { t: "$targetType", id: "$targetId" } } }, { $count: "n" }]),
    BlogPost.aggregate([{ $match: { deletedAt: null } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
  ]);
  const obj = (rows) => Object.fromEntries(rows.map((r) => [r._id, r.n]));
  return sendSuccess(res, { message: "Overview loaded.", data: { accountsByRole: obj(byRole), accountsByStatus: obj(byStatus), signupsLast7Days: signups, openReports: openTargets[0]?.n || 0, blogsByStatus: obj(blogs) } });
}
