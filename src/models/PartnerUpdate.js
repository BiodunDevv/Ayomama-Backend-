import mongoose from "mongoose";

// A partner's check-in / suggestion to the inviting mother. A suggestion never edits her
// records; it only changes anything after she accepts it.
const partnerUpdateSchema = new mongoose.Schema(
  {
    sender: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true, index: true },
    mother: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true, index: true },
    pregnancy: { type: mongoose.Schema.Types.ObjectId, ref: "Pregnancy", default: null },
    type: { type: String, enum: ["support", "appointment_suggestion", "checklist_suggestion"], default: "support" },
    message: { type: String, required: true, trim: true, maxlength: 1000 },
    suggestion: { type: mongoose.Schema.Types.Mixed, default: null },
    status: { type: String, enum: ["draft", "sent", "accepted", "rejected"], default: "sent" },
    idempotencyKey: { type: String, default: null },
    respondedAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null },
  },
  { timestamps: true, versionKey: false },
);
partnerUpdateSchema.index({ sender: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } });

export default mongoose.models.PartnerUpdate || mongoose.model("PartnerUpdate", partnerUpdateSchema);
