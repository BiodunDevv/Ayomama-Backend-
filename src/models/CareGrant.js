import mongoose from "mongoose";

export const CARE_SCOPES = ["profile", "pregnancy", "vitals", "visits", "observations_write"];

// A mother-approved link between a worker and ONE pregnancy. Authorization re-checks this
// on every request (status active, not expired, not revoked), never just at token issue.
const careGrantSchema = new mongoose.Schema(
  {
    mother: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true, index: true },
    pregnancy: { type: mongoose.Schema.Types.ObjectId, ref: "Pregnancy", required: true },
    worker: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null, index: true },
    // Offer side: mother shows a short-lived code; the worker redeems it. The code is stored hashed.
    codeHash: { type: String, default: null },
    codeExpiresAt: { type: Date, default: null },
    origin: { type: String, enum: ["mother_code", "worker_request"], required: true },
    status: { type: String, enum: ["offered", "pending", "active", "declined", "expired", "revoked"], required: true },
    isLead: { type: Boolean, default: false },
    requestedScopes: { type: [String], enum: CARE_SCOPES, default: [] },
    grantedScopes: { type: [String], enum: CARE_SCOPES, default: [] },
    expiresAt: { type: Date, default: null },
    grantedAt: { type: Date, default: null },
    grantedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null },
    revokedAt: { type: Date, default: null },
    revokedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null },
    workerPatient: { type: mongoose.Schema.Types.ObjectId, ref: "Patient", default: null }, // worker's own record to link on approval
    facilitySnapshot: { name: String, code: String, occupation: String, fullName: String },
  },
  { timestamps: true, versionKey: false },
);
careGrantSchema.index({ codeHash: 1 }, { name: "unique_care_code", unique: true, partialFilterExpression: { codeHash: { $type: "string" } } });
// One live grant per (pregnancy, worker); one lead per pregnancy.
careGrantSchema.index({ pregnancy: 1, worker: 1 }, { name: "one_live_grant_per_worker", unique: true, partialFilterExpression: { status: { $in: ["pending", "active"] }, worker: { $type: "objectId" } } });
careGrantSchema.index({ pregnancy: 1 }, { name: "one_lead_per_pregnancy", unique: true, partialFilterExpression: { status: "active", isLead: true } });

export default mongoose.models.CareGrant || mongoose.model("CareGrant", careGrantSchema);
