import mongoose from "mongoose";

// Reminder text is whatever the mother (or her clinician) typed. The backend never
// supplies drug names or dosages.
const medicationReminderSchema = new mongoose.Schema(
  {
    mother: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true, index: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    dosage: { type: String, default: "", trim: true, maxlength: 120 },
    timeLabel: { type: String, default: "", trim: true, maxlength: 20 }, // as displayed, e.g. "09:30am"
    timeOfDay: { type: String, default: "", match: /^(|([01]\d|2[0-3]):[0-5]\d)$/ }, // "HH:mm" for scheduling
    timeZone: { type: String, default: "Africa/Lagos" },
    startDate: { type: Date, default: null },
    endDate: { type: Date, default: null },
    enabled: { type: Boolean, default: true },
    nextDoseAt: { type: Date, default: null, index: true }, // maintained by the scheduler; null = needs (re)scheduling or finished
    scheduledAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

// Any change to what decides WHEN a reminder fires invalidates its schedule; the scheduler recomputes it within a minute.
const TRACKED = ["title", "timeOfDay", "timeZone", "startDate", "endDate", "enabled", "deletedAt"];
medicationReminderSchema.pre("save", function resetOnSave(next) {
  if (!this.isNew && TRACKED.some((f) => this.isModified(f))) { this.nextDoseAt = null; this.scheduledAt = null; }
  next();
});
function resetOnUpdate(next) {
  const u = this.getUpdate() || {};
  const touched = { ...(u.$set || {}), ...Object.fromEntries(Object.entries(u).filter(([k]) => !k.startsWith("$"))) };
  if (TRACKED.some((f) => f in touched)) this.set({ nextDoseAt: null, scheduledAt: null });
  next();
}
for (const hook of ["updateOne", "updateMany", "findOneAndUpdate"]) medicationReminderSchema.pre(hook, resetOnUpdate);

export default mongoose.models.MedicationReminder || mongoose.model("MedicationReminder", medicationReminderSchema);
