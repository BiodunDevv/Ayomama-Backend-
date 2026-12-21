import mongoose from "mongoose";

export const REPORT_REASONS = ["spam", "harassment", "misinformation", "inappropriate", "privacy", "self_harm", "other"];
export const REPORT_TARGETS = ["post", "comment", "message"];

const schema = new mongoose.Schema(
  {
    reporter: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
    targetType: { type: String, enum: REPORT_TARGETS, required: true },
    targetId: { type: mongoose.Schema.Types.ObjectId, required: true },
    targetAuthor: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
    reason: { type: String, enum: REPORT_REASONS, required: true },
    note: { type: String, default: "", maxlength: 500 },
    status: { type: String, enum: ["open", "actioned", "dismissed"], default: "open" },
    handledBy: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null },
    handledAt: { type: Date, default: null },
    resolution: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false },
);
schema.index({ reporter: 1, targetType: 1, targetId: 1 }, { unique: true, name: "one_report_per_reporter_target" });
schema.index({ status: 1, createdAt: 1 });
schema.index({ targetType: 1, targetId: 1, status: 1 });

export default mongoose.models.CommunityReport || mongoose.model("CommunityReport", schema);
