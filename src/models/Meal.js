import mongoose from "mongoose";

const mealSchema = new mongoose.Schema(
  {
    mother: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
    category: { type: String, enum: ["Breakfast", "Lunch", "Dinner", "Snack"], default: "Breakfast" },
    meal: { type: String, required: true, trim: true, maxlength: 200 },
    weight: { type: String, default: "", maxlength: 30 },
    macroA: { type: String, default: "", maxlength: 40 },
    macroB: { type: String, default: "", maxlength: 40 },
    macroC: { type: String, default: "", maxlength: 40 },
    author: { type: String, enum: ["self", "clinician"], default: "self" },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);
mealSchema.index({ mother: 1, createdAt: -1 });

export default mongoose.models.Meal || mongoose.model("Meal", mealSchema);
