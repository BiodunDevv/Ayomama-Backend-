import mongoose from "mongoose";

// One pregnancy per row; a mother may have a current one plus historical ones.
// Dates are never invented: a missing dueDate stays null and the projection says so.
const pregnancySchema = new mongoose.Schema(
  {
    mother: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
    stage: { type: String, enum: ["pregnant", "postpartum", "ended"], default: "pregnant" },
    dueDate: { type: Date, default: null },
    lastPeriodDate: { type: Date, default: null },
    antenatalProvider: { type: String, default: "" },
    outcome: { type: String, enum: ["", "live_birth", "loss", "other"], default: "" },
    endedAt: { type: Date, default: null },
    archivedAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null },
    deleteReason: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false },
);
// At most one active (non-ended, non-archived, non-deleted) pregnancy per mother.
pregnancySchema.index({ mother: 1, createdAt: -1 }, { name: "mother_history" });
pregnancySchema.index(
  { mother: 1 },
  { name: "one_active_pregnancy_per_mother", unique: true, partialFilterExpression: { stage: { $in: ["pregnant", "postpartum"] }, archivedAt: null, deletedAt: null } },
);

export default mongoose.models.Pregnancy || mongoose.model("Pregnancy", pregnancySchema);
