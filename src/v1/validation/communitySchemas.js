import { z } from "zod";
import { REPORT_REASONS } from "../../models/CommunityReport.js";
import { objectId, pagination } from "./common.js";

const post = z.object({ postId: objectId });
const text = (max) => z.string().trim().min(1).max(max);

export const listPostsSchema = z.object({ query: pagination });
export const postIdSchema = z.object({ params: post });
export const createPostSchema = z.object({ body: z.object({ content: text(4000) }) });
export const editPostSchema = z.object({ params: post, body: z.object({ content: text(4000) }) });
export const listCommentsSchema = z.object({ params: post, query: pagination });
export const createCommentSchema = z.object({ params: post, body: z.object({ content: text(1500), parentCommentId: objectId.optional() }) });
export const commentIdSchema = z.object({ params: z.object({ commentId: objectId }) });
export const editCommentSchema = z.object({ params: z.object({ commentId: objectId }), body: z.object({ content: text(1500) }) });

const report = z.object({ reason: z.enum(REPORT_REASONS), note: z.string().trim().max(500).optional() });
export const reportPostSchema = z.object({ params: post, body: report });
export const reportCommentSchema = z.object({ params: z.object({ commentId: objectId }), body: report });
export const reportMessageSchema = z.object({ params: z.object({ messageId: objectId }), body: report });

export const blockSchema = z.object({ body: z.object({ accountId: objectId }) });
export const unblockSchema = z.object({ params: z.object({ accountId: objectId }) });

export const listThreadsSchema = z.object({ query: pagination });
export const createThreadSchema = z.object({ body: z.object({ title: z.string().trim().max(160).optional(), targetAccountId: objectId.optional(), content: text(4000).optional() }) });
export const threadIdSchema = z.object({ params: z.object({ threadId: objectId }) });
export const listMessagesSchema = z.object({ params: z.object({ threadId: objectId }), query: z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), before: objectId.optional() }) });
export const createMessageSchema = z.object({ params: z.object({ threadId: objectId }), body: z.object({ content: text(4000) }) });
export const messageIdSchema = z.object({ params: z.object({ messageId: objectId }) });
export const editMessageSchema = z.object({ params: z.object({ messageId: objectId }), body: z.object({ content: text(4000) }) });

export const listWorkersSchema = z.object({ query: pagination.extend({ query: z.string().trim().min(1).max(60).optional() }) });
export const workerIdSchema = z.object({ params: z.object({ workerId: objectId }) });

// ---- admin ----
const roles = z.enum(["mother", "partner", "health_worker", "admin", "super_admin"]);
const iso = z.string().datetime();
export const listReportsSchema = z.object({ query: pagination.extend({ status: z.enum(["open", "actioned", "dismissed"]).default("open"), targetType: z.enum(["post", "comment", "message"]).optional() }) });
export const resolveReportSchema = z.object({
  params: z.object({ id: objectId }),
  body: z.object({ action: z.enum(["dismiss", "remove"]), muteDays: z.number().int().min(1).max(90).optional(), note: z.string().trim().max(500).optional() })
    .refine((b) => b.action === "remove" || !b.muteDays, { message: "muteDays only applies when removing content", path: ["muteDays"] }),
});
export const moderateContentSchema = z.object({ params: z.object({ targetType: z.enum(["post", "comment", "message"]), id: objectId }), body: z.object({ status: z.enum(["visible", "removed"]), note: z.string().trim().max(500).optional() }) });
export const listAccountsSchema = z.object({ query: pagination.extend({ role: roles.optional(), status: z.enum(["pending_onboarding", "active", "suspended"]).optional(), query: z.string().trim().min(1).max(80).optional() }) });
export const accountIdSchema = z.object({ params: z.object({ id: objectId }) });
export const muteSchema = z.object({ params: z.object({ id: objectId }), body: z.object({ days: z.number().int().min(1).max(365), reason: z.string().trim().max(300).optional() }) });
export const auditQuerySchema = z.object({ query: pagination.extend({ action: z.string().trim().max(60).optional(), actor: objectId.optional(), from: iso.optional(), to: iso.optional() }) });
