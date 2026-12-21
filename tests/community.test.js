import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connectTestDb, dropTestDb, createUser } from "./helpers.js";

let server, base, mum, mum2, mum3, nurse, admin, M;
const api = async (who, method, path, body) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${who.token}` }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
let posts = {};

before(async () => {
  await connectTestDb();
  const { default: app } = await import("../src/app.js");
  const m = async (p) => (await import(`../src/models/${p}.js`)).default;
  M = { Post: await m("CommunityPost"), Comment: await m("CommunityComment"), Like: await m("CommunityLike"), Report: await m("CommunityReport"), Thread: await m("CommunityThread"), Msg: await m("CommunityMessage"), Account: await m("Account"), Outbox: await m("OutboxEvent"), Audit: await m("AuditEvent") };
  await Promise.all([M.Like.init(), M.Report.init(), M.Thread.init(), M.Msg.init()]);
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const MP = await m("MotherProfile"), HW = await m("HealthWorkerProfile");
  mum = await createUser("mother", "ada@c.dev", { motherType: "pregnant" });
  mum2 = await createUser("mother", "bola@c.dev", { motherType: "pregnant" });
  mum3 = await createUser("mother", "chi@c.dev", { motherType: "pregnant" });
  nurse = await createUser("health_worker", "nurse@c.dev", { onboardingCompleted: true, status: "active" });
  admin = await createUser("admin", "admin@c.dev");
  await MP.create({ account: mum.account._id, fullName: "Ada Obi", phoneNumber: "+2348011111111" });
  await MP.create({ account: mum2.account._id, fullName: "Bola Adeyemi" });
  await MP.create({ account: mum3.account._id, fullName: "Chi Eze" });
  await HW.create({ account: nurse.account._id, fullName: "Nurse Ngozi", occupation: "Midwife", facilityName: "Yaba Clinic", phoneNumber: "+2348099999999", state: "Lagos" });
});
after(async () => { server?.close(); await dropTestDb(); });

test("posts: create, privacy of names, no contact details, edit/delete own only, pagination", async () => {
  assert.equal((await api(admin, "POST", "/community/posts", { content: "hello" })).status, 403);
  assert.equal((await api(mum, "POST", "/community/posts", { content: "Call me on 08031234567" })).status, 422);
  assert.equal((await api(mum, "POST", "/community/posts", { content: "mail me ada@example.com" })).status, 422);
  assert.equal((await api(mum, "POST", "/community/posts", { content: "week 20 and 3 kicks today, 12 weeks to go" })).status, 201); // short numbers are fine
  posts.a = (await api(mum, "POST", "/community/posts", { content: "First post" })).body.data;
  posts.b = (await api(mum2, "POST", "/community/posts", { content: "Second post" })).body.data;
  assert.equal(posts.a.author.fullName, "Ada O."); // members show first name + initial
  const feed = await api(mum2, "GET", "/community/posts");
  assert.equal(feed.body.meta.total, 3);
  assert.doesNotMatch(JSON.stringify(feed.body), /ada@c\.dev|Obi|2348011111111/);
  assert.equal((await api(mum, "GET", "/community/posts?limit=2&page=2")).body.data.length, 1);
  assert.equal((await api(mum, "GET", "/community/posts")).body.data.find((p) => p.id === posts.a.id).mine, true);

  assert.equal((await api(mum2, "PATCH", `/community/posts/${posts.a.id}`, { content: "hijack" })).status, 404);
  assert.equal((await api(mum2, "DELETE", `/community/posts/${posts.a.id}`)).status, 404);
  const edited = await api(mum, "PATCH", `/community/posts/${posts.a.id}`, { content: "First post (edited)" });
  assert.equal(edited.body.data.edited, true);
  const tmp = (await api(mum, "POST", "/community/posts", { content: "to delete" })).body.data;
  assert.equal((await api(mum, "DELETE", `/community/posts/${tmp.id}`)).status, 200);
  assert.equal((await api(mum2, "GET", `/community/posts/${tmp.id}`)).status, 404);
  assert.equal((await api(mum2, "GET", "/community/posts")).body.meta.total, 3);
  assert.equal((await api(mum, "GET", "/community/posts/not-an-id")).status, 422);
});

test("likes survive double taps and concurrent toggles", async () => {
  const one = await api(mum2, "POST", `/community/posts/${posts.a.id}/likes`);
  assert.deepEqual([one.body.data.likes, one.body.data.liked], [1, true]);
  assert.equal((await api(mum2, "POST", `/community/posts/${posts.a.id}/likes`)).body.data.likes, 0);
  await Promise.all(Array.from({ length: 9 }, () => api(mum3, "POST", `/community/posts/${posts.a.id}/likes`)));
  const post = await M.Post.findById(posts.a.id).lean();
  assert.equal(post.likeCount, await M.Like.countDocuments({ post: posts.a.id })); // counter always matches reality
});

test("comments: replies one level deep, counts, edit/delete, generic notice to the owner", async () => {
  const c1 = await api(mum2, "POST", `/community/posts/${posts.a.id}/comments`, { content: "Congrats!" });
  assert.equal(c1.status, 200);
  const cid = c1.body.meta.commentId;
  const r1 = await api(mum3, "POST", `/community/posts/${posts.a.id}/comments`, { content: "Same here", parentCommentId: cid });
  const rid = r1.body.meta.commentId;
  assert.equal((await api(mum3, "POST", `/community/posts/${posts.a.id}/comments`, { content: "deep", parentCommentId: rid })).status, 404); // no reply-to-reply
  assert.equal((await api(mum2, "POST", `/community/posts/${posts.b.id}/comments`, { content: "x", parentCommentId: cid })).status, 404); // parent from another post
  assert.equal((await api(mum2, "POST", `/community/posts/${posts.a.id}/comments`, { content: "call 0803 123 4567" })).status, 422);
  const feed = (await api(mum, "GET", "/community/posts")).body.data.find((p) => p.id === posts.a.id);
  assert.equal(feed.commentsCount, 2);
  assert.equal(feed.comments[0].replies[0].content, "Same here");
  assert.equal((await api(mum, "GET", `/community/posts/${posts.a.id}/comments?limit=1`)).body.meta.total, 1);

  const ev = await M.Outbox.find({ type: "notification.requested", "payload.data.type": "community_reply" }).lean();
  assert.equal(ev.length, 2); // owner of the post, and owner of the comment
  assert.doesNotMatch(JSON.stringify(ev), /Congrats|Same here/);
  await api(mum, "POST", `/community/posts/${posts.a.id}/comments`, { content: "thanks all" }); // own post: no self-notice
  assert.equal(await M.Outbox.countDocuments({ "payload.data.type": "community_reply" }), 2);

  assert.equal((await api(mum3, "PATCH", `/community/comments/${cid}`, { content: "hax" })).status, 404);
  assert.equal((await api(mum2, "PATCH", `/community/comments/${cid}`, { content: "Congratulations!" })).body.data.edited, true);
  assert.equal((await api(mum3, "DELETE", `/community/comments/${rid}`)).status, 200);
  assert.equal((await M.Post.findById(posts.a.id).lean()).commentCount, 2);
});

test("blocking hides content and conversations both ways", async () => {
  assert.equal((await api(mum, "POST", "/community/blocks", { accountId: String(mum.account._id) })).status, 422);
  assert.equal((await api(mum, "POST", "/community/blocks", { accountId: String(admin.account._id) })).status, 404);
  const p3 = (await api(mum3, "POST", "/community/posts", { content: "Chi's post" })).body.data;
  assert.equal((await api(mum, "POST", "/community/blocks", { accountId: String(mum3.account._id) })).status, 201);
  assert.ok(!(await api(mum, "GET", "/community/posts")).body.data.some((p) => p.id === p3.id));
  assert.ok(!(await api(mum3, "GET", "/community/posts")).body.data.some((p) => p.id === posts.a.id)); // and the other way round
  assert.equal((await api(mum, "GET", `/community/posts/${p3.id}`)).status, 404);
  assert.equal((await api(mum, "GET", "/community/blocks")).body.data[0].fullName, "Chi E.");
  assert.equal((await api(mum, "DELETE", `/community/blocks/${mum3.account._id}`)).status, 200);
  assert.ok((await api(mum, "GET", "/community/posts")).body.data.some((p) => p.id === p3.id));
  assert.equal((await api(mum, "DELETE", `/community/blocks/${mum3.account._id}`)).status, 404);
});

test("reports: dedupe, auto-hide at 3, queue, dismiss restores, remove + mute + notice", async () => {
  const victim = (await api(mum3, "POST", "/community/posts", { content: "Buy my miracle cure now" })).body.data;
  assert.equal((await api(mum3, "POST", `/community/posts/${victim.id}/report`, { reason: "spam" })).status, 409); // own content
  assert.equal((await api(mum, "POST", `/community/posts/${victim.id}/report`, { reason: "bogus" })).status, 422);
  assert.equal((await api(mum, "POST", `/community/posts/${victim.id}/report`, { reason: "spam" })).status, 201);
  assert.equal((await api(mum, "POST", `/community/posts/${victim.id}/report`, { reason: "spam" })).body.data.reported, true); // second time: acknowledged, not doubled
  assert.equal((await M.Post.findById(victim.id).lean()).reportCount, 1);
  assert.equal((await M.Post.findById(victim.id).lean()).status, "visible");
  await api(mum2, "POST", `/community/posts/${victim.id}/report`, { reason: "misinformation" });
  await api(nurse, "POST", `/community/posts/${victim.id}/report`, { reason: "spam", note: "scam" });
  assert.equal((await M.Post.findById(victim.id).lean()).status, "under_review");
  assert.ok(!(await api(mum, "GET", "/community/posts")).body.data.some((p) => p.id === victim.id)); // hidden while under review

  assert.equal((await api(mum, "GET", "/admin/moderation/reports")).status, 403);
  const q = (await api(admin, "GET", "/admin/moderation/reports")).body;
  assert.equal(q.meta.total, 1);
  assert.equal(q.data[0].reports, 3);
  assert.deepEqual(q.data[0].reasons.sort(), ["misinformation", "spam"]);
  assert.equal(q.data[0].contentStatus, "under_review");
  assert.match(q.data[0].content, /miracle/);
  assert.equal(q.data[0].author.fullName, "Chi E.");

  const reportId = q.data[0].reportId;
  assert.equal((await api(admin, "POST", `/admin/moderation/reports/${reportId}/resolve`, { action: "dismiss", muteDays: 3 })).status, 422);
  assert.equal((await api(admin, "POST", `/admin/moderation/reports/${reportId}/resolve`, { action: "dismiss", note: "fine" })).status, 200);
  assert.equal((await M.Post.findById(victim.id).lean()).status, "visible"); // comes back
  assert.equal((await api(admin, "GET", "/admin/moderation/reports")).body.meta.total, 0);
  assert.equal((await api(admin, "POST", `/admin/moderation/reports/${reportId}/resolve`, { action: "dismiss" })).status, 409);
  assert.equal(await M.Report.countDocuments({ status: "dismissed" }), 3);

  // a new round, this time removed with a posting pause
  const bad = (await api(mum3, "POST", "/community/posts", { content: "Abusive content" })).body.data;
  await api(mum, "POST", `/community/posts/${bad.id}/report`, { reason: "harassment" });
  const rid = (await api(admin, "GET", "/admin/moderation/reports")).body.data[0].reportId;
  assert.equal((await api(admin, "POST", `/admin/moderation/reports/${rid}/resolve`, { action: "remove", muteDays: 7, note: "abuse" })).status, 200);
  assert.ok(!(await api(mum2, "GET", "/community/posts")).body.data.some((p) => p.id === bad.id));
  const muted = await api(mum3, "POST", "/community/posts", { content: "back again" });
  assert.equal(muted.status, 403);
  assert.equal(muted.body.errors[0].code, "muted");
  assert.equal((await api(mum3, "GET", "/community/posts")).status, 200); // may still read
  assert.ok(await M.Outbox.exists({ "payload.data.type": "community_content_removed", "payload.recipientAccountIds": String(mum3.account._id) }));
  assert.ok(await M.Audit.exists({ action: "moderation.content_removed" }));
  assert.ok(await M.Audit.exists({ action: "account.community_muted" }));

  assert.equal((await api(admin, "PATCH", `/admin/moderation/content/post/${bad.id}`, { status: "visible" })).status, 200); // undo
  assert.ok((await api(mum2, "GET", "/community/posts")).body.data.some((p) => p.id === bad.id));
  assert.equal((await api(admin, "DELETE", `/admin/accounts/${mum3.account._id}/community-mute`)).status, 200);
  assert.equal((await api(mum3, "POST", "/community/posts", { content: "hello again" })).status, 201);
});

test("hiding a reported comment keeps the post's comment count right", async () => {
  const p = (await api(mum, "POST", "/community/posts", { content: "Count test" })).body.data;
  const c = (await api(mum2, "POST", `/community/posts/${p.id}/comments`, { content: "rude comment" })).body.meta.commentId;
  assert.equal((await M.Post.findById(p.id).lean()).commentCount, 1);
  for (const who of [mum, mum3, nurse]) assert.equal((await api(who, "POST", `/community/comments/${c}/report`, { reason: "harassment" })).status, 201);
  assert.equal((await M.Post.findById(p.id).lean()).commentCount, 0); // auto-hidden
  const rid = (await api(admin, "GET", "/admin/moderation/reports?targetType=comment")).body.data[0].reportId;
  await api(admin, "POST", `/admin/moderation/reports/${rid}/resolve`, { action: "dismiss" });
  assert.equal((await M.Post.findById(p.id).lean()).commentCount, 1); // restored, counted once
});

test("private threads: only members<->health workers, no strangers, no contact leaks, paging, unread", async () => {
  const w = String(nurse.account._id);
  assert.equal((await api(mum, "POST", "/community/threads", { targetAccountId: String(mum2.account._id), content: "hi" })).status, 403); // mother to mother
  assert.equal((await api(nurse, "POST", "/community/threads", { targetAccountId: String(mum.account._id), content: "hi" })).status, 403); // worker can't cold-message
  assert.equal((await api(mum, "POST", "/community/threads", { content: "hi" })).status, 422);
  assert.equal((await api(mum, "POST", "/community/threads", { targetAccountId: String(admin.account._id), content: "hi" })).status, 404);
  const t = await api(mum, "POST", "/community/threads", { targetAccountId: w, content: "Good morning nurse" });
  assert.equal(t.status, 201);
  const again = await api(mum, "POST", "/community/threads", { targetAccountId: w, content: "Second note" });
  assert.equal(again.body.data.id, t.body.data.id);
  assert.equal(await M.Thread.countDocuments({}), 1); // one thread per pair
  assert.equal(t.body.data.participant.phoneNumber, "+2348099999999"); // a worker's professional contact is shown to the mother
  const tid = t.body.data.id;

  const fromWorker = (await api(nurse, "GET", "/community/threads")).body.data[0];
  assert.equal(fromWorker.unreadCount, 2);
  assert.equal(fromWorker.participant.fullName, "Ada O.");
  assert.doesNotMatch(JSON.stringify(fromWorker), /2348011111111|ada@c\.dev/); // mother's phone/email never reach the worker
  assert.equal((await api(mum2, "GET", `/community/threads/${tid}/messages`)).status, 404); // not a participant
  assert.equal((await api(mum2, "POST", `/community/threads/${tid}/messages`, { content: "hi" })).status, 404);

  for (let i = 0; i < 5; i += 1) await api(nurse, "POST", `/community/threads/${tid}/messages`, { content: `reply ${i}` });
  const p1 = (await api(mum, "GET", `/community/threads/${tid}/messages?limit=3`)).body;
  assert.deepEqual(p1.data.map((m) => m.content), ["reply 2", "reply 3", "reply 4"]);
  assert.equal(p1.meta.hasMore, true);
  const p2 = (await api(mum, "GET", `/community/threads/${tid}/messages?limit=3&before=${p1.meta.nextBefore}`)).body;
  assert.equal(p2.data.length, 3);
  assert.equal(p2.data[2].mine, false);
  assert.equal((await api(nurse, "POST", `/community/threads/${tid}/read`)).status, 200);
  assert.equal((await api(nurse, "GET", "/community/threads")).body.data[0].unreadCount, 0);
  assert.equal((await api(mum, "GET", "/community/threads")).body.data[0].unreadCount, 5);
  assert.ok((await M.Outbox.countDocuments({ "payload.data.type": "community_message" })) <= 2); // notices are throttled per minute
  assert.doesNotMatch(JSON.stringify(await M.Outbox.find({ "payload.data.type": "community_message" }).lean()), /reply|Good morning/);

  const mid = p1.data[0].id;
  assert.equal((await api(mum, "PATCH", `/community/messages/${mid}`, { content: "x" })).status, 404); // not hers
  const mine = (await api(mum, "GET", `/community/threads/${tid}/messages?limit=100`)).body.data.find((m) => m.mine);
  assert.equal((await api(mum, "PATCH", `/community/messages/${mine.id}`, { content: "edited note" })).body.data.edited, true);
  assert.equal((await api(mum, "DELETE", `/community/messages/${mine.id}`)).status, 200);
  const after = (await api(nurse, "GET", `/community/threads/${tid}/messages?limit=100`)).body.data.find((m) => m.id === mine.id);
  assert.deepEqual([after.deleted, after.content], [true, ""]);

  assert.equal((await api(mum, "POST", `/community/messages/${p1.data[0].id}/report`, { reason: "inappropriate" })).status, 201);
  assert.equal((await api(mum2, "POST", `/community/messages/${p1.data[0].id}/report`, { reason: "spam" })).status, 404); // can only report what you can see
  const row = (await api(admin, "GET", "/admin/moderation/reports?targetType=message")).body.data[0];
  assert.equal(row.targetType, "message");
  await api(admin, "POST", `/admin/moderation/reports/${row.reportId}/resolve`, { action: "remove" });
  assert.equal((await api(mum, "GET", `/community/threads/${tid}/messages?limit=100`)).body.data.find((m) => m.id === row.targetId).deleted, true);

  await api(mum, "POST", "/community/blocks", { accountId: w });
  assert.equal((await api(mum, "POST", `/community/threads/${tid}/messages`, { content: "still there?" })).status, 403);
  assert.equal((await api(nurse, "POST", `/community/threads/${tid}/messages`, { content: "hello?" })).status, 403);
  assert.equal((await api(mum, "GET", "/community/threads")).body.data.length, 0);
});

test("worker directory: searchable, never exposes email", async () => {
  const all = await api(mum, "GET", "/community/health-workers");
  assert.equal(all.body.data.length, 1);
  assert.doesNotMatch(JSON.stringify(all.body), /nurse@c\.dev/);
  assert.equal(all.body.data[0].facilityName, "Yaba Clinic");
  assert.equal((await api(mum, "GET", "/community/health-workers?query=yaba")).body.data.length, 1);
  assert.equal((await api(mum, "GET", "/community/health-workers?query=(")).status, 200);
  assert.equal((await api(mum, "GET", "/community/health-workers?query=nowhere")).body.data.length, 0);
  const wid = String(nurse.account._id);
  assert.equal((await api(mum, "POST", `/community/health-workers/${wid}/follow`)).body.data.following, true);
  assert.equal((await api(mum, "GET", "/community/health-workers")).body.data[0].following, true);
  assert.equal((await api(mum, "POST", `/community/health-workers/${wid}/follow`)).body.data.following, false);
  assert.equal((await api(mum, "POST", `/community/health-workers/${mum2.account._id}/follow`)).status, 404);
});

test("legacy embedded community data migrates once and nothing is lost", async () => {
  const { migrateLegacyCommunity } = await import("../src/v1/services/communityMigration.js");
  const mongoose = (await import("mongoose")).default;
  const oid = () => new mongoose.Types.ObjectId();
  const [c1, r1, t1] = [oid(), oid(), oid()];
  const legacyPost = await mongoose.connection.collection("communityposts").insertOne({
    authorAccount: mum.account._id, content: "Legacy post", likes: [mum2.account._id, mum3.account._id, mum2.account._id],
    comments: [{ _id: c1, authorAccount: mum2.account._id, content: "old comment", createdAt: new Date("2025-01-01"), replies: [{ _id: r1, authorAccount: mum.account._id, content: "old reply", createdAt: new Date("2025-01-02") }] }],
    createdAt: new Date("2025-01-01"), updatedAt: new Date("2025-01-01"),
  });
  const legacyThread = await mongoose.connection.collection("communitythreads").insertOne({
    title: "old", participantAccounts: [mum2.account._id, nurse.account._id], targetHealthWorkerAccount: nurse.account._id, latestMessageAt: new Date(),
    messages: [{ _id: t1, senderAccount: mum2.account._id, content: "legacy hello", createdAt: new Date("2025-01-03") }], createdAt: new Date(), updatedAt: new Date(),
  });
  const first = await migrateLegacyCommunity();
  assert.equal(first.posts, 1);
  assert.equal(first.comments, 2);
  assert.equal(first.likes, 2); // duplicate like collapsed
  assert.equal(first.messages, 1);
  const second = await migrateLegacyCommunity();
  assert.deepEqual(second, { posts: 0, comments: 0, likes: 0, threads: 0, messages: 0 }); // idempotent
  const post = await M.Post.findById(legacyPost.insertedId).lean();
  assert.deepEqual([post.likeCount, post.commentCount, post.status], [2, 2, "visible"]);
  const feed = (await api(mum2, "GET", "/community/posts")).body.data.find((p) => p.id === String(legacyPost.insertedId));
  assert.equal(feed.liked, true);
  assert.equal(feed.comments[0].replies[0].content, "old reply");
  const thread = await M.Thread.findById(legacyThread.insertedId).lean();
  assert.ok(thread.pairKey);
  assert.equal((await api(mum2, "GET", `/community/threads/${legacyThread.insertedId}/messages`)).body.data[0].content, "legacy hello");
});
