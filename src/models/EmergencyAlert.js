import mongoose from "mongoose";

// `queued` is NOT `delivered`. Per-recipient, per-channel status only moves to `delivered`
// when a provider confirms it. Content is a request for help + optional location; no medical detail.
const recipientChannelSchema = new mongoose.Schema(
  {
    channel: { type: String, enum: ["sms", "email", "push"], required: true },
    status: { type: String, enum: ["queued", "accepted", "delivered", "failed", "unknown", "skipped"], default: "queued" },
    reason: { type: String, default: "" },
    providerRef: { type: String, default: "" },
    attempts: { type: Number, default: 0 },
    updatedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const recipientSchema = new mongoose.Schema(
  {
    contact: { type: mongoose.Schema.Types.ObjectId, ref: "EmergencyContact", required: true },
    nameSnapshot: { type: String, default: "" },
    channels: { type: [recipientChannelSchema], default: [] },
  },
  { _id: true },
);

const emergencyAlertSchema = new mongoose.Schema(
  {
    sender: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true, index: true },
    idempotencyKey: { type: String, required: true },
    message: { type: String, default: "" },
    location: {
      latitude: { type: Number, default: null, min: -90, max: 90 },
      longitude: { type: Number, default: null, min: -180, max: 180 },
      accuracyMeters: { type: Number, default: null },
    },
    status: { type: String, enum: ["queued", "in_progress", "completed", "partial_failure", "failed", "cancelled"], default: "queued" },
    recipients: { type: [recipientSchema], default: [] },
    settledAt: { type: Date, default: null },
    confirmedAt: { type: Date, required: true }, // explicit user confirmation timestamp
  },
  { timestamps: true, versionKey: false },
);
emergencyAlertSchema.index({ "recipients.channels.providerRef": 1 }, { name: "by_provider_ref", sparse: true });
emergencyAlertSchema.index({ sender: 1, idempotencyKey: 1 }, { unique: true });

export default mongoose.models.EmergencyAlert || mongoose.model("EmergencyAlert", emergencyAlertSchema);
