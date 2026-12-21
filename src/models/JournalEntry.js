import mongoose from "mongoose";

// Private by default: only the owning mother can read these (not partner, not care team).
const journalEntrySchema = new mongoose.Schema(
  {
    mother: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
    pregnancy: { type: mongoose.Schema.Types.ObjectId, ref: "Pregnancy", default: null },
    body: { type: String, required: true, trim: true, maxlength: 5000 },
    mood: { type: String, default: "", maxlength: 30 },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null },
  },
  { timestamps: true, versionKey: false },
);
journalEntrySchema.index({ mother: 1, createdAt: -1 });

export default mongoose.models.JournalEntry || mongoose.model("JournalEntry", journalEntrySchema);
