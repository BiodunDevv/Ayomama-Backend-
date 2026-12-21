import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connectTestDb, dropTestDb, deleteTestQueues, createUser } from "./helpers.js";

let server, base, mum, stopWorker;
const sent = [];

before(async () => {
  await connectTestDb();
  const { setProviders } = await import("../src/workers/providers.js");
  setProviders({
    smsTo: async (a) => { sent.push({ ch: "sms", to: a.to }); return { status: "accepted", providerRef: "SME2E" }; },
    emailTo: async () => ({ status: "accepted" }),
    push: async (d) => { sent.push({ ch: "push", title: d.title }); return { status: "accepted", providerRef: "t" }; },
    email: async () => ({ status: "skipped", reason: "test" }),
    sms: async () => ({ status: "skipped", reason: "test" }),
  });
  const { default: app } = await import("../src/app.js");
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  mum = await createUser("mother", "mum@eme2e.dev", { motherType: "pregnant" });
  await (await import("../src/models/MotherProfile.js")).default.create({ account: mum.account._id, fullName: "Ada" });
  stopWorker = await (await import("../src/worker.js")).startWorker();
});
after(async () => { server?.close(); await stopWorker?.(); await deleteTestQueues(); await dropTestDb(); });

test("tap -> API -> outbox -> priority queue -> worker -> contact SMS + mother's result notice", async () => {
  const call = (method, path, body, extra = {}) => fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${mum.token}`, ...extra }, body: body ? JSON.stringify(body) : undefined });
  assert.equal((await call("POST", "/me/emergency-contacts", { name: "Husband", phone: "+2348031234567" })).status, 201);
  const res = await call("POST", "/emergency/alerts", { confirmed: true, location: { latitude: 6.5, longitude: 3.3 } }, { "Idempotency-Key": "e2e-alert-key-1" });
  assert.equal(res.status, 202);
  const { data } = await res.json();

  const waitFor = async (fn, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error("timeout"); await new Promise((r) => setTimeout(r, 150)); } };
  const Alert = (await import("../src/models/EmergencyAlert.js")).default;
  await waitFor(async () => (await Alert.findById(data.id).lean()).status === "completed");
  assert.deepEqual(sent.filter((s) => s.ch === "sms").map((s) => s.to), ["+2348031234567"]);

  const Notification = (await import("../src/models/Notification.js")).default;
  const note = await waitFor(() => Notification.findOne({ account: mum.account._id, category: "emergency" }).lean());
  assert.equal(note.title, "Emergency alert sent");
  assert.match(note.body, /1 of 1/);
  const polled = await (await call("GET", `/emergency/alerts/${data.id}`)).json();
  assert.equal(polled.data.recipients[0].channels[0].status, "accepted"); // honest: not "delivered"
});
