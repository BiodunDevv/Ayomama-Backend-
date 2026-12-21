import OutboxEvent from "../models/OutboxEvent.js";
import { getConnection } from "./connection.js";
import { EXCHANGES } from "./topology.js";

const LOCK_MS = 30_000;
const MAX_PUBLISH_ATTEMPTS = 10;

async function claimNext() {
  const now = new Date();
  return OutboxEvent.findOneAndUpdate(
    {
      status: "pending",
      availableAt: { $lte: now },
      $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }],
    },
    { $set: { lockedUntil: new Date(now.getTime() + LOCK_MS) }, $inc: { attempts: 1 } },
    { sort: { priority: -1, availableAt: 1 }, new: true },
  );
}

/** Starts polling the outbox and publishing with publisher confirms. Returns stop(). */
export async function startOutboxRelay({ intervalMs = 500, batchSize = 50 } = {}) {
  const connection = await getConnection();
  const channel = await connection.createConfirmChannel();
  let stopped = false;
  let running = false;

  async function drain() {
    if (running || stopped) return;
    running = true;
    try {
      for (let i = 0; i < batchSize && !stopped; i += 1) {
        const event = await claimNext();
        if (!event) break;
        try {
          channel.publish(EXCHANGES.events, event.type, Buffer.from(JSON.stringify(event.payload)), {
            persistent: true,
            contentType: "application/json",
            messageId: event._id.toString(),
            priority: event.priority,
            timestamp: Date.now(),
            headers: { "x-attempt": 1, "x-event-type": event.type },
          });
          await channel.waitForConfirms();
          await OutboxEvent.updateOne(
            { _id: event._id },
            { $set: { status: "published", publishedAt: new Date(), lockedUntil: null, lastError: "" } },
          );
        } catch (error) {
          const exhausted = event.attempts >= MAX_PUBLISH_ATTEMPTS;
          await OutboxEvent.updateOne(
            { _id: event._id },
            {
              $set: {
                status: exhausted ? "failed" : "pending",
                lockedUntil: null,
                lastError: String(error.message || error).slice(0, 500),
                availableAt: new Date(Date.now() + Math.min(60_000, 1000 * 2 ** event.attempts)),
              },
            },
          );
          if (!stopped) console.error(`[relay] publish failed for ${event.type}:`, error.message);
          break; // channel may be unusable; retry on next tick
        }
      }
    } finally {
      running = false;
    }
  }

  const timer = setInterval(() => drain().catch((e) => console.error("[relay] drain error:", e.message)), intervalMs);
  await drain();

  return async function stop() {
    stopped = true;
    clearInterval(timer);
    while (running) await new Promise((r) => setTimeout(r, 20));
    await channel.close().catch(() => {});
  };
}
