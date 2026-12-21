import { test } from "@playwright/test";
import { Client, PASSWORD, expect, idOf, iso, newApi, plantResetCode, registerMother, registerWorker, rows, seedAdmin, uniqueEmail } from "./lib.js";

let api, admin, boss;
test.beforeAll(async () => { api = await newApi(); admin = await seedAdmin(api, "admin"); boss = await seedAdmin(api, "super_admin"); });
test.afterAll(async () => { await api.dispose(); });

test("blogs: write, version, schedule, publish, then read as a mother", async () => {
  const b = await admin.call("POST /blogs/admin", { expect: 201, label: "Create a draft", body: { title: "Eating well in pregnancy", excerpt: "Simple food choices for every trimester.", content: "Eat a balanced diet with leafy greens, beans, fish and fruit.", coverImage: "https://cdn.example.com/img/food.jpg", category: "Nutrition", language: "en" } });
  const id = idOf(b.data);
  await admin.call("POST /blogs/admin", { expect: 422, label: "Unsafe markup is refused", body: { title: "Bad", content: "<script>alert(1)</script>" } });
  await admin.call("GET /blogs/admin", { label: "Admin blog list", query: { status: "draft" } });
  await admin.call("GET /blogs/admin/{id}", { params: { id } });
  await admin.call("PATCH /blogs/admin/{id}", { params: { id }, label: "Edit a draft (creates a new version)", body: { content: "Eat a balanced diet with leafy greens, beans, fish, fruit and plenty of water." } });
  await admin.call("GET /blogs/admin/{id}/versions", { params: { id }, label: "Version history" });
  await admin.call("GET /blogs/admin/{id}/versions/{version}", { params: { id, version: 1 } });
  await admin.call("POST /blogs/admin/{id}/versions/{version}/restore", { params: { id, version: 1 }, label: "Restore an older version" });
  await admin.call("PATCH /blogs/admin/{id}", { params: { id }, label: "Publish", body: { status: "published" } });
  const mum = await registerMother(api);
  const list = await mum.call("GET /blogs", { label: "Articles for mothers", query: { category: "Nutrition", language: "en", page: 1, limit: 10 } });
  expect(rows(list.data).length).toBe(1);
  const slug = rows(list.data)[0].slug;
  const one = await mum.call("GET /blogs/{slug}", { params: { slug }, label: "Read one article" });
  expect(one.data.content).toContain("balanced diet");
  await new Client(api).call("GET /blogs", { label: "Articles are public" });
  await admin.call("PATCH /blogs/admin/{id}", { params: { id }, label: "Archive", body: { status: "archived" } });
  await admin.call("DELETE /blogs/admin/{id}", { params: { id }, label: "Delete (can be restored)" });
  await admin.call("POST /blogs/admin/{id}/restore", { params: { id } });
  const s = await admin.call("POST /blogs/admin", { expect: 201, body: { title: "Coming soon", excerpt: "x", content: "y" } });
  await admin.call("PATCH /blogs/admin/{id}", { params: { id: idOf(s.data) }, label: "Schedule for later", body: { status: "scheduled", scheduledFor: iso(2) } });
  await mum.call("GET /blogs/admin", { expect: 403, label: "Mothers cannot use the admin blog API" });
});

test("accounts, moderation, audit and overview", async () => {
  const mum = await registerMother(api);
  const other = await registerMother(api, { fullName: "Bola Adeyemi" });
  await other.call("PATCH /me/onboarding", { body: { onboardingCompleted: true } });
  await mum.call("PATCH /me/onboarding", { body: { onboardingCompleted: true } });
  await admin.call("GET /admin/me", { label: "Who am I (admin)" });
  await admin.call("GET /admin/overview", { label: "Overview numbers" });
  await admin.call("GET /admin/accounts", { label: "Account directory", query: { role: "mother", status: "active", query: "mother" } });
  await admin.call("GET /admin/accounts/{id}", { params: { id: mum.id }, label: "One account (no health data)" });
  await admin.call("POST /admin/accounts/{id}/community-mute", { params: { id: mum.id }, label: "Pause someone's posting", body: { days: 3, reason: "Repeated spam" } });
  await mum.call("POST /community/posts", { expect: 403, label: "A muted account cannot post", body: { content: "hi" } });
  await admin.call("DELETE /admin/accounts/{id}/community-mute", { params: { id: mum.id }, label: "Restore posting" });

  const post = await mum.call("POST /community/posts", { expect: 201, body: { content: "Buy my miracle cure now, guaranteed results" } });
  for (const who of [other, await registerWorker(api), await registerMother(api)]) await who.call("POST /community/posts/{postId}/report", { params: { postId: idOf(post.data) }, expect: 201, body: { reason: "spam" } });
  const queue = await admin.call("GET /admin/moderation/reports", { label: "Reported content queue", query: { status: "open", targetType: "post" } });
  const row = rows(queue.data)[0];
  expect(row.reports).toBe(3);
  await admin.call("POST /admin/moderation/reports/{id}/resolve", { params: { id: row.reportId }, label: "Remove reported content and pause the author", body: { action: "remove", muteDays: 7, note: "Advert for unverified remedy" } });
  await admin.call("PATCH /admin/moderation/content/{targetType}/{id}", { params: { targetType: "post", id: idOf(post.data) }, label: "Undo a removal", body: { status: "visible", note: "Reviewed again" } });
  await admin.call("GET /admin/audit-events", { label: "Audit log", query: { action: "moderation.content_removed" } });
  await boss.call("GET /admin/audit-events", { label: "Super admin sees every audit event", query: { limit: 5 } });
  await admin.call("PATCH /admin/accounts/{id}/status", { params: { id: other.id }, expect: 403, label: "Only a super admin can suspend", body: { status: "suspended" } });
  await boss.call("PATCH /admin/accounts/{id}/status", { params: { id: other.id }, label: "Suspend an account", body: { status: "suspended", reason: "Harassment" } });
  await other.call("GET /auth/me", { expect: 403, label: "Suspended: the account is refused everywhere" });
  await new Client(api).call("POST /auth/login", { expect: 403, label: "Suspended account cannot sign in", body: { email: other.email, password: PASSWORD } });
  await boss.call("PATCH /admin/accounts/{id}/status", { params: { id: other.id }, body: { status: "active" } });
});

test("admin accounts and password reset", async () => {
  const email = uniqueEmail("newadmin");
  const created = await boss.call("POST /admin/admins", { expect: 201, label: "Create an admin", body: { email, password: PASSWORD, fullName: "Content Editor", adminRole: "admin", permissions: ["blogs", "moderation"] } });
  await boss.call("GET /admin/admins", { label: "List admins" });
  await boss.call("PATCH /admin/admins/{id}", { params: { id: idOf(created.data) }, label: "Edit an admin", body: { fullName: "Senior Content Editor" } });
  await admin.call("POST /admin/admins", { expect: 403, label: "Only a super admin can create admins", body: { email: uniqueEmail("x"), password: PASSWORD, fullName: "x" } });
  const anon = new Client(api);
  await anon.call("POST /admin/auth/forgot-password", { label: "Admin asks for a reset code", body: { email } });
  await plantResetCode(email, "9012");
  await anon.call("POST /admin/auth/reset-password", { label: "Admin sets a new password", body: { email, otp: "9012", newPassword: "Admin-fresh-pass3" } });
  await anon.call("POST /admin/auth/login", { label: "Admin signs in", body: { email, password: "Admin-fresh-pass3" } });
  await anon.call("POST /admin/auth/login", { expect: 401, label: "Mothers cannot sign in here", body: { email: (await registerMother(api)).email, password: PASSWORD } });
});
