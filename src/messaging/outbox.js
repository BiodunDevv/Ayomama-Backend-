import OutboxEvent from "../models/OutboxEvent.js";

/**
 * Record a domain event / command for reliable publication.
 * Pass `{ session }` to write it inside the caller's DB transaction.
 * Returns the stored event (its _id is the RabbitMQ messageId).
 */
export async function emitEvent(type, payload = {}, { session, priority = 0, dedupeKey, delayMs = 0 } = {}) {
  const doc = {
    type,
    payload,
    priority,
    ...(dedupeKey ? { dedupeKey } : {}),
    ...(delayMs ? { availableAt: new Date(Date.now() + delayMs) } : {}),
  };
  try {
    const [event] = await OutboxEvent.create([doc], session ? { session } : undefined);
    return event;
  } catch (error) {
    if (error?.code === 11000 && dedupeKey) {
      return OutboxEvent.findOne({ dedupeKey }); // same logical event already recorded
    }
    throw error;
  }
}
