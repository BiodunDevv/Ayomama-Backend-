import mongoose from "mongoose";

// Each ACTIVE contact needs at least one reachable, consented channel (enforced in the service layer).
const emergencyContactSchema = new mongoose.Schema(
  {
    owner: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    relationship: { type: String, default: "", trim: true, maxlength: 60 },
    phone: { type: String, default: "" }, // E.164
    email: { type: String, default: "", lowercase: true, trim: true },
    linkedAccount: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null }, // push via app account
    preferredChannel: { type: String, enum: ["sms", "email", "push", "any"], default: "any" },
    consentedAt: { type: Date, default: null }, // contact agreed to be notified
    verifiedAt: { type: Date, default: null },
    order: { type: Number, default: 0 },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null },
    deleteReason: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false },
);

emergencyContactSchema.index({ owner: 1, phone: 1 }, { unique: true, name: "unique_live_contact_phone", partialFilterExpression: { deletedAt: null, phone: { $gt: "" } } });

export default mongoose.models.EmergencyContact || mongoose.model("EmergencyContact", emergencyContactSchema);
