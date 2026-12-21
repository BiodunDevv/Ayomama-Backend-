import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connectTestDb, dropTestDb, createUser } from "./helpers.js";

let server, base, mum, mum2, dad, worker, M;
const api = async (who, method, path, body, headers = {}) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${who.token}`, ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
const hours = (h) => new Date(Date.now() + h * 3600_000).toISOString();

before(async () => {
  await connectTestDb();
  const { default: app } = await import("../src/app.js");
  M = {
    N: (await import("../src/models/Notification.js")).default, Pref: (await import("../src/models/NotificationPreference.js")).default,
    Token: (await import("../src/models/NotificationToken.js")).default, Delivery: (await import("../src/models/NotificationDelivery.js")).default,
    Outbox: (await import("../src/models/OutboxEvent.js")).default, Update: (await import("../src/models/PartnerUpdate.js")).default,
    Reminder: (await import("../src/models/MedicationReminder.js")).default, Check: (await import("../src/models/ChecklistItem.js")).default,
    Visit: (await import("../src/models/Appointment.js")).default,
  };
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  mum = await createUser("mother", "mum@n.dev", { motherType: "pregnant" });
  mum2 = await createUser("mother", "mum2@n.dev", { motherType: "pregnant" });
  dad = await createUser("partner", "dad@n.dev");
  worker = await createUser("health_worker", "w@n.dev");
  const MP = (await import("../src/models/MotherProfile.js")).default;
  await MP.create({ account: mum.account._id, fullName: "Mum" });
  await MP.create({ account: mum2.account._id, fullName: "Mum2" });
  await (await import("../src/models/PartnerProfile.js")).default.create({ account: dad.account._id, linkedMotherAccount: mum.account._id });
  await Promise.all([M.Update.init(), M.N.init()]);
});
after(async () => { server?.close(); await dropTestDb(); });

test("feed: real items, filters, paging, unread count, read/unread, read-all, delete, isolation", async () => {
  const mk = (account, n, category = "visit", extra = {}) => M.N.create({ account, eventId: `ev${n}`, category, title: `T${n}`, body: `B${n}`, data: { type: `${category}_x` }, ...extra });
  const [a, b, c] = [await mk(mum.account._id, 1), await mk(mum.account._id, 2, "medication"), await mk(mum.account._id, 3, "visit", { readAt: new Date() })];
  await mk(mum2.account._id, 4);
  const all = (await api(mum, "GET", "/me/notifications")).body;
  assert.equal(all.data.items.length, 3);
  assert.equal(all.data.unreadCount, 2);
  assert.equal(all.data.items[0].title, "T3"); // newest first
  assert.ok(["message", "icon", "type", "createdAt"].every((k) => k in all.data.items[0])); // the shape the current screen reads
  assert.deepEqual((await api(mum, "GET", "/me/notifications?filter=unread")).body.data.items.map((i) => i.title).sort(), ["T1", "T2"]);
  assert.deepEqual((await api(mum, "GET", "/me/notifications?category=medication")).body.data.items.map((i) => i.title), ["T2"]);
  assert.equal((await api(mum, "GET", "/me/notifications?limit=2&page=2")).body.data.items.length, 1);
  assert.equal((await api(mum, "GET", "/me/notifications?category=bogus")).status, 422);
  assert.equal((await api(mum, "GET", "/me/notifications/unread-count")).body.data.unreadCount, 2);

  assert.equal((await api(mum2, "PATCH", `/me/notifications/${a._id}/read`, {})).status, 404); // someone else's
  assert.equal((await api(mum, "PATCH", `/me/notifications/${a._id}/read`, {})).body.data.read, true);
  const firstReadAt = (await M.N.findById(a._id).lean()).readAt;
  await api(mum, "PATCH", `/me/notifications/${a._id}/read`, {});
  assert.equal(+(await M.N.findById(a._id).lean()).readAt, +firstReadAt); // idempotent: keeps the first time
  assert.equal((await api(mum, "PATCH", `/me/notifications/${a._id}/read`, { read: false })).body.data.read, false);
  assert.equal((await api(mum, "POST", "/me/notifications/read-all", { category: "medication" })).body.data.updated, 1);
  assert.equal((await api(mum, "GET", "/me/notifications/unread-count")).body.data.unreadCount, 1);
  assert.equal((await api(mum, "POST", "/me/notifications/read-all", {})).body.data.updated, 1);
  assert.equal((await api(mum2, "DELETE", `/me/notifications/${b._id}`)).status, 404);
  assert.equal((await api(mum, "DELETE", `/me/notifications/${b._id}`)).status, 200);
  assert.equal((await api(mum, "GET", "/me/notifications")).body.data.items.length, 2);
  assert.ok(await M.N.findById(c._id)); // soft delete keeps rows
  assert.equal((await api(worker, "GET", "/me/notifications")).body.data.items.length, 0); // every role gets its own empty feed
});

test("preferences: defaults, locked channels, quiet hours, time zone; worker honours them", async () => {
  const d = (await api(mum, "GET", "/me/notification-preferences")).body.data;
  const em = d.categories.find((c) => c.category === "emergency");
  assert.deepEqual(em.locked, ["push"]);
  assert.equal(em.channels.push, true);
  assert.equal(d.categories.find((c) => c.category === "education").channels.push, false);

  const bad = await api(mum, "PATCH", "/me/notification-preferences", { categories: { emergency: { push: false } } });
  assert.equal(bad.status, 422);
  assert.equal(bad.body.errors[0].code, "locked");
  assert.equal((await api(mum, "PATCH", "/me/notification-preferences", { timeZone: "Mars/Olympus" })).status, 422);
  assert.equal((await api(mum, "PATCH", "/me/notification-preferences", { quietHours: { start: "25:00" } })).status, 422);
  assert.equal((await api(mum, "PATCH", "/me/notification-preferences", {})).status, 422);
  assert.equal((await api(mum, "PATCH", "/me/notification-preferences", { categories: { community: { push: false } }, extra: 1 })).status, 422);

  const ok = await api(mum, "PATCH", "/me/notification-preferences", { categories: { visit: { email: true }, community: { push: false } }, quietHours: { enabled: true, start: "23:00", end: "06:00" }, timeZone: "Europe/London" });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.categories.find((c) => c.category === "visit").channels.email, true);
  assert.equal(ok.body.data.categories.find((c) => c.category === "visit").channels.push, true); // untouched channel keeps its default
  assert.equal(ok.body.data.quietHours.enabled, true);
  assert.equal((await api(mum2, "GET", "/me/notification-preferences")).body.data.quietHours.enabled, false); // per account

  const { handleNotificationRequested } = await import("../src/workers/handlers/notifications.js");
  await handleNotificationRequested({ recipientAccountIds: [String(mum.account._id)], category: "community", title: "Hi", body: "x" }, { messageId: "c1" });
  assert.equal(await M.Delivery.countDocuments({ eventId: "c1" }), 0); // she switched community push off
  assert.ok(await M.N.findOne({ eventId: "c1" })); // but it still shows in her feed
  await handleNotificationRequested({ recipientAccountIds: [String(mum.account._id)], category: "visit", title: "V", body: "x" }, { messageId: "v1" });
  assert.deepEqual((await M.Delivery.find({ eventId: "v1" }).lean()).map((x) => x.channel).sort(), ["email", "push"]);
});

test("devices: list, disable, other accounts' devices are invisible", async () => {
  await api(mum, "POST", "/me/notification-tokens", { platform: "ios", expoPushToken: "ExponentPushToken[abc]", deviceId: "d1", enabled: true });
  const list = (await api(mum, "GET", "/me/notification-tokens")).body.data;
  assert.equal(list.length, 1);
  assert.ok(!JSON.stringify(list).includes("ExponentPushToken")); // the token itself is never echoed back
  assert.equal((await api(mum2, "PATCH", `/me/notification-tokens/${list[0].id}`, { enabled: false })).status, 404);
  assert.equal((await api(mum, "PATCH", `/me/notification-tokens/${list[0].id}`, { enabled: false })).body.data.enabled, false);
  assert.equal((await api(mum, "GET", "/me/notifications")).body.data.notificationsEnabled, false);
  assert.equal((await api(mum2, "GET", "/me/notification-tokens")).body.data.length, 0);
});

test("partner check-ins: send, idempotent, generic lock-screen text, mother-only answers", async () => {
  const lone = await createUser("partner", "lone@n.dev");
  assert.equal((await api(lone, "POST", "/me/partner-updates", { message: "hi" })).status, 409);
  assert.equal((await api(worker, "POST", "/me/partner-updates", { message: "hi" })).status, 403);
  assert.equal((await api(mum, "POST", "/me/partner-updates", { message: "hi" })).status, 403);
  assert.equal((await api(dad, "POST", "/me/partner-updates", { message: "" })).status, 422);
  assert.equal((await api(dad, "POST", "/me/partner-updates", { type: "appointment_suggestion", message: "go" })).status, 422); // no date
  assert.equal((await api(dad, "POST", "/me/partner-updates", { type: "checklist_suggestion", message: "go" })).status, 422); // no label

  const a = await api(dad, "POST", "/me/partner-updates", { message: "Thinking of you, proud of you", idempotencyKey: "pu-key-0001" });
  assert.equal(a.status, 201);
  const again = await api(dad, "POST", "/me/partner-updates", { message: "Thinking of you, proud of you" }, { "Idempotency-Key": "pu-key-0001" });
  assert.equal(again.body.data.id, a.body.data.id);
  assert.equal(await M.Update.countDocuments({ sender: dad.account._id }), 1);
  const ev = await M.Outbox.findOne({ type: "notification.requested", "payload.data.type": "partner_update" }).lean();
  assert.deepEqual(ev.payload.recipientAccountIds, [String(mum.account._id)]);
  assert.doesNotMatch(JSON.stringify(ev.payload), /proud/); // content stays in the app

  assert.equal((await api(mum, "GET", "/me/partner-updates")).body.data.length, 1);
  assert.equal((await api(dad, "GET", "/me/partner-updates")).body.data.length, 1);
  assert.equal((await api(mum2, "GET", "/me/partner-updates")).body.data.length, 0);
  assert.equal((await api(worker, "GET", "/me/partner-updates")).status, 403);
  assert.equal((await api(dad, "POST", `/me/partner-updates/${a.body.data.id}/respond`, { decision: "accept" })).status, 403);
  assert.equal((await api(mum2, "POST", `/me/partner-updates/${a.body.data.id}/respond`, { decision: "accept" })).status, 404);
  assert.equal((await api(dad, "DELETE", `/me/partner-updates/${a.body.data.id}`)).status, 200); // withdrawn before she answered
  assert.equal((await api(mum, "GET", "/me/partner-updates")).body.data.length, 0);
});

test("suggestions change nothing until she accepts, then only what was suggested", async () => {
  const chk = await api(dad, "POST", "/me/partner-updates", { type: "checklist_suggestion", message: "Maybe add this?", suggestion: { label: "Evening stretch" } });
  const apt = await api(dad, "POST", "/me/partner-updates", { type: "appointment_suggestion", message: "Book a scan?", suggestion: { scheduledFor: hours(72), serviceType: "Ultrasound", hospitalName: "General" } });
  const past = await api(dad, "POST", "/me/partner-updates", { type: "appointment_suggestion", message: "old", suggestion: { scheduledFor: hours(-5) } });
  assert.equal(await M.Check.countDocuments({ mother: mum.account._id, label: "Evening stretch" }), 0);
  assert.equal(await M.Visit.countDocuments({ ownerMotherAccount: mum.account._id }), 0);
  assert.equal((await api(mum, "GET", "/me/partner-updates?status=sent")).body.meta.pendingSuggestions, 3);

  const r1 = await api(mum, "POST", `/me/partner-updates/${chk.body.data.id}/respond`, { decision: "accept" });
  assert.equal(r1.status, 200);
  assert.equal(await M.Check.countDocuments({ mother: mum.account._id, label: "Evening stretch" }), 1);
  assert.equal((await api(mum, "POST", `/me/partner-updates/${chk.body.data.id}/respond`, { decision: "accept" })).status, 404); // answered once
  const r2 = await api(mum, "POST", `/me/partner-updates/${apt.body.data.id}/respond`, { decision: "accept" });
  assert.ok(r2.body.data.applied.visitId);
  assert.equal(await M.Visit.countDocuments({ ownerMotherAccount: mum.account._id, serviceType: "Ultrasound", status: "scheduled" }), 1);
  assert.ok(await M.Outbox.exists({ type: "reminder.due", "payload.kind": "visit" })); // normal visit reminders apply
  const stale = await api(mum, "POST", `/me/partner-updates/${past.body.data.id}/respond`, { decision: "accept" });
  assert.equal(stale.status, 409);
  assert.equal((await M.Update.findById(past.body.data.id).lean()).status, "sent"); // still open, nothing created
  assert.equal(await M.Visit.countDocuments({ ownerMotherAccount: mum.account._id }), 1);
  assert.equal((await api(mum, "POST", `/me/partner-updates/${past.body.data.id}/respond`, { decision: "reject" })).status, 200);
  assert.equal(await M.Outbox.countDocuments({ type: "notification.requested", "payload.data.type": "partner_update_response", "payload.recipientAccountIds": String(dad.account._id) }), 3);
  assert.equal((await api(dad, "DELETE", `/me/partner-updates/${chk.body.data.id}`)).status, 404); // too late to withdraw
});

test("partner updates are rate limited per day", async () => {
  const p2 = await createUser("partner", "dad2@n.dev");
  await (await import("../src/models/PartnerProfile.js")).default.create({ account: p2.account._id, linkedMotherAccount: mum2.account._id });
  let last;
  for (let i = 0; i < 21; i += 1) last = await api(p2, "POST", "/me/partner-updates", { message: `m${i}` });
  assert.equal(last.status, 429);
});

test("zoned time maths: offsets, DST, start/end dates", async () => {
  const { zonedInstant, nextDoseAfter } = await import("../src/v1/services/dates.js");
  assert.equal(zonedInstant("2026-06-01", "09:30", "Africa/Lagos").toISOString(), "2026-06-01T08:30:00.000Z");
  assert.equal(zonedInstant("2026-03-07", "09:00", "America/New_York").toISOString(), "2026-03-07T14:00:00.000Z"); // EST
  assert.equal(zonedInstant("2026-03-08", "09:00", "America/New_York").toISOString(), "2026-03-08T13:00:00.000Z"); // EDT after spring-forward
  const r = { timeOfDay: "09:30" };
  assert.equal(nextDoseAfter(r, "Africa/Lagos", new Date("2026-06-01T07:00:00Z")).toISOString(), "2026-06-01T08:30:00.000Z"); // later today
  assert.equal(nextDoseAfter(r, "Africa/Lagos", new Date("2026-06-01T09:00:00Z")).toISOString(), "2026-06-02T08:30:00.000Z"); // tomorrow
  assert.equal(nextDoseAfter({ ...r, startDate: new Date("2026-06-10") }, "Africa/Lagos", new Date("2026-06-01T07:00:00Z")).toISOString(), "2026-06-10T08:30:00.000Z");
  assert.equal(nextDoseAfter({ ...r, endDate: new Date("2026-06-01") }, "Africa/Lagos", new Date("2026-06-01T09:00:00Z")), null); // course finished
  assert.equal(nextDoseAfter({ timeOfDay: "" }, "Africa/Lagos"), null);
});

test("dose reminders: scheduled, sent once, generic text, edits reschedule, stale ones skipped", async () => {
  const { scheduleMissing, fireDueDoses } = await import("../src/workers/scheduler.js");
  const created = await api(mum, "POST", "/me/medication-reminders", { title: "Iron tablets", dosage: "1", timeLabel: "09:30am" });
  assert.equal(created.status, 201);
  const off = await api(mum, "POST", "/me/medication-reminders", { title: "Paused", timeLabel: "10:00am", enabled: false });
  const nodate = await api(mum, "POST", "/me/medication-reminders", { title: "No time" });
  const id = created.body.data.id;
  assert.equal((await M.Reminder.findById(id).lean()).nextDoseAt, null); // nothing scheduled until the scheduler runs

  const now = new Date();
  await scheduleMissing(now);
  const sched = await M.Reminder.findById(id).lean();
  assert.ok(sched.nextDoseAt > now);
  assert.equal((await M.Reminder.findById(off.body.data.id).lean()).nextDoseAt, null);
  assert.equal((await M.Reminder.findById(nodate.body.data.id).lean()).nextDoseAt, null);

  assert.equal(await fireDueDoses(now), 0); // not due yet
  const due = new Date(+sched.nextDoseAt + 60_000);
  assert.equal(await fireDueDoses(due), 1);
  assert.equal(await fireDueDoses(due), 0); // a second worker / re-run sends nothing
  const ev = await M.Outbox.find({ type: "notification.requested", "payload.data.type": "medication_dose" }).lean();
  assert.equal(ev.length, 1);
  assert.equal(ev[0].payload.recipientAccountIds[0], String(mum.account._id));
  assert.doesNotMatch(JSON.stringify(ev[0].payload), /Iron/); // drug names stay off lock screens
  const after1 = await M.Reminder.findById(id).lean();
  assert.ok(after1.nextDoseAt > due); // tomorrow's dose is already queued

  // editing the time resets the schedule and the scheduler recomputes it
  assert.equal((await api(mum, "PATCH", `/me/medication-reminders/${id}`, { timeLabel: "06:00pm" })).status, 200);
  assert.equal((await M.Reminder.findById(id).lean()).nextDoseAt, null);
  await scheduleMissing(due);
  assert.equal((await M.Reminder.findById(id).lean()).timeOfDay, "18:00");
  assert.ok((await M.Reminder.findById(id).lean()).nextDoseAt);
  // disabling stops it
  await api(mum, "PATCH", `/me/medication-reminders/${id}`, { enabled: false });
  assert.equal(await fireDueDoses(new Date(Date.now() + 5 * 86_400_000)), 0);

  // a dose more than 2h late (worker was down) is skipped, and the next one is still scheduled
  await api(mum, "PATCH", `/me/medication-reminders/${id}`, { enabled: true });
  await scheduleMissing(new Date());
  const before = await M.Outbox.countDocuments({ "payload.data.type": "medication_dose" });
  const late = new Date(+(await M.Reminder.findById(id).lean()).nextDoseAt + 3 * 3600_000);
  assert.equal(await fireDueDoses(late), 0);
  assert.equal(await M.Outbox.countDocuments({ "payload.data.type": "medication_dose" }), before);
  assert.ok((await M.Reminder.findById(id).lean()).nextDoseAt > late);
});

test("push receipts: delivered only on Expo's receipt; dead devices are switched off", async () => {
  const { pollPushReceipts, setReceiptFetcher } = await import("../src/workers/scheduler.js");
  await M.Token.create({ account: mum.account._id, platform: "android", expoPushToken: "ExponentPushToken[dead]", enabled: true });
  const old = new Date(Date.now() - 3600_000);
  const mkd = (n, tickets, lastAttemptAt = old) => M.Delivery.create({ eventId: `pr${n}`, account: mum.account._id, channel: "push", category: "visit", title: "t", status: "accepted", tickets, lastAttemptAt });
  const ok = await mkd(1, [{ id: "T1", token: "ExponentPushToken[ok]" }]);
  const dead = await mkd(2, [{ id: "T2", token: "ExponentPushToken[dead]" }]);
  const waiting = await mkd(3, [{ id: "T3", token: "x" }]);
  const fresh = await mkd(4, [{ id: "T4", token: "x" }], new Date());
  const ancient = await mkd(5, [{ id: "T5", token: "x" }], new Date(Date.now() - 25 * 3600_000));
  let asked;
  setReceiptFetcher(async (ids) => { asked = ids; return { data: { T1: { status: "ok" }, T2: { status: "error", message: "gone", details: { error: "DeviceNotRegistered" } } } }; });
  await pollPushReceipts();
  const st = async (d) => (await M.Delivery.findById(d._id).lean());
  assert.equal((await st(ok)).status, "delivered");
  assert.equal((await st(dead)).status, "failed");
  assert.equal((await st(dead)).reason, "DeviceNotRegistered");
  assert.equal((await M.Token.findOne({ expoPushToken: "ExponentPushToken[dead]" }).lean()).enabled, false);
  assert.equal((await st(waiting)).status, "accepted"); // Expo has no receipt yet: keep waiting
  assert.equal((await st(fresh)).status, "accepted"); // too new to ask about
  assert.ok(!asked.includes("T4"));
  assert.equal((await st(ancient)).status, "unknown"); // never got a receipt: say so, don't pretend
  setReceiptFetcher(async () => { throw new Error("expo down"); });
  assert.equal(await pollPushReceipts(), 0); // provider outage is not an error and changes nothing
});

test("email templates: escaped, versioned, urgent variant, plain-text twin", async () => {
  const { renderEmail, TEMPLATE_VERSION } = await import("../src/workers/emailTemplate.js");
  const evil = renderEmail({ title: "<script>alert(1)</script>", body: 'a "quoted" & <b>bold</b>', category: "visit" });
  assert.ok(!evil.html.includes("<script>") && !evil.html.includes("<b>bold"));
  assert.match(evil.html, new RegExp(TEMPLATE_VERSION));
  assert.match(evil.html, /Clinic visit/);
  const urgent = renderEmail({ title: "Help", body: "now", category: "emergency" });
  assert.equal(urgent.subject, "URGENT: Help");
  assert.match(urgent.html, /#B42318/);
  assert.match(urgent.text, /URGENT/);
  assert.match(renderEmail({ title: "x", body: "y", category: "nonsense" }).html, /AYOMAMA/); // unknown category still renders
});
