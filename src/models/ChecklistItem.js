import mongoose from "mongoose";

// A mother's daily to-do. Completion is stored per calendar day (ChecklistLog) so history
// survives and "daily reset" needs no write.
const checklistItemSchema = new mongoose.Schema(
  {
    mother: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
    key: { type: String, required: true }, // stable slug: default items use e.g. "water"; custom items a generated key
    label: { type: String, required: true, trim: true, maxlength: 140 },
    iconKey: { type: String, default: "" },
    order: { type: Number, default: 0 },
    isDefault: { type: Boolean, default: false },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);
checklistItemSchema.index({ mother: 1, key: 1 }, { name: "unique_item_key_per_mother", unique: true });

export const ChecklistLog = mongoose.models.ChecklistLog || mongoose.model(
  "ChecklistLog",
  new mongoose.Schema(
    {
      mother: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
      item: { type: mongoose.Schema.Types.ObjectId, ref: "ChecklistItem", required: true },
      date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // mother-local day
      completed: { type: Boolean, default: true },
      completedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null },
    },
    { timestamps: true, versionKey: false },
  ).index({ item: 1, date: 1 }, { name: "one_log_per_item_day", unique: true })
   .index({ mother: 1, date: 1 }, { name: "mother_day" }),
);

export default mongoose.models.ChecklistItem || mongoose.model("ChecklistItem", checklistItemSchema);
