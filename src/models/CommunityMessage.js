import mongoose from "mongoose";

const schema = new mongoose.Schema(
  {
    thread: { type: mongoose.Schema.Types.ObjectId, ref: "CommunityThread", required: true },
    sender: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
    content: { type: String, required: true, trim: true, maxlength: 4000 },
    editedAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
    status: { type: String, enum: ["visible", "removed"], default: "visible" },
    moderation: { by: { type: mongoose.Schema.Types.ObjectId, default: null }, at: { type: Date, default: null }, note: { type: String, default: "" } },
    migratedFrom: { type: mongoose.Schema.Types.ObjectId, default: null },
  },
  { timestamps: true, versionKey: false },
);
schema.index({ thread: 1, createdAt: -1 });
schema.index({ thread: 1, migratedFrom: 1 }, { unique: true, name: "migrated_once", partialFilterExpression: { migratedFrom: { $type: "objectId" } } });

export default mongoose.models.CommunityMessage || mongoose.model("CommunityMessage", schema);
