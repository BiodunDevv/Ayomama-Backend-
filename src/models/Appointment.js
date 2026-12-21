import mongoose from "mongoose";

// The MOTHER's appointment. A health worker's clinical visit is a separate record (CHWVisit).
const appointmentSchema = new mongoose.Schema(
  {
    account: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true, index: true }, // creator
    ownerMotherAccount: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true, index: true },
    pregnancy: { type: mongoose.Schema.Types.ObjectId, ref: "Pregnancy", default: null },
    serviceType: { type: String, default: "Antenatal Visit" },
    hospitalName: { type: String, default: "" },
    healthcareProvider: { type: String, default: "" },
    scheduledFor: { type: Date, required: true },
    durationMinutes: { type: Number, default: 30 },
    notes: { type: String, default: "" },
    checklist: { type: [String], default: [] },
    status: { type: String, enum: ["scheduled", "completed", "cancelled"], default: "scheduled" },
    completedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, default: "" },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);
appointmentSchema.index({ ownerMotherAccount: 1, scheduledFor: 1 });

export default mongoose.models.Appointment || mongoose.model("Appointment", appointmentSchema);
