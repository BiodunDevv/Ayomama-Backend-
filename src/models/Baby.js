import mongoose from "mongoose";

// Twins share pregnancy and have separate Baby rows. Names are optional before birth;
// a nickname is NEVER copied into legalName.
const babySchema = new mongoose.Schema(
  {
    pregnancy: { type: mongoose.Schema.Types.ObjectId, ref: "Pregnancy", required: true, index: true },
    mother: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true, index: true },
    legalName: { type: String, default: "" },
    preferredName: { type: String, default: "" },
    gender: { type: String, enum: ["", "female", "male", "other", "unknown"], default: "" },
    status: { type: String, enum: ["expected", "born", "stillborn", "deceased"], default: "expected" },
    birthDate: { type: Date, default: null },
    birthWeightGrams: { type: Number, default: null, min: 0, max: 10000 },
    birthHospital: { type: String, default: "" },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null },
    deleteReason: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false },
);

export default mongoose.models.Baby || mongoose.model("Baby", babySchema);
