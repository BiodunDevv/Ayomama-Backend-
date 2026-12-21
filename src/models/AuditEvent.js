import mongoose from "mongoose";

// Append-only. Records WHO touched WHAT, never the sensitive content itself.
const auditEventSchema = new mongoose.Schema(
  {
    actor: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null, index: true },
    action: { type: String, required: true, index: true }, // e.g. "care_grant.approved", "patient.read"
    subjectType: { type: String, required: true },
    subjectId: { type: mongoose.Schema.Types.ObjectId, default: null },
    onBehalfOf: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null, index: true }, // the mother
    meta: { type: mongoose.Schema.Types.Mixed, default: {} },
    ip: { type: String, default: "" },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
auditEventSchema.index({ subjectType: 1, subjectId: 1, createdAt: -1 });

export default mongoose.models.AuditEvent || mongoose.model("AuditEvent", auditEventSchema);
