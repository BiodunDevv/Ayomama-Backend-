import mongoose from "mongoose";

// One row per (event, recipient, channel). `accepted` means the PROVIDER accepted it;
// only a provider receipt/callback may move it to `delivered`.
const notificationDeliverySchema = new mongoose.Schema(
  {
    eventId: { type: String, required: true },
    account: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true, index: true },
    channel: { type: String, enum: ["push", "email", "sms"], required: true },
    category: { type: String, required: true },
    title: { type: String, required: true },
    body: { type: String, default: "" },
    data: { type: mongoose.Schema.Types.Mixed, default: {} },
    status: {
      type: String,
      enum: ["queued", "accepted", "delivered", "failed", "skipped", "unknown"],
      default: "queued",
      index: true,
    },
    reason: { type: String, default: "" }, // why skipped / failed (no secrets, no PII)
    providerRef: { type: String, default: "" }, // provider message id / ticket
    tickets: { type: [{ _id: false, id: String, token: String }], default: [] }, // Expo push tickets, polled for receipts
    receiptCheckedAt: { type: Date, default: null },
    attempts: { type: Number, default: 0 },
    lastAttemptAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);
notificationDeliverySchema.index({ eventId: 1, account: 1, channel: 1 }, { unique: true });

export default mongoose.models.NotificationDelivery ||
  mongoose.model("NotificationDelivery", notificationDeliverySchema);
