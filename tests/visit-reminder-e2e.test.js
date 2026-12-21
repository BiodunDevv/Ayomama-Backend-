import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connectTestDb, dropTestDb, deleteTestQueues, createUser } from "./helpers.js";

let server, base, mum, partner, stopWorker;
const sent = [];

before(async () => {
  await connectTestDb();
  const { setProviders } = await import("../src/workers/providers.js");
  setProviders({
    push: async (d) => { sent.push({ account: String(d.account), title: d.title }); return { status: "accepted", providerRef: "t" }; },
    email: async () => ({ status: "skipped", reason: "test" }),
    sms: async () => ({ status: "skipped", reason: "test" }),
  });
  const { default: app } = await import("../src/app.js");
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  mum = await createUser("mother", "mum@e2e.dev", { motherType: "pregnant" });
  partner = await createUser("partner", "dad@e2e.dev");
  await (await import("../src/models/MotherProfile.js")).default.create({ account: mum.account._id });
  await (await import("../src/models/PartnerProfile.js")).default.create({ account: partner.account._id, linkedMotherAccount: mum.account._id });
  stopWorker = await (await import("../src/worker.js")).startWorker();
});
after(async () => { server?.close(); await stopWorker?.(); await deleteTestQueues(); await dropTestDb(); });

test("API -> outbox -> RabbitMQ -> delayed reminder -> worker -> feed + push for mother AND partner", async () => {
  const scheduledFor = new Date(Date.now() + 24 * 3600_000 + 3000).toISOString(); // 24h reminder is due in ~3s
  const res = await fetch(`${base}/visits`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${mum.token}` },
    body: JSON.stringify({ serviceType: "Antenatal Visit", hospitalName: "General", healthcareProvider: "Dr Ade", scheduledFor }),
  });
  assert.equal(res.status, 201);

  const Notification = (await import("../src/models/Notification.js")).default;
  const waitFor = async (fn, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error("timeout"); await new Promise((r) => setTimeout(r, 150)); } };

  // immediate "Visit scheduled" notice to both
  await waitFor(async () => (await Notification.countDocuments({ title: "Visit scheduled" })) === 2);
  // the delayed reminder arrives later, to both, exactly once each
  await waitFor(async () => (await Notification.countDocuments({ title: "Upcoming visit" })) === 2);
  const reminders = await Notification.find({ title: "Upcoming visit" }).lean();
  assert.deepEqual(reminders.map((n) => String(n.account)).sort(), [String(mum.account._id), String(partner.account._id)].sort());
  assert.equal(reminders[0].data.lead, "24h");
  await waitFor(() => sent.filter((s) => s.title === "Upcoming visit").length === 2);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(await Notification.countDocuments({ title: "Upcoming visit" }), 2);
});
