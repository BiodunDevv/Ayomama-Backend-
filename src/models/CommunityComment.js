import mongoose from "mongoose";

// Comments are one level deep: a reply's parent is always a top-level comment.
const schema = new mongoose.Schema(
  {
    post: { type: mongoose.Schema.Types.ObjectId, ref: "CommunityPost", required: true },
    parent: { type: mongoose.Schema.Types.ObjectId, ref: "CommunityComment", default: null },
    author: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
    content: { type: String, required: true, trim: true, maxlength: 1500 },
    status: { type: String, enum: ["visible", "under_review", "removed"], default: "visible" },
    reportCount: { type: Number, default: 0 },
    editedAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null },
    moderation: { by: { type: mongoose.Schema.Types.ObjectId, default: null }, at: { type: Date, default: null }, note: { type: String, default: "" } },
  },
  { timestamps: true, versionKey: false },
);
schema.index({ post: 1, parent: 1, status: 1, deletedAt: 1, createdAt: 1 });

export default mongoose.models.CommunityComment || mongoose.model("CommunityComment", schema);
