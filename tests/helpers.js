// Import this FIRST in every test file: it points the app at the local Docker
// services (never Atlas) before any module reads the environment.
import crypto from "node:crypto";

const suffix = crypto.randomBytes(4).toString("hex");
process.env.NODE_ENV = "test";
process.env.MONGO_URI = `mongodb://127.0.0.1:27018/ayomama_test_${suffix}?directConnection=true`;
process.env.RABBITMQ_URL = "amqp://ayomama:ayomama-dev@127.0.0.1:5673";
process.env.QUEUE_PREFIX = `test${suffix}`;
process.env.BCRYPT_COST = "4";
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
process.env.JWT_REFRESH_SECRET = crypto.randomBytes(32).toString("hex");

export const mongoose = (await import("mongoose")).default;

export async function connectTestDb() {
  await mongoose.connect(process.env.MONGO_URI);
}

export async function dropTestDb() {
  // Let every model finish building its indexes first; otherwise a late index build recreates the database right after the drop.
  await Promise.all(Object.values(mongoose.models).map((m) => m.init().catch(() => {})));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}

export async function deleteTestQueues() {
  const { getConnection, closeConnection } = await import("../src/messaging/connection.js");
  const { QUEUES, RETRY_TIERS, retryQueueName, deadLetterQueueName, EXCHANGES } = await import("../src/messaging/topology.js");
  const conn = await getConnection();
  const ch = await conn.createChannel();
  for (const q of Object.values(QUEUES)) {
    await ch.deleteQueue(q.name);
    await ch.deleteQueue(deadLetterQueueName(q.name));
    for (let i = 0; i < RETRY_TIERS.length; i += 1) await ch.deleteQueue(retryQueueName(q.name, i));
  }
  await ch.deleteExchange(EXCHANGES.events);
  await ch.deleteExchange(EXCHANGES.retry);
  await ch.close();
  await closeConnection();
}

export async function createUser(role, email, extra = {}) {
  const Account = (await import("../src/models/Account.js")).default;
  const { signAccessToken } = await import("../src/utils/authTokens.js");
  const mongoose = (await import("mongoose")).default;
  const sid = new mongoose.Types.ObjectId();
  const account = await Account.create({
    email, passwordHash: "x", role, status: "active", ...extra,
    refreshTokens: [{ _id: sid, tokenHash: `test-${sid}`, expiresAt: new Date(Date.now() + 30 * 86_400_000), family: String(sid) }],
  });
  return { account, token: signAccessToken({ sub: account._id.toString(), role: account.role, sid: String(sid) }), sid: String(sid) };
}

/** Starts another login session for an existing user (e.g. after a test revoked theirs). */
export async function newSession(user) {
  const Account = (await import("../src/models/Account.js")).default;
  const { signAccessToken } = await import("../src/utils/authTokens.js");
  const sid = new mongoose.Types.ObjectId();
  await Account.updateOne({ _id: user.account._id }, { $push: { refreshTokens: { _id: sid, tokenHash: `test-${sid}`, expiresAt: new Date(Date.now() + 30 * 86_400_000), family: String(sid) } } });
  return { ...user, sid: String(sid), token: signAccessToken({ sub: String(user.account._id), role: user.account.role, sid: String(sid) }) };
}
