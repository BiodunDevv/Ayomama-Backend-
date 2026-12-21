import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connectTestDb, dropTestDb, createUser, newSession } from "./helpers.js";

let server, base, mum, admin, boss, M;
const api = async (who, method, path, body) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(who ? { authorization: `Bearer ${who.token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
const future = (h) => new Date(Date.now() + h * 3600_000).toISOString();
const COVER = "https://cdn.example.com/img/cover.jpg";
let id;

before(async () => {
  await connectTestDb();
  const { default: app } = await import("../src/app.js");
  const m = async (p) => (await import(`../src/models/${p}.js`)).default;
  M = { Blog: await m("BlogPost"), Version: await m("BlogVersion"), Audit: await m("AuditEvent"), Account: await m("Account"), Report: await m("CommunityReport") };
  await Promise.all([M.Blog.init(), M.Version.init()]);
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  mum = await createUser("mother", "mum@b.dev");
  admin = await createUser("admin", "admin@b.dev");
  boss = await createUser("super_admin", "boss@b.dev");
});
after(async () => { server?.close(); await dropTestDb(); });

test("only admins write; input is validated (cover image, markup, slug)", async () => {
  assert.equal((await api(null, "POST", "/blogs/admin", { title: "x" })).status, 401);
  assert.equal((await api(mum, "POST", "/blogs/admin", { title: "x" })).status, 403);
  assert.equal((await api(mum, "GET", "/blogs/admin")).status, 403);
  const bad = async (body) => (await api(admin, "POST", "/blogs/admin", { title: "T", ...body })).status;
  assert.equal(await bad({ coverImage: "http://cdn.example.com/a.jpg" }), 422); // not https
  assert.equal(await bad({ coverImage: "https://localhost/a.jpg" }), 422);
  assert.equal(await bad({ coverImage: "https://192.168.1.4/a.jpg" }), 422);
  assert.equal(await bad({ coverImage: "https://cdn.example.com/a.pdf" }), 422);
  assert.equal(await bad({ content: "hi <script>alert(1)</script>" }), 422);
  assert.equal(await bad({ content: '<img src=x onerror=alert(1)>' }), 422);
  assert.equal(await bad({ slug: "Bad Slug!" }), 422);
  assert.equal(await bad({ slug: "admin" }), 422);
  assert.equal(await bad({ language: "fr" }), 422);
  assert.equal(await bad({ status: "archived" }), 422);
});

test("create: drafts are private, slugs are unique, versions start at 1", async () => {
  const a = await api(admin, "POST", "/blogs/admin", { title: "Eating Well in Pregnancy", excerpt: "What to eat", content: "Eat a balanced diet.", coverImage: COVER, category: "Nutrition" });
  assert.equal(a.status, 201);
  id = a.body.data.id;
  assert.equal(a.body.data.slug, "eating-well-in-pregnancy");
  assert.equal(a.body.data.status, "draft");
  const b = await api(admin, "POST", "/blogs/admin", { title: "Eating Well in Pregnancy" });
  assert.equal(b.body.data.slug, "eating-well-in-pregnancy-2"); // auto-suffixed
  assert.equal((await api(admin, "POST", "/blogs/admin", { title: "Other", slug: "eating-well-in-pregnancy" })).status, 409);
  assert.equal((await api(null, "GET", "/blogs")).body.data.length, 0); // drafts not public
  assert.equal((await api(null, "GET", "/blogs/eating-well-in-pregnancy")).status, 404);
  assert.equal((await M.Version.countDocuments({ blog: id })), 1);
  assert.ok(await M.Audit.exists({ action: "blog.created", actor: admin.account._id }));
});

test("publish rules, public reading, filters, no content in lists, reads counted", async () => {
  const empty = (await api(admin, "POST", "/blogs/admin", { title: "Bare draft" })).body.data.id;
  const refused = await api(admin, "PATCH", `/blogs/admin/${empty}`, { status: "published" });
  assert.equal(refused.status, 422);
  assert.deepEqual(refused.body.errors.map((e) => e.field).sort(), ["content", "excerpt"]);

  const pub = await api(admin, "PATCH", `/blogs/admin/${id}`, { status: "published" });
  assert.equal(pub.status, 200);
  assert.ok(pub.body.data.publishedAt);
  const list = await api(null, "GET", "/blogs");
  assert.equal(list.body.data.length, 1);
  assert.equal(list.body.data[0].content, undefined); // lists stay light
  assert.equal(list.body.meta.total, 1);
  assert.equal((await api(null, "GET", "/blogs?category=Nutrition")).body.data.length, 1);
  assert.equal((await api(null, "GET", "/blogs?category=Other")).body.data.length, 0);
  assert.equal((await api(null, "GET", "/blogs?query=eating")).body.data.length, 1);
  assert.equal((await api(null, "GET", "/blogs?query=(")).status, 200);
  const one = await api(null, "GET", "/blogs/eating-well-in-pregnancy");
  assert.equal(one.body.data.content, "Eat a balanced diet.");
  assert.equal(one.body.data.reads, 1);
  assert.equal((await api(null, "GET", "/blogs/eating-well-in-pregnancy")).body.data.reads, 2);
  assert.equal((await api(null, "GET", "/blogs/admin")).status, 401); // "admin" is never treated as a slug
});

test("versions: every content change is kept, restore moves forward, live slug is locked", async () => {
  assert.equal((await api(admin, "PATCH", `/blogs/admin/${id}`, { content: "Eat a balanced diet and drink water." })).body.data.version, 2);
  assert.equal((await api(admin, "PATCH", `/blogs/admin/${id}`, { title: "Eating Well in Pregnancy" })).body.data.version, 2); // no real change, no new version
  assert.equal((await api(admin, "PATCH", `/blogs/admin/${id}`, { content: "Short." })).body.data.version, 3);
  const versions = (await api(admin, "GET", `/blogs/admin/${id}/versions`)).body.data;
  assert.deepEqual(versions.map((v) => v.version), [3, 2, 1]);
  assert.equal((await api(admin, "GET", `/blogs/admin/${id}/versions/2`)).body.data.content, "Eat a balanced diet and drink water.");
  assert.equal((await api(admin, "GET", `/blogs/admin/${id}/versions/9`)).status, 404);
  const restored = await api(admin, "POST", `/blogs/admin/${id}/versions/2/restore`);
  assert.equal(restored.body.data.content, "Eat a balanced diet and drink water.");
  assert.equal(restored.body.data.version, 4);
  assert.equal((await api(admin, "GET", `/blogs/admin/${id}/versions`)).body.data[0].note, "Restored from v2");
  assert.equal((await api(null, "GET", "/blogs/eating-well-in-pregnancy")).body.data.content, "Eat a balanced diet and drink water.");
  const locked = await api(admin, "PATCH", `/blogs/admin/${id}`, { slug: "new-address" });
  assert.equal(locked.status, 409);
  assert.equal(locked.body.errors[0].code, "slug_locked");
});

test("scheduling, archive, guarded delete and restore", async () => {
  const s = (await api(admin, "POST", "/blogs/admin", { title: "Coming Soon", excerpt: "e", content: "c" })).body.data.id;
  assert.equal((await api(admin, "PATCH", `/blogs/admin/${s}`, { status: "scheduled" })).status, 422); // no date
  assert.equal((await api(admin, "PATCH", `/blogs/admin/${s}`, { status: "scheduled", scheduledFor: future(-1) })).status, 422);
  const sched = await api(admin, "PATCH", `/blogs/admin/${s}`, { status: "scheduled", scheduledFor: future(2) });
  assert.equal(sched.body.data.status, "scheduled");
  assert.equal((await api(null, "GET", "/blogs/coming-soon")).status, 404);
  const { publishDueBlogs } = await import("../src/v1/services/blog.js");
  assert.equal(await publishDueBlogs(), 0); // not due
  assert.equal(await publishDueBlogs(new Date(Date.now() + 3 * 3600_000)), 1);
  assert.equal(await publishDueBlogs(new Date(Date.now() + 3 * 3600_000)), 0); // once
  assert.equal((await api(null, "GET", "/blogs/coming-soon")).status, 200);
  assert.ok(await M.Audit.exists({ action: "blog.published", "meta.via": "schedule" }));

  assert.equal((await api(admin, "DELETE", `/blogs/admin/${s}`)).status, 409); // published: archive first
  assert.equal((await api(admin, "PATCH", `/blogs/admin/${s}`, { status: "draft" })).status, 409); // published can't jump to draft
  assert.equal((await api(admin, "PATCH", `/blogs/admin/${s}`, { status: "archived" })).body.data.status, "archived");
  assert.equal((await api(null, "GET", "/blogs/coming-soon")).status, 404);
  assert.equal((await api(admin, "DELETE", `/blogs/admin/${s}`)).status, 200);
  assert.equal((await api(admin, "GET", "/blogs/admin")).body.data.some((b) => b.id === s), false);
  assert.equal((await api(admin, "GET", "/blogs/admin?deleted=true")).body.data[0].id, s);
  assert.equal((await api(admin, "PATCH", `/blogs/admin/${s}`, { title: "x" })).status, 404); // deleted posts can't be edited
  assert.equal((await api(admin, "POST", `/blogs/admin/${s}/restore`)).status, 200);
  assert.equal((await api(admin, "POST", `/blogs/admin/${s}/restore`)).status, 404);
  assert.equal((await api(admin, "GET", `/blogs/admin/${s}`)).body.data.status, "archived");
  assert.equal((await api(admin, "GET", "/blogs/admin?status=archived")).body.data.length, 1);
});

test("audit log visibility by role; account status changes are audited and safe", async () => {
  const { audit } = await import("../src/v1/services/careTeam.js");
  await audit({ actor: mum.account._id, action: "mother_data.read", subjectType: "CareGrant", subjectId: mum.account._id });
  const adminView = (await api(admin, "GET", "/admin/audit-events?limit=100")).body.data;
  assert.ok(adminView.length > 3);
  assert.ok(adminView.every((e) => /^(blog|moderation|account)\./.test(e.action))); // clinical access logs are not for content admins
  assert.equal((await api(admin, "GET", "/admin/audit-events?action=mother_data.read")).body.data.length, 0);
  const bossView = (await api(boss, "GET", "/admin/audit-events?limit=100")).body.data;
  assert.ok(bossView.some((e) => e.action === "mother_data.read"));
  assert.equal((await api(boss, "GET", `/admin/audit-events?actor=${admin.account._id}&action=blog.created`)).body.data.length >= 1, true);
  assert.equal((await api(mum, "GET", "/admin/audit-events")).status, 403);

  assert.equal((await api(admin, "PATCH", `/admin/accounts/${mum.account._id}/status`, { status: "suspended" })).status, 403); // super_admin only
  assert.equal((await api(boss, "PATCH", `/admin/accounts/${boss.account._id}/status`, { status: "suspended" })).status, 409); // not yourself
  await M.Account.updateOne({ _id: mum.account._id }, { $push: { refreshTokens: { tokenHash: "h", expiresAt: new Date(Date.now() + 1e6) } } });
  assert.equal((await api(boss, "PATCH", `/admin/accounts/${mum.account._id}/status`, { status: "suspended", reason: "abuse" })).status, 200);
  assert.equal((await M.Account.findById(mum.account._id).lean()).refreshTokens.length, 0); // signed out everywhere
  assert.equal((await api(mum, "GET", "/community/posts")).status, 403); // suspended: access token no longer works
  const ev = await M.Audit.findOne({ action: "account.status_changed" }).lean();
  assert.deepEqual([ev.meta.from, ev.meta.to, ev.meta.reason], ["active", "suspended", "abuse"]);
  await api(boss, "PATCH", `/admin/accounts/${mum.account._id}/status`, { status: "active" });
  assert.equal((await api(mum, "GET", "/community/posts")).status, 401); // reactivated, but old sessions stay dead
  mum = await newSession(mum);
});

test("admin overview and account directory", async () => {
  const o = (await api(admin, "GET", "/admin/overview")).body.data;
  assert.equal(o.accountsByRole.mother, 1);
  assert.equal(o.accountsByRole.admin, 1);
  assert.equal(o.signupsLast7Days, 3);
  assert.equal(o.openReports, 0);
  assert.ok(o.blogsByStatus.published >= 1);
  assert.equal((await api(mum, "GET", "/admin/overview")).status, 403);
  assert.equal((await api(admin, "GET", "/admin/accounts?role=mother")).body.data.length, 1);
  assert.equal((await api(admin, "GET", "/admin/accounts?query=BOSS")).body.data[0].role, "super_admin");
  assert.equal((await api(admin, "GET", "/admin/accounts?query=(")).status, 200);
  const one = (await api(admin, "GET", `/admin/accounts/${mum.account._id}`)).body.data;
  assert.equal(one.activity.posts, 0);
  assert.doesNotMatch(JSON.stringify(one), /passwordHash|refreshTokens|motherType/);
  assert.equal((await api(admin, "GET", `/admin/accounts/${admin.account._id}`)).status, 200);
  assert.equal((await api(admin, "POST", `/admin/accounts/${admin.account._id}/community-mute`, { days: 3 })).status, 404); // staff can't be muted
  assert.equal((await api(admin, "POST", `/admin/accounts/${mum.account._id}/community-mute`, { days: 0 })).status, 422);
  assert.equal((await api(admin, "POST", `/admin/accounts/${mum.account._id}/community-mute`, { days: 3, reason: "spam" })).status, 200);
});
