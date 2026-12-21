import mongoose from "mongoose";

// Transactional outbox: written in the same DB transaction as the domain change, then
// published to RabbitMQ by the relay. Guarantees "state changed => event eventually sent".
const outboxEventSchema = new mongoose.Schema(
  {
    type: { type: String, required: true }, // routing key, e.g. "notification.requested"
    payload: { type: mongoose.Schema.Types.Mixed, default: {} },
    priority: { type: Number, default: 0, min: 0, max: 9 },
    dedupeKey: { type: String, default: null }, // optional natural idempotency key
    status: { type: String, enum: ["pending", "published", "failed"], default: "pending", index: true },
    attempts: { type: Number, default: 0 },
    availableAt: { type: Date, default: Date.now },
    lockedUntil: { type: Date, default: null },
    publishedAt: { type: Date, default: null },
    lastError: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false },
);

outboxEventSchema.index({ status: 1, availableAt: 1 });
outboxEventSchema.index({ dedupeKey: 1 }, { unique: true, partialFilterExpression: { dedupeKey: { $type: "string" } } });
// Published rows are kept for 7 days for diagnostics, then removed.
outboxEventSchema.index({ publishedAt: 1 }, { expireAfterSeconds: 7 * 24 * 3600, partialFilterExpression: { status: "published" } });

export default mongoose.models.OutboxEvent || mongoose.model("OutboxEvent", outboxEventSchema);
