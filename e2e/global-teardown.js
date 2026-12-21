import mongoose from "mongoose";

// Drop the throw-away database and every queue/exchange the run created. Local Docker services only.
export default async function () {
  await mongoose.connect(process.env.E2E_MONGO_URI);
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();

  process.env.QUEUE_PREFIX = process.env.E2E_QUEUE_PREFIX;
  process.env.RABBITMQ_URL = "amqp://ayomama:ayomama-dev@127.0.0.1:5673";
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
