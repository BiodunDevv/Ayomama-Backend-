import mongoose from "mongoose";

// One measurement event. Every field is optional but at least one must be present; nothing is
// ever defaulted. Units are fixed: mmHg, kg, °C, g/dl.
const vitalSchema = new mongoose.Schema(
  {
    mother: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
    pregnancy: { type: mongoose.Schema.Types.ObjectId, ref: "Pregnancy", default: null },
    measuredAt: { type: Date, required: true, default: Date.now },
    systolic: { type: Number, default: null, min: 50, max: 260 },
    diastolic: { type: Number, default: null, min: 30, max: 180 },
    weightKg: { type: Number, default: null, min: 20, max: 300 },
    temperatureC: { type: Number, default: null, min: 30, max: 43 },
    hemoglobinGdl: { type: Number, default: null, min: 2, max: 25 },
    source: { type: String, enum: ["self", "clinic", "worker"], default: "self" },
    note: { type: String, default: "", maxlength: 500 },
    correctedFrom: { type: mongoose.Schema.Types.Mixed, default: null }, // previous values after an edit
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);
vitalSchema.index({ mother: 1, measuredAt: -1 });

export default mongoose.models.Vital || mongoose.model("Vital", vitalSchema);
