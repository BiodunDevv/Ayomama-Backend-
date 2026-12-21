import mongoose from "mongoose";

// Consumer-side idempotency: (consumer, messageId) is processed at most once to completion.
const processedMessageSchema = new mongoose.Schema(
  {
    consumer: { type: String, required: true },
    messageId: { type: String, required: true },
    processedAt: { type: Date, default: Date.now, expires: 30 * 24 * 3600 },
  },
  { versionKey: false },
);
processedMessageSchema.index({ consumer: 1, messageId: 1 }, { unique: true });

export default mongoose.models.ProcessedMessage || mongoose.model("ProcessedMessage", processedMessageSchema);
