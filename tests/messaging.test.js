import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connectTestDb, dropTestDb, deleteTestQueues, createUser } from "./helpers.js";

let stopWorker, mother, calls, mode;
const waitFor = async (fn, { timeout = 8000, step = 100 } = {}) => {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, step));
  }
};

before(async () => {
  await connectTestDb();
  const { setProviders, TransientProviderError } = await import("../src/workers/providers.js");
  calls = [];
  mode = "ok";
  setProviders({
    push: async (delivery) => {
      calls.push(delivery._id.toString());
      if (mode === "flaky" && calls.length === 1) throw new TransientProviderError("expo 503");
      return { status: "accepted", providerRef: "ticket-1" };
    },
    email: async () => ({ status: "skipped", reason: "no_email" }),
    sms: async () => ({ status: "accepted", providerRef: "SM1" }),
  });
  mother = await createUser("mother", "mum@test.dev");
  const { startWorker } = await import("../src/worker.js");
  stopWorker = await startWorker();
});

after(async () => {
  await stopWorker?.();
  await deleteTestQueues();
  await dropTestDb();
});

const models = async () => ({
  Notification: (await import("../src/models/Notification.js")).default,
  Delivery: (await import("../src/models/NotificationDelivery.js")).default,
  Outbox: (await import("../src/models/OutboxEvent.js")).default,
});

test("event flows outbox -> RabbitMQ -> feed + provider, status is 'accepted' not 'delivered'", async () => {
  const { emitEvent } = await import("../src/messaging/outbox.js");
  const { Notification, Delivery, Outbox } = await models();
  const event = await emitEvent("notification.requested", {
    recipientAccountIds: [mother.account._id.toString()],
    category: "visit", title: "Clinic visit", body: "Tomorrow 10:00",
  });

  const delivery = await waitFor(() => Delivery.findOne({ eventId: event._id.toString(), channel: "push", status: "accepted" }));
  assert.equal(delivery.providerRef, "ticket-1");
  assert.notEqual(delivery.status, "delivered");
  assert.equal(await Notification.countDocuments({ account: mother.account._id, eventId: event._id.toString() }), 1);
  assert.equal(calls.length, 1);
  await waitFor(async () => (await Outbox.findById(event._id)).status === "published");
});

test("duplicate broker delivery of the same message is processed once", async () => {
  const { getConnection } = await import("../src/messaging/connection.js");
  const { EXCHANGES } = await import("../src/messaging/topology.js");
  const { Notification, Delivery } = await models();
  const before = calls.length;
  const messageId = "507f1f77bcf86cd799439011";
  const conn = await getConnection();
  const ch = await conn.createConfirmChannel();
  const body = Buffer.from(JSON.stringify({
    recipientAccountIds: [mother.account._id.toString()], category: "visit", title: "Dup", body: "x",
  }));
  for (let i = 0; i < 3; i += 1) {
    ch.publish(EXCHANGES.events, "notification.requested", body, { persistent: true, messageId });
  }
  await ch.waitForConfirms();
  await ch.close();

  await waitFor(() => Delivery.findOne({ eventId: messageId, status: "accepted" }));
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(await Notification.countDocuments({ eventId: messageId }), 1);
  assert.equal(await Delivery.countDocuments({ eventId: messageId }), 1);
  assert.equal(calls.length - before, 1);
});

test("same dedupeKey records one outbox event", async () => {
  const { emitEvent } = await import("../src/messaging/outbox.js");
  const { Outbox } = await models();
  const a = await emitEvent("reminder.due", { x: 1 }, { dedupeKey: "reminder:abc:2026-01-01" });
  const b = await emitEvent("reminder.due", { x: 1 }, { dedupeKey: "reminder:abc:2026-01-01" });
  assert.equal(a._id.toString(), b._id.toString());
  assert.equal(await Outbox.countDocuments({ dedupeKey: "reminder:abc:2026-01-01" }), 1);
});

test("malformed command goes straight to the dead-letter queue", async () => {
  const { emitEvent } = await import("../src/messaging/outbox.js");
  const { getConnection } = await import("../src/messaging/connection.js");
  const { QUEUES, deadLetterQueueName } = await import("../src/messaging/topology.js");
  await emitEvent("notification.requested", { category: "visit" }); // no recipients/title
  const conn = await getConnection();
  const ch = await conn.createChannel();
  const dlq = deadLetterQueueName(QUEUES.notificationsDispatch.name);
  await waitFor(async () => (await ch.checkQueue(dlq)).messageCount === 1);
  await ch.close();
});

test("transient provider failure is retried (5s tier) and then succeeds exactly once", async () => {
  mode = "flaky";
  calls.length = 0;
  const { emitEvent } = await import("../src/messaging/outbox.js");
  const { Delivery } = await models();
  const event = await emitEvent("notification.requested", {
    recipientAccountIds: [mother.account._id.toString()], category: "medication", title: "Iron", body: "Time",
  });
  const first = await waitFor(() => Delivery.findOne({ eventId: event._id.toString(), channel: "push" }));
  await waitFor(async () => (await Delivery.findById(first._id)).attempts === 1); // attempt 1 failed, still queued
  assert.equal((await Delivery.findById(first._id)).status, "queued");
  const settled = await waitFor(() => Delivery.findOne({ _id: first._id, status: "accepted" }), { timeout: 15000 });
  assert.equal(settled.attempts, 2);
  assert.equal(calls.length, 2);
});

test("suspended recipients get nothing", async () => {
  const { emitEvent } = await import("../src/messaging/outbox.js");
  const { Notification, Delivery } = await models();
  const Account = (await import("../src/models/Account.js")).default;
  const gone = await createUser("mother", "gone@test.dev");
  await Account.updateOne({ _id: gone.account._id }, { status: "suspended" });
  const event = await emitEvent("notification.requested", {
    recipientAccountIds: [gone.account._id.toString()], category: "visit", title: "No", body: "no",
  });
  await waitFor(async () => (await (await models()).Outbox.findById(event._id)).status === "published");
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(await Notification.countDocuments({ account: gone.account._id }), 0);
  assert.equal(await Delivery.countDocuments({ account: gone.account._id }), 0);
});
