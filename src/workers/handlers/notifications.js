import mongoose from "mongoose";
import Notification from "../../models/Notification.js";
import NotificationDelivery from "../../models/NotificationDelivery.js";
import NotificationPreference from "../../models/NotificationPreference.js";
import Account from "../../models/Account.js";
import { emitEvent } from "../../messaging/outbox.js";
import { PermanentError } from "../../messaging/consumer.js";
import { resolveChannels } from "../channelPolicy.js";
import { getProviders, TransientProviderError } from "../providers.js";

const isDuplicate = (error) => error?.code === 11000;

/**
 * notification.requested { recipientAccountIds, category, title, body, data?, channels? }
 * Fans out to the feed and one delivery command per (recipient, channel). Re-running it
 * for the same event is safe: every row has a unique (eventId, account[, channel]) key.
 */
export async function handleNotificationRequested(payload, { messageId }) {
  const { recipientAccountIds, category, title, body = "", data = {}, channels } = payload || {};
  if (!Array.isArray(recipientAccountIds) || !category || !title) {
    throw new PermanentError("notification.requested is missing recipientAccountIds, category or title");
  }

  const ids = [...new Set(recipientAccountIds.map(String))].filter((id) => mongoose.isValidObjectId(id));
  const accounts = await Account.find({ _id: { $in: ids }, status: { $ne: "suspended" } }).select("_id").lean();

  for (const { _id: account } of accounts) {
    try {
      await Notification.create({ account, eventId: messageId, category, title, body, data });
    } catch (error) {
      if (!isDuplicate(error)) throw error;
    }

    const prefs = await NotificationPreference.findOne({ account });
    for (const channel of resolveChannels(prefs, category, { requested: channels })) {
      try {
        const delivery = await NotificationDelivery.create({ eventId: messageId, account, channel, category, title, body, data });
        await emitEvent(`delivery.${channel}`, { deliveryId: delivery._id.toString() }, { dedupeKey: `delivery:${delivery._id}` });
      } catch (error) {
        if (!isDuplicate(error)) throw error; // already fanned out for this event
      }
    }
  }
}

/** delivery.<channel> { deliveryId } -> hand to the provider and record what it said. */
export function makeDeliveryHandler(channel) {
  return async function handleDelivery({ deliveryId }, { attempt }) {
    if (!mongoose.isValidObjectId(deliveryId)) throw new PermanentError("invalid deliveryId");
    const delivery = await NotificationDelivery.findById(deliveryId);
    if (!delivery) throw new PermanentError("delivery not found");
    if (delivery.status !== "queued") return; // already settled: idempotent no-op

    let result;
    try {
      result = await getProviders()[channel](delivery);
    } catch (error) {
      if (error instanceof TransientProviderError) {
        await NotificationDelivery.updateOne({ _id: delivery._id }, { $set: { attempts: attempt, lastAttemptAt: new Date(), reason: error.message.slice(0, 200) } });
        throw error; // consumer schedules a retry
      }
      throw error;
    }

    await NotificationDelivery.updateOne(
      { _id: delivery._id, status: "queued" },
      { $set: { status: result.status, reason: result.reason || "", providerRef: result.providerRef || "", tickets: result.tickets || [], attempts: attempt, lastAttemptAt: new Date() } },
    );
  };
}
