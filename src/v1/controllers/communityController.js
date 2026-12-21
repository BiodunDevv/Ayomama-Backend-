import mongoose from "mongoose";
import Account from "../../models/Account.js";
import CommunityBlock from "../../models/CommunityBlock.js";
import CommunityComment from "../../models/CommunityComment.js";
import CommunityLike from "../../models/CommunityLike.js";
import CommunityMessage from "../../models/CommunityMessage.js";
import CommunityPost from "../../models/CommunityPost.js";
import CommunityReport from "../../models/CommunityReport.js";
import CommunityThread from "../../models/CommunityThread.js";
import HealthWorkerFollow from "../../models/HealthWorkerFollow.js";
import HealthWorkerProfile from "../../models/HealthWorkerProfile.js";
import { emitEvent } from "../../messaging/outbox.js";
import { emitToRoom } from "../../realtime/socketServer.js";
import { sendSuccess } from "../../utils/problem.js";
import { notFound } from "../utils/access.js";
import { paginationMeta } from "../validation/common.js";
import { AUTO_HIDE_AT, assertCanParticipate, assertNoContactDetails, blockedIds, displayMap, nameOf, problem } from "../services/community.js";

const LIMITS = { postsPerHour: 10, commentsPerHour: 60, messagesPerHour: 120 };
const HOUR_AGO = () => new Date(Date.now() - 3600_000);
const live = { deletedAt: null, status: "visible" };

// ------------------------------------------------------------------ mapping
const mapAuthor = (map, id) => { const p = map.get(String(id)); return { id: String(id), fullName: nameOf(map, id), role: p?.role || "", label: p?.label || "", profilePicture: p?.profilePicture || "" }; };

function mapComment(c, map, viewerId, replies = []) {
  return {
    id: String(c._id), postId: String(c.post), author: mapAuthor(map, c.author), authorName: nameOf(map, c.author), content: c.content,
    mine: String(c.author) === String(viewerId), edited: Boolean(c.editedAt), createdAt: c.createdAt,
    replies: replies.map((r) => ({ id: String(r._id), author: mapAuthor(map, r.author), authorName: nameOf(map, r.author), content: r.content, mine: String(r.author) === String(viewerId), edited: Boolean(r.editedAt), createdAt: r.createdAt })),
  };
}

/** Batched: a page of posts costs a handful of queries, not one per post/comment/author. */
async function mapPosts(posts, viewerId, blocked) {
  if (!posts.length) return [];
  const postIds = posts.map((p) => p._id);
  const notBlocked = { author: { $nin: blocked } };
  const [likes, tops] = await Promise.all([
    CommunityLike.find({ post: { $in: postIds }, account: viewerId }).select("post").lean(),
    Promise.all(postIds.map((id) => CommunityComment.find({ post: id, parent: null, ...live, ...notBlocked }).sort({ createdAt: -1 }).limit(5).lean())),
  ]);
  const topIds = tops.flat().map((c) => c._id);
  const replies = topIds.length ? await CommunityComment.find({ parent: { $in: topIds }, ...live, ...notBlocked }).sort({ createdAt: 1 }).limit(300).lean() : [];
  const map = await displayMap([...posts.map((p) => p.authorAccount), ...tops.flat().map((c) => c.author), ...replies.map((r) => r.author)]);
  const liked = new Set(likes.map((l) => String(l.post)));
  return posts.map((post, i) => ({
    id: String(post._id), author: mapAuthor(map, post.authorAccount), content: post.content, likes: post.likeCount, liked: liked.has(String(post._id)),
    mine: String(post.authorAccount) === String(viewerId), edited: Boolean(post.editedAt), commentsCount: post.commentCount, createdAt: post.createdAt,
    comments: tops[i].reverse().map((c) => mapComment(c, map, viewerId, replies.filter((r) => String(r.parent) === String(c._id)))),
  }));
}

async function loadPost(req, res, id, { own = false } = {}) {
  const post = mongoose.isValidObjectId(id) ? await CommunityPost.findOne({ _id: id, ...live, ...(own ? { authorAccount: req.account._id } : {}) }) : null;
  if (!post) { notFound(res, req, "Post not found", "postId"); return null; }
  if (!own && (await blockedIds(req.account._id)).some((b) => String(b) === String(post.authorAccount))) { notFound(res, req, "Post not found", "postId"); return null; }
  return post;
}

// ------------------------------------------------------------------ posts
export async function listCommunityPosts(req, res) {
  const { page, limit } = req.validated.query;
  const blocked = await blockedIds(req.account._id);
  const filter = { ...live, authorAccount: { $nin: blocked } };
  const [posts, total] = await Promise.all([
    CommunityPost.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    CommunityPost.countDocuments(filter),
  ]);
  return sendSuccess(res, { message: "Community posts loaded successfully.", data: await mapPosts(posts, req.account._id, blocked), meta: paginationMeta({ page, limit, total }) });
}

export async function getCommunityPost(req, res) {
  const post = await loadPost(req, res, req.validated.params.postId);
  if (!post) return;
  const blocked = await blockedIds(req.account._id);
  return sendSuccess(res, { message: "Post loaded.", data: (await mapPosts([post.toObject()], req.account._id, blocked))[0] });
}

export async function createCommunityPost(req, res) {
  if (!assertCanParticipate(req, res)) return;
  const { content } = req.validated.body;
  if (!assertNoContactDetails(res, req, content)) return;
  if ((await CommunityPost.countDocuments({ authorAccount: req.account._id, createdAt: { $gt: HOUR_AGO() } })) >= LIMITS.postsPerHour) {
    return problem(res, req, 429, "Slow down", "You've posted a lot in the last hour. Please try again later.", "content", "rate_limited");
  }
  const post = await CommunityPost.create({ authorAccount: req.account._id, content });
  const [mapped] = await mapPosts([post.toObject()], req.account._id, []);
  emitToRoom(`account:${req.account._id}`, "community:post.updated", mapped);
  return sendSuccess(res, { status: 201, message: "Community post created successfully.", data: mapped });
}

export async function editCommunityPost(req, res) {
  if (!assertCanParticipate(req, res)) return;
  const { content } = req.validated.body;
  if (!assertNoContactDetails(res, req, content)) return;
  const post = await CommunityPost.findOneAndUpdate({ _id: req.validated.params.postId, authorAccount: req.account._id, ...live }, { $set: { content, editedAt: new Date() } }, { new: true });
  if (!post) return notFound(res, req, "Post not found", "postId");
  return sendSuccess(res, { message: "Post updated.", data: (await mapPosts([post.toObject()], req.account._id, []))[0] });
}

export async function deleteCommunityPost(req, res) {
  const post = await CommunityPost.findOneAndUpdate({ _id: req.validated.params.postId, authorAccount: req.account._id, deletedAt: null }, { $set: { deletedAt: new Date(), deletedBy: req.account._id } });
  if (!post) return notFound(res, req, "Post not found", "postId");
  return sendSuccess(res, { message: "Post deleted.", data: { id: post._id } });
}

/** Toggle, safe under double taps: the unique index decides who wins, the counter follows the real outcome. */
export async function toggleCommunityPostLike(req, res) {
  const post = await loadPost(req, res, req.validated.params.postId);
  if (!post) return;
  const removed = await CommunityLike.deleteOne({ post: post._id, account: req.account._id });
  if (removed.deletedCount) await CommunityPost.updateOne({ _id: post._id }, { $inc: { likeCount: -1 } });
  else {
    try { await CommunityLike.create({ post: post._id, account: req.account._id }); await CommunityPost.updateOne({ _id: post._id }, { $inc: { likeCount: 1 } }); }
    catch (error) { if (error?.code !== 11000) throw error; }
  }
  const fresh = await CommunityPost.findById(post._id).lean();
  return sendSuccess(res, { message: "Post reaction updated successfully.", data: (await mapPosts([fresh], req.account._id, []))[0] });
}

// ------------------------------------------------------------------ comments
export async function listComments(req, res) {
  const post = await loadPost(req, res, req.validated.params.postId);
  if (!post) return;
  const { page, limit } = req.validated.query;
  const blocked = await blockedIds(req.account._id);
  const filter = { post: post._id, parent: null, ...live, author: { $nin: blocked } };
  const [tops, total] = await Promise.all([CommunityComment.find(filter).sort({ createdAt: 1 }).skip((page - 1) * limit).limit(limit).lean(), CommunityComment.countDocuments(filter)]);
  const replies = tops.length ? await CommunityComment.find({ parent: { $in: tops.map((c) => c._id) }, ...live, author: { $nin: blocked } }).sort({ createdAt: 1 }).lean() : [];
  const map = await displayMap([...tops.map((c) => c.author), ...replies.map((r) => r.author)]);
  return sendSuccess(res, { message: "Comments loaded.", data: tops.map((c) => mapComment(c, map, req.account._id, replies.filter((r) => String(r.parent) === String(c._id)))), meta: paginationMeta({ page, limit, total }) });
}

export async function addCommunityComment(req, res) {
  if (!assertCanParticipate(req, res)) return;
  const post = await loadPost(req, res, req.validated.params.postId);
  if (!post) return;
  const { content, parentCommentId } = req.validated.body;
  if (!assertNoContactDetails(res, req, content)) return;
  let parent = null;
  if (parentCommentId) {
    parent = await CommunityComment.findOne({ _id: parentCommentId, post: post._id, parent: null, ...live });
    if (!parent) return notFound(res, req, "Comment not found", "parentCommentId");
  }
  if ((await CommunityComment.countDocuments({ author: req.account._id, createdAt: { $gt: HOUR_AGO() } })) >= LIMITS.commentsPerHour) {
    return problem(res, req, 429, "Slow down", "You've commented a lot in the last hour. Please try again later.", "content", "rate_limited");
  }
  const comment = await CommunityComment.create({ post: post._id, parent: parent?._id ?? null, author: req.account._id, content });
  await CommunityPost.updateOne({ _id: post._id }, { $inc: { commentCount: 1 } });

  // tell the post/comment owner, generically (no content on a lock screen)
  const owner = String((parent || post).authorAccount ?? (parent || post).author);
  if (owner !== String(req.account._id)) {
    await emitEvent("notification.requested", { recipientAccountIds: [owner], category: "community", title: parent ? "New reply" : "New comment", body: "Someone responded to you in the community.", data: { type: "community_reply", postId: String(post._id) } },
      { dedupeKey: `community-comment:${comment._id}` });
  }
  const fresh = await CommunityPost.findById(post._id).lean();
  return sendSuccess(res, { message: "Comment saved successfully.", data: (await mapPosts([fresh], req.account._id, await blockedIds(req.account._id)))[0], meta: { commentId: String(comment._id) } });
}

export async function editComment(req, res) {
  if (!assertCanParticipate(req, res)) return;
  if (!assertNoContactDetails(res, req, req.validated.body.content)) return;
  const c = await CommunityComment.findOneAndUpdate({ _id: req.validated.params.commentId, author: req.account._id, ...live }, { $set: { content: req.validated.body.content, editedAt: new Date() } }, { new: true });
  if (!c) return notFound(res, req, "Comment not found", "commentId");
  return sendSuccess(res, { message: "Comment updated.", data: mapComment(c, await displayMap([c.author]), req.account._id) });
}

export async function deleteComment(req, res) {
  const c = await CommunityComment.findOneAndUpdate({ _id: req.validated.params.commentId, author: req.account._id, deletedAt: null }, { $set: { deletedAt: new Date(), deletedBy: req.account._id } });
  if (!c) return notFound(res, req, "Comment not found", "commentId");
  await adjustCommentCount(c);
  return sendSuccess(res, { message: "Comment deleted.", data: { id: c._id } });
}
/** Removing a top-level comment removes its replies from the count too. */
export async function adjustCommentCount(comment, delta = -1) {
  const replies = comment.parent ? 0 : await CommunityComment.countDocuments({ parent: comment._id, ...live });
  await CommunityPost.updateOne({ _id: comment.post }, { $inc: { commentCount: delta * (1 + replies) } });
}

// ------------------------------------------------------------------ reports & blocks
async function createReport(req, res, { targetType, target, authorId, hideable }) {
  if (String(authorId) === String(req.account._id)) return problem(res, req, 409, "Not allowed", "You can't report your own content.", "target", "own_content");
  const { reason, note } = req.validated.body;
  try {
    await CommunityReport.create({ reporter: req.account._id, targetType, targetId: target._id, targetAuthor: authorId, reason, note: note || "" });
  } catch (error) {
    if (error?.code === 11000) return sendSuccess(res, { message: "Thanks, you already reported this. Our team will review it.", data: { reported: true } });
    throw error;
  }
  const Model = target.constructor;
  const updated = await Model.findByIdAndUpdate(target._id, { $inc: { reportCount: 1 } }, { new: true }).select("reportCount status");
  if (hideable && updated?.reportCount >= AUTO_HIDE_AT && updated.status === "visible") {
    await Model.updateOne({ _id: target._id, status: "visible" }, { $set: { status: "under_review" } }); // hidden until a moderator decides
    if (targetType === "comment") await adjustCommentCount(target);
  }
  return sendSuccess(res, { status: 201, message: "Thanks. Our team will review this.", data: { reported: true } });
}

export async function reportPost(req, res) {
  const post = await loadPost(req, res, req.validated.params.postId);
  if (post) return createReport(req, res, { targetType: "post", target: post, authorId: post.authorAccount, hideable: true });
}
export async function reportComment(req, res) {
  const c = await CommunityComment.findOne({ _id: req.validated.params.commentId, ...live });
  if (!c) return notFound(res, req, "Comment not found", "commentId");
  return createReport(req, res, { targetType: "comment", target: c, authorId: c.author, hideable: true });
}
export async function reportMessage(req, res) {
  const m = await CommunityMessage.findOne({ _id: req.validated.params.messageId, deletedAt: null });
  const thread = m && (await CommunityThread.findOne({ _id: m.thread, participantAccounts: req.account._id }).lean());
  if (!thread) return notFound(res, req, "Message not found", "messageId");
  return createReport(req, res, { targetType: "message", target: m, authorId: m.sender, hideable: false });
}

export async function blockAccount(req, res) {
  const target = req.validated.body.accountId;
  if (target === String(req.account._id)) return problem(res, req, 422, "Not allowed", "You can't block yourself.", "accountId", "self");
  if (!(await Account.exists({ _id: target, role: { $in: ["mother", "partner", "health_worker"] } }))) return notFound(res, req, "Account not found", "accountId");
  await CommunityBlock.updateOne({ blocker: req.account._id, blocked: target }, { $setOnInsert: { blocker: req.account._id, blocked: target } }, { upsert: true });
  return sendSuccess(res, { status: 201, message: "Blocked. You won't see each other's posts or messages.", data: { accountId: target, blocked: true } });
}
export async function unblockAccount(req, res) {
  const r = await CommunityBlock.deleteOne({ blocker: req.account._id, blocked: req.validated.params.accountId });
  if (!r.deletedCount) return notFound(res, req, "Block not found", "accountId");
  return sendSuccess(res, { message: "Unblocked.", data: { accountId: req.validated.params.accountId, blocked: false } });
}
export async function listBlocks(req, res) {
  const rows = await CommunityBlock.find({ blocker: req.account._id }).sort({ createdAt: -1 }).lean();
  const map = await displayMap(rows.map((r) => r.blocked));
  return sendSuccess(res, { message: "Blocked accounts loaded.", data: rows.map((r) => ({ accountId: String(r.blocked), fullName: nameOf(map, r.blocked), blockedAt: r.createdAt })) });
}

// ------------------------------------------------------------------ private threads
const pairKey = (a, b) => [String(a), String(b)].sort().join(":");
const isMember = (role) => role === "mother" || role === "partner";

async function mapThreads(threads, viewerId) {
  const map = await displayMap(threads.flatMap((t) => t.participantAccounts));
  const unread = await Promise.all(threads.map((t) => {
    const at = t.reads?.find((r) => String(r.account) === String(viewerId))?.at;
    return CommunityMessage.countDocuments({ thread: t._id, sender: { $ne: viewerId }, deletedAt: null, status: "visible", ...(at ? { createdAt: { $gt: at } } : {}) });
  }));
  return threads.map((t, i) => {
    const otherId = t.participantAccounts.find((id) => String(id) !== String(viewerId));
    const other = map.get(String(otherId));
    return {
      id: String(t._id), title: t.title || other?.fullName || "Conversation", participantCount: t.participantAccounts.length,
      preview: t.lastMessagePreview || "Tap to start your conversation.", latestMessageAt: t.latestMessageAt, unreadCount: unread[i],
      targetHealthWorkerAccount: t.targetHealthWorkerAccount ? String(t.targetHealthWorkerAccount) : null,
      // a mother's or partner's contact details are never shown to the other side; a worker's professional ones are
      participant: other ? { id: other.id, fullName: other.fullName, roleLabel: other.label, profilePicture: other.profilePicture, ...(other.role === "health_worker" ? { phoneNumber: other.phone, facilityName: other.facilityName, address: other.address } : {}) } : null,
    };
  });
}

export async function listCommunityThreads(req, res) {
  const { page, limit } = req.validated.query;
  const blocked = await blockedIds(req.account._id);
  const filter = { participantAccounts: req.account._id, $nor: [{ participantAccounts: { $in: blocked } }] };
  const [threads, total] = await Promise.all([CommunityThread.find(filter).sort({ latestMessageAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), CommunityThread.countDocuments(filter)]);
  return sendSuccess(res, { message: "Message threads loaded successfully.", data: await mapThreads(threads, req.account._id), meta: paginationMeta({ page, limit, total }) });
}

async function appendMessage(thread, sender, content) {
  const msg = await CommunityMessage.create({ thread: thread._id, sender: sender._id, content });
  await CommunityThread.updateOne({ _id: thread._id }, { $set: { latestMessageAt: msg.createdAt, lastMessagePreview: content.slice(0, 120), lastMessageSender: sender._id } });
  const recipients = thread.participantAccounts.filter((id) => String(id) !== String(sender._id)).map(String);
  if (recipients.length) {
    // one notice per thread per minute, generic text
    await emitEvent("notification.requested", { recipientAccountIds: recipients, category: "community", title: "New message", body: "You have a new message in AYOMAMA.", data: { type: "community_message", threadId: String(thread._id) } },
      { dedupeKey: `dm:${thread._id}:${Math.floor(Date.now() / 60_000)}` });
  }
  return msg;
}
const messagePayload = (m, map, viewerId) => ({
  id: String(m._id), senderId: String(m.sender), role: String(m.sender) === String(viewerId) ? "user" : "assistant", mine: String(m.sender) === String(viewerId), senderName: nameOf(map, m.sender),
  content: m.deletedAt || m.status === "removed" ? "" : m.content, deleted: Boolean(m.deletedAt || m.status === "removed"), edited: Boolean(m.editedAt), createdAt: m.createdAt,
});

export async function createCommunityThread(req, res) {
  if (!assertCanParticipate(req, res)) return;
  const { title, targetAccountId, content } = req.validated.body;
  if (!targetAccountId) return problem(res, req, 422, "Validation failed", "Choose who you want to message.", "targetAccountId", "required");
  const target = await Account.findOne({ _id: targetAccountId, status: "active", role: { $in: ["mother", "partner", "health_worker"] } }).select("role").lean();
  if (!target || String(target._id) === String(req.account._id)) return notFound(res, req, "Account not found", "targetAccountId");

  // Only mother/partner <-> health worker conversations exist; strangers can't DM each other.
  const allowedPair = (isMember(req.account.role) && target.role === "health_worker") || (req.account.role === "health_worker" && isMember(target.role));
  if (!allowedPair) return problem(res, req, 403, "Not allowed", "You can message health workers from the community.", "targetAccountId", "dm_not_allowed");
  if ((await blockedIds(req.account._id)).some((b) => String(b) === String(target._id))) return problem(res, req, 403, "Not allowed", "You can't message this person.", "targetAccountId", "blocked");

  const key = pairKey(req.account._id, target._id);
  let thread = await CommunityThread.findOne({ pairKey: key });
  if (!thread && req.account.role === "health_worker") return problem(res, req, 403, "Not allowed", "Health workers can reply once a mother has started the conversation.", "targetAccountId", "worker_cannot_initiate");
  if (!thread) {
    try {
      thread = await CommunityThread.create({ title: title || "", pairKey: key, participantAccounts: [req.account._id, target._id], targetHealthWorkerAccount: target.role === "health_worker" ? target._id : null });
    } catch (error) { if (error?.code !== 11000) throw error; thread = await CommunityThread.findOne({ pairKey: key }); }
  }
  if (content) {
    if ((await CommunityMessage.countDocuments({ sender: req.account._id, createdAt: { $gt: HOUR_AGO() } })) >= LIMITS.messagesPerHour) return problem(res, req, 429, "Slow down", "Too many messages in the last hour.", "content", "rate_limited");
    await appendMessage(thread, req.account, content);
  }
  const fresh = await CommunityThread.findById(thread._id).lean();
  return sendSuccess(res, { status: 201, message: "Message thread created successfully.", data: (await mapThreads([fresh], req.account._id))[0] });
}

async function myThread(req, res, id) {
  const thread = mongoose.isValidObjectId(id) ? await CommunityThread.findOne({ _id: id, participantAccounts: req.account._id }) : null;
  if (!thread) { notFound(res, req, "Thread not found", "threadId"); return null; }
  return thread;
}

export async function listThreadMessages(req, res) {
  const thread = await myThread(req, res, req.validated.params.threadId);
  if (!thread) return;
  const { limit, before } = req.validated.query;
  const rows = await CommunityMessage.find({ thread: thread._id, ...(before ? { _id: { $lt: before } } : {}) }).sort({ _id: -1 }).limit(limit + 1).lean();
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit).reverse();
  const map = await displayMap(page.map((m) => m.sender));
  return sendSuccess(res, { message: "Thread messages loaded successfully.", data: page.map((m) => messagePayload(m, map, req.account._id)), meta: { hasMore, nextBefore: hasMore ? String(page[0]._id) : null } });
}

export async function createThreadMessage(req, res) {
  if (!assertCanParticipate(req, res)) return;
  const thread = await myThread(req, res, req.validated.params.threadId);
  if (!thread) return;
  const other = thread.participantAccounts.find((id) => String(id) !== String(req.account._id));
  if ((await blockedIds(req.account._id)).some((b) => String(b) === String(other))) return problem(res, req, 403, "Not allowed", "You can't message this person.", "threadId", "blocked");
  if ((await CommunityMessage.countDocuments({ sender: req.account._id, createdAt: { $gt: HOUR_AGO() } })) >= LIMITS.messagesPerHour) return problem(res, req, 429, "Slow down", "Too many messages in the last hour.", "content", "rate_limited");
  const msg = await appendMessage(thread, req.account, req.validated.body.content);
  const payload = messagePayload(msg, await displayMap([req.account._id]), req.account._id);
  for (const id of thread.participantAccounts) emitToRoom(`account:${id}`, "message:created", { threadId: String(thread._id), message: { ...payload, role: String(id) === String(req.account._id) ? "user" : "assistant", mine: String(id) === String(req.account._id) } });
  return sendSuccess(res, { status: 201, message: "Message sent successfully.", data: payload });
}

export async function markThreadRead(req, res) {
  const thread = await myThread(req, res, req.validated.params.threadId);
  if (!thread) return;
  await CommunityThread.updateOne({ _id: thread._id }, { $pull: { reads: { account: req.account._id } } });
  await CommunityThread.updateOne({ _id: thread._id }, { $push: { reads: { account: req.account._id, at: new Date() } } });
  return sendSuccess(res, { message: "Marked as read.", data: { threadId: String(thread._id) } });
}

export async function editMessage(req, res) {
  if (!assertCanParticipate(req, res)) return;
  const m = await CommunityMessage.findOneAndUpdate({ _id: req.validated.params.messageId, sender: req.account._id, deletedAt: null, status: "visible" }, { $set: { content: req.validated.body.content, editedAt: new Date() } }, { new: true });
  if (!m) return notFound(res, req, "Message not found", "messageId");
  return sendSuccess(res, { message: "Message updated.", data: messagePayload(m, await displayMap([m.sender]), req.account._id) });
}
export async function deleteMessage(req, res) {
  const m = await CommunityMessage.findOneAndUpdate({ _id: req.validated.params.messageId, sender: req.account._id, deletedAt: null }, { $set: { deletedAt: new Date() } });
  if (!m) return notFound(res, req, "Message not found", "messageId");
  return sendSuccess(res, { message: "Message deleted.", data: { id: m._id } });
}

// ------------------------------------------------------------------ health worker directory
export async function listCommunityHealthWorkers(req, res) {
  const { page, limit, query } = req.validated.query;
  const profileFilter = query ? { $or: ["fullName", "facilityName", "state", "localGovernment", "occupation"].map((f) => ({ [f]: { $regex: query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } })) } : {};
  const accountIds = query ? (await HealthWorkerProfile.find(profileFilter).select("account").lean()).map((p) => p.account) : null;
  const filter = { role: "health_worker", status: "active", onboardingCompleted: true, ...(accountIds ? { _id: { $in: accountIds } } : {}) };
  const [accounts, total, follows] = await Promise.all([
    Account.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).select("profilePicture").lean(),
    Account.countDocuments(filter),
    HealthWorkerFollow.find({ followerAccount: req.account._id }).lean(),
  ]);
  const followSet = new Set(follows.map((f) => String(f.healthWorkerAccount)));
  const map = await displayMap(accounts.map((a) => a._id));
  return sendSuccess(res, {
    message: "Health workers loaded successfully.",
    data: accounts.map((a) => { const p = map.get(String(a._id)); return { id: String(a._id), fullName: p.fullName, role: p.label, phone: p.phone, address: p.address, facilityName: p.facilityName, following: followSet.has(String(a._id)), profilePicture: p.profilePicture }; }),
    meta: paginationMeta({ page, limit, total }),
  });
}

export async function toggleHealthWorkerFollow(req, res) {
  const worker = await Account.findOne({ _id: req.validated.params.workerId, role: "health_worker", status: "active" }).select("_id").lean();
  if (!worker) return notFound(res, req, "Health worker not found", "workerId");
  const removed = await HealthWorkerFollow.deleteOne({ followerAccount: req.account._id, healthWorkerAccount: worker._id });
  if (!removed.deletedCount) await HealthWorkerFollow.updateOne({ followerAccount: req.account._id, healthWorkerAccount: worker._id }, { $setOnInsert: { followerAccount: req.account._id, healthWorkerAccount: worker._id } }, { upsert: true });
  return sendSuccess(res, { message: "Health worker follow state updated successfully.", data: { workerId: String(worker._id), following: !removed.deletedCount } });
}
