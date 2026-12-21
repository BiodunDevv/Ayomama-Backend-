import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import twilio from "twilio";
import { connectTestDb, dropTestDb, createUser } from "./helpers.js";

process.env.PUBLIC_API_URL = "https://api.example.test";
process.env.AUTH_TOKEN = "test-twilio-token-123";

let server, root, base, mum, mum2, worker, M, handle, calls;
const api = async (who, method, path, body, headers = {}) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${who.token}`, ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
let n = 0;
const key = () => `alert-key-${Date.now()}-${n++}`;
const receipt = async (sid, status, extra = {}, sign = true) => {
  const params = { MessageSid: sid, MessageStatus: status, ...extra };
  const sig = sign ? twilio.getExpectedTwilioSignature(process.env.AUTH_TOKEN, `${process.env.PUBLIC_API_URL}/webhooks/twilio/sms-status`, params) : "bad";
  const r = await fetch(`${root}/webhooks/twilio/sms-status`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": sig }, body: new URLSearchParams(params) });
  return r.status;
};
const reset = async () => {
  await M.Alert.deleteMany({}); await M.Outbox.deleteMany({}); calls.length = 0;
};

before(async () => {
  await connectTestDb();
  const { setProviders } = await import("../src/workers/providers.js");
  calls = [];
  let sid = 0;
  globalThis.__plan = {}; // per-test: { sms: [...], email: [...] } results consumed in order
  setProviders({
    smsTo: async (a) => { calls.push({ ch: "sms", ...a }); const p = globalThis.__plan.sms?.shift(); if (p instanceof Error) throw p; return p || { status: "accepted", providerRef: `SM${++sid}` }; },
    emailTo: async (a) => { calls.push({ ch: "email", ...a }); const p = globalThis.__plan.email?.shift(); if (p instanceof Error) throw p; return p || { status: "accepted" }; },
    push: async (a) => { calls.push({ ch: "push", ...a }); return { status: "accepted", providerRef: "tk" }; },
  });
  const { default: app } = await import("../src/app.js");
  handle = (await import("../src/workers/handlers/emergency.js")).handleEmergencyAlert;
  M = {
    Alert: (await import("../src/models/EmergencyAlert.js")).default, Contact: (await import("../src/models/EmergencyContact.js")).default,
    Outbox: (await import("../src/models/OutboxEvent.js")).default, Profile: (await import("../src/models/MotherProfile.js")).default,
    Delivery: (await import("../src/models/NotificationDelivery.js")).default,
  };
  await Promise.all([M.Alert.init(), M.Contact.init()]); // unique indexes must exist before the first test
  server = app.listen(0);
  root = `http://127.0.0.1:${server.address().port}`;
  base = `${root}/api/v1`;
  mum = await createUser("mother", "mum@em.dev", { motherType: "pregnant" });
  mum2 = await createUser("mother", "mum2@em.dev", { motherType: "pregnant" });
  worker = await createUser("health_worker", "w@em.dev");
  await createUser("mother", "sister@em.dev"); // an existing app user, to be linked for push
  await M.Profile.create({ account: mum.account._id, fullName: "Ada Obi", phoneNumber: "+2348011110000" });
  await M.Profile.create({ account: mum2.account._id, fullName: "Other Mum" });
});
after(async () => { server?.close(); await dropTestDb(); });

test("contacts: one reachable channel is mandatory; numbers are normalised; duplicates and limits", async () => {
  assert.equal((await api(worker, "GET", "/me/emergency-contacts")).status, 403);
  assert.equal((await api(mum, "POST", "/me/emergency-contacts", { name: "No channel" })).status, 422);
  assert.equal((await api(mum, "POST", "/me/emergency-contacts", { name: "Bad", phone: "12345" })).status, 422);
  const a = await api(mum, "POST", "/me/emergency-contacts", { name: "Husband", relationship: "Husband", phone: "08031234567", contactInformed: true });
  assert.equal(a.status, 201);
  assert.equal(a.body.data.phone, "+2348031234567");
  assert.deepEqual(a.body.data.channels, ["sms"]);
  assert.equal((await api(mum, "POST", "/me/emergency-contacts", { name: "Dup", phone: "+2348031234567" })).status, 409);
  const e = await api(mum, "POST", "/me/emergency-contacts", { name: "Sister", email: "Sister@em.dev" });
  assert.deepEqual(e.body.data.channels, ["email", "push"]); // matches an app account -> push as well
  assert.equal((await api(mum, "PATCH", `/me/emergency-contacts/${e.body.data.id}`, { email: "" })).status, 422); // would leave no channel
  assert.equal((await api(mum2, "PATCH", `/me/emergency-contacts/${a.body.data.id}`, { name: "x" })).status, 404);
  assert.equal((await api(mum2, "DELETE", `/me/emergency-contacts/${a.body.data.id}`)).status, 404);
  assert.equal((await api(mum2, "GET", "/me/emergency-contacts")).body.data.length, 0);
  assert.equal((await api(mum, "PATCH", `/me/emergency-contacts/${a.body.data.id}`, { name: "Richard" })).body.data.name, "Richard");
  for (let i = 0; i < 8; i += 1) assert.equal((await api(mum, "POST", "/me/emergency-contacts", { name: `C${i}`, phone: `+23480900000${i}0` })).status, 201);
  assert.equal((await api(mum, "POST", "/me/emergency-contacts", { name: "Eleventh", phone: "+2348099999999" })).status, 409);
  const gone = await api(mum, "DELETE", `/me/emergency-contacts/${e.body.data.id}`);
  assert.equal(gone.status, 200);
  assert.equal((await api(mum, "GET", "/me/emergency-contacts")).body.meta.total, 9);
});

test("legacy embedded contacts are imported once, bad numbers left alone; old writers use the collection", async () => {
  const old = await createUser("mother", "old@em.dev", { motherType: "pregnant" });
  await M.Profile.create({ account: old.account._id, emergencyContacts: [
    { name: "Mum", phoneNumber: "0803 111 2222", relationship: "Mother" }, { name: "Broken", phoneNumber: "call me", relationship: "" },
  ] });
  const list = (await api(old, "GET", "/me/emergency-contacts")).body.data;
  assert.deepEqual(list.map((c) => c.phone), ["+2348031112222"]);
  assert.equal((await api(old, "GET", "/me/emergency-contacts")).body.data.length, 1); // not re-imported
  const stillThere = await M.Profile.findOne({ account: old.account._id }).lean();
  assert.equal(stillThere.emergencyContacts.length, 2); // original data never destroyed

  assert.equal((await api(old, "PATCH", "/me/profile", { emergencyContacts: [{ name: "Mum", phoneNumber: "+2348031112222", relationship: "Mother" }, { name: "Aunt", phoneNumber: "+2348077778888", relationship: "Aunt" }] })).status, 200);
  assert.deepEqual((await api(old, "GET", "/me/emergency-contacts")).body.data.map((c) => c.name), ["Mum", "Aunt"]);
  await api(old, "PATCH", "/me/profile", { emergencyContacts: [{ name: "Aunt", phoneNumber: "+2348077778888" }] });
  assert.deepEqual((await api(old, "GET", "/me/emergency-contacts")).body.data.map((c) => c.name), ["Aunt"]);
  const summary = (await api(old, "GET", "/dashboard/summary")).body.data.summary;
  assert.deepEqual((summary.emergencyContacts || []).map((c) => c.name), ["Aunt"]);
});

test("alert request: confirmation, key, no-contacts honesty, idempotency, role rules", async () => {
  await reset();
  assert.equal((await api(worker, "POST", "/emergency/alerts", { confirmed: true }, { "Idempotency-Key": key() })).status, 403);
  assert.equal((await api(mum, "POST", "/emergency/alerts", { idempotencyKey: key() })).status, 422); // not confirmed
  assert.equal((await api(mum, "POST", "/emergency/alerts", { confirmed: false, idempotencyKey: key() })).status, 422);
  assert.equal((await api(mum, "POST", "/emergency/alerts", { confirmed: true })).status, 422); // no key

  const lone = await createUser("mother", "lone@em.dev", { motherType: "pregnant" });
  await M.Profile.create({ account: lone.account._id });
  const none = await api(lone, "POST", "/emergency/alerts", { confirmed: true, idempotencyKey: key() });
  assert.equal(none.status, 409);
  assert.equal(none.body.errors[0].code, "no_reachable_contacts");
  assert.equal(await M.Alert.countDocuments({ sender: lone.account._id }), 0);
  assert.equal(await M.Outbox.countDocuments({ type: "emergency.alert.requested" }), 0);

  const k = key();
  const body = { confirmed: true, message: "Contractions, please come", location: { latitude: 6.5, longitude: 3.3 } };
  const first = await api(mum, "POST", "/emergency/alerts", body, { "Idempotency-Key": k });
  assert.equal(first.status, 202);
  assert.equal(first.body.data.status, "queued");
  assert.ok(first.body.data.recipients.every((r) => r.channels.every((c) => c.status === "queued"))); // queued, never "sent"
  const again = await api(mum, "POST", "/emergency/alerts", body, { "Idempotency-Key": k });
  assert.equal(again.body.data.id, first.body.data.id);
  assert.equal(await M.Alert.countDocuments({ sender: mum.account._id }), 1);
  const ev = await M.Outbox.find({ type: "emergency.alert.requested" }).lean();
  assert.equal(ev.length, 1);
  assert.equal(ev[0].priority, 9);

  assert.equal((await api(mum2, "GET", `/emergency/alerts/${first.body.data.id}`)).status, 404);
  assert.equal((await api(mum, "GET", `/emergency/alerts/${first.body.data.id}`)).status, 200);
  assert.equal((await api(mum, "GET", "/emergency/alerts")).body.meta.total, 1);
  assert.equal((await api(mum, "POST", "/emergency/alerts", { ...body, contactIds: ["507f1f77bcf86cd799439011"] }, { "Idempotency-Key": key() })).status, 409); // chosen contact is not hers
});

test("worker sends on every channel, with location and no medical detail; delivered stays unclaimed", async () => {
  await reset();
  const created = await api(mum, "POST", "/emergency/alerts", { confirmed: true, message: "Need help", location: { latitude: 6.5, longitude: 3.3 } }, { "Idempotency-Key": key() });
  await M.Outbox.deleteMany({});
  await handle({ alertId: created.body.data.id }, { messageId: "m1", attempt: 1 });

  const alert = await M.Alert.findById(created.body.data.id).lean();
  assert.equal(alert.status, "completed");
  assert.ok(alert.recipients.every((r) => r.channels.every((c) => c.status === "accepted"))); // accepted != delivered
  assert.equal(calls.filter((c) => c.ch === "sms").length, 9);
  const text = calls.find((c) => c.ch === "sms").text;
  assert.match(text, /Ada Obi/);
  assert.match(text, /maps\.google\.com\/\?q=6\.5,3\.3/);
  assert.match(text, /\+2348011110000/);
  assert.doesNotMatch(text, /pregnan|blood|week|due/i);
  const result = await M.Outbox.findOne({ type: "notification.requested" }).lean();
  assert.equal(result.payload.category, "emergency");
  assert.equal(result.payload.recipientAccountIds[0], String(mum.account._id));
  assert.match(result.payload.body, /9 of 9/);

  const before = calls.length;
  await handle({ alertId: created.body.data.id }, { messageId: "m1-redelivered", attempt: 1 }); // broker redelivery
  assert.equal(calls.length, before); // nothing is sent twice
  assert.equal(await M.Outbox.countDocuments({ type: "notification.requested" }), 1);
});

test("transient failures retry without re-sending what already went; last attempt gives up honestly", async () => {
  await reset();
  const { TransientProviderError } = await import("../src/workers/providers.js");
  await M.Contact.updateMany({ owner: mum.account._id }, { $set: { deletedAt: new Date() } });
  await M.Contact.create([{ owner: mum.account._id, name: "A", phone: "+2348100000001" }, { owner: mum.account._id, name: "B", phone: "+2348100000002" }]);
  const created = await api(mum, "POST", "/emergency/alerts", { confirmed: true }, { "Idempotency-Key": key() });
  await M.Outbox.deleteMany({});

  globalThis.__plan = { sms: [{ status: "accepted", providerRef: "SMA" }, new TransientProviderError("twilio 503")] };
  await assert.rejects(() => handle({ alertId: created.body.data.id }, { messageId: "t", attempt: 1 }), TransientProviderError);
  let a = await M.Alert.findById(created.body.data.id).lean();
  assert.equal(a.status, "in_progress");
  assert.equal(await M.Outbox.countDocuments({ type: "notification.requested" }), 0); // not settled yet, no premature verdict

  calls.length = 0;
  await handle({ alertId: created.body.data.id }, { messageId: "t", attempt: 2 });
  assert.equal(calls.length, 1); // only the one that had not gone yet
  a = await M.Alert.findById(created.body.data.id).lean();
  assert.equal(a.status, "completed");

  // a provider that never recovers
  await reset();
  const c2 = await api(mum, "POST", "/emergency/alerts", { confirmed: true }, { "Idempotency-Key": key() });
  await M.Outbox.deleteMany({});
  globalThis.__plan = { sms: [{ status: "accepted", providerRef: "SMB" }, new TransientProviderError("twilio down")] };
  const { MAX_ATTEMPTS } = await import("../src/messaging/topology.js");
  await handle({ alertId: c2.body.data.id }, { messageId: "u", attempt: MAX_ATTEMPTS });
  const b = await M.Alert.findById(c2.body.data.id).lean();
  assert.equal(b.status, "partial_failure");
  assert.ok(b.recipients.some((r) => r.channels.some((c) => c.status === "failed" && /gave_up/.test(c.reason))));
  const verdict = await M.Outbox.findOne({ type: "notification.requested" }).lean();
  assert.match(verdict.payload.body, /1 of 2/);
  assert.match(verdict.payload.body, /call/i); // tells her to phone them herself
});

test("twilio receipts: signed only, delivered only on confirmation, never downgraded, failures reach the mother", async () => {
  await reset();
  await M.Contact.updateMany({ owner: mum.account._id }, { $set: { deletedAt: new Date() } });
  await M.Contact.create({ owner: mum.account._id, name: "Solo", phone: "+2348100000009" });
  const created = await api(mum, "POST", "/emergency/alerts", { confirmed: true }, { "Idempotency-Key": key() });
  globalThis.__plan = { sms: [{ status: "accepted", providerRef: "SMREC1" }] };
  await handle({ alertId: created.body.data.id }, { messageId: "r", attempt: 1 });
  await M.Outbox.deleteMany({});
  const chan = async () => (await M.Alert.findById(created.body.data.id).lean()).recipients[0].channels[0];

  assert.equal(await receipt("SMREC1", "delivered", {}, false), 403); // bad signature
  assert.equal((await chan()).status, "accepted");
  assert.equal(await receipt("SMREC1", "sent"), 204); // intermediate
  assert.equal((await chan()).status, "accepted");
  assert.equal(await receipt("SMREC1", "delivered"), 204);
  assert.equal((await chan()).status, "delivered");
  assert.equal(await receipt("SMREC1", "undelivered", { ErrorCode: "30003" }), 204); // late, out of order
  assert.equal((await chan()).status, "delivered");

  // a different message that fails after being accepted
  await reset();
  const c2 = await api(mum, "POST", "/emergency/alerts", { confirmed: true }, { "Idempotency-Key": key() });
  globalThis.__plan = { sms: [{ status: "accepted", providerRef: "SMREC2" }] };
  await handle({ alertId: c2.body.data.id }, { messageId: "r2", attempt: 1 });
  assert.equal((await M.Alert.findById(c2.body.data.id).lean()).status, "completed");
  await M.Outbox.deleteMany({});
  assert.equal(await receipt("SMREC2", "undelivered", { ErrorCode: "30005" }), 204);
  const after = await M.Alert.findById(c2.body.data.id).lean();
  assert.equal(after.status, "failed");
  assert.equal(after.recipients[0].channels[0].reason, "twilio_30005");
  const note = await M.Outbox.findOne({ type: "notification.requested" }).lean();
  assert.match(note.payload.body, /could not reach any/i);

  // ordinary (non-emergency) deliveries are updated by the same webhook
  const d = await M.Delivery.create({ eventId: "e1", account: mum.account._id, channel: "sms", category: "visit", title: "t", body: "b", status: "accepted", providerRef: "SMNORM" });
  assert.equal(await receipt("SMNORM", "delivered"), 204);
  assert.equal((await M.Delivery.findById(d._id).lean()).status, "delivered");
});

test("hospitals: nearest first, cached, stale fallback, never leaks upstream errors", async () => {
  const { setHospitalFetcher } = await import("../src/v1/controllers/emergencyController.js");
  let calls2 = 0; let fail = false;
  setHospitalFetcher(async () => {
    calls2 += 1;
    if (fail) throw new Error("connect ECONNREFUSED overpass internal-host");
    return { elements: [
      { type: "node", id: 1, lat: 6.55, lon: 3.37, tags: { name: "Far Hospital", amenity: "hospital", phone: "08011112222" } },
      { type: "way", id: 2, center: { lat: 6.501, lon: 3.301 }, tags: { name: "Near Clinic", amenity: "clinic" } },
      { type: "node", id: 3, lat: 6.501, lon: 3.301, tags: { name: "Near Clinic", amenity: "clinic" } }, // duplicate
      { type: "node", id: 4, tags: { name: "No location" } },
    ] };
  });
  const url = "/emergency/hospitals?latitude=6.5&longitude=3.3";
  const first = await api(mum, "GET", url);
  assert.deepEqual(first.body.data.map((h) => h.name), ["Near Clinic", "Far Hospital"]);
  assert.ok(first.body.data[0].distanceKm < 1 && first.body.data[1].distanceKm > 5);
  assert.equal(first.body.data[1].phone, "+2348011112222");
  assert.equal(first.body.meta.cached, false);
  assert.equal((await api(mum, "GET", url)).body.meta.cached, true);
  assert.equal(calls2, 1);

  assert.equal((await api(mum, "GET", "/emergency/hospitals?latitude=999&longitude=3")).status, 422);
  fail = true;
  const stale = await api(mum, "GET", "/emergency/hospitals?latitude=6.5&longitude=3.3&radiusKm=5"); // same key, cached -> served
  assert.equal(stale.status, 200);
  const down = await api(mum, "GET", "/emergency/hospitals?latitude=1&longitude=1");
  assert.equal(down.status, 503);
  assert.doesNotMatch(JSON.stringify(down.body), /ECONNREFUSED|internal-host/);
});
