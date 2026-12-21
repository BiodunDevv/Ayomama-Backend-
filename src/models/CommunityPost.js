import mongoose from "mongoose";

const replySchema = new mongoose.Schema(
  {
    authorAccount: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
    content: { type: String, required: true, trim: true, maxlength: 1500 },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true, versionKey: false },
);

const commentSchema = new mongoose.Schema(
  {
    authorAccount: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
    content: { type: String, required: true, trim: true, maxlength: 1500 },
    replies: { type: [replySchema], default: [] },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true, versionKey: false },
);

const communityPostSchema = new mongoose.Schema(
  {
    authorAccount: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
    content: { type: String, required: true, trim: true, maxlength: 4000 },
    // legacy embedded data: read only by the migration script, never written any more
    likes: { type: [mongoose.Schema.Types.ObjectId], ref: "Account", default: [], select: false },
    comments: { type: [commentSchema], default: [], select: false },
    status: { type: String, enum: ["visible", "under_review", "removed"], default: "visible" },
    likeCount: { type: Number, default: 0 },
    commentCount: { type: Number, default: 0 },
    reportCount: { type: Number, default: 0 },
    editedAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null },
    moderation: { by: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null }, at: { type: Date, default: null }, note: { type: String, default: "" } },
    migratedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

communityPostSchema.index({ status: 1, deletedAt: 1, createdAt: -1 });
communityPostSchema.index({ authorAccount: 1, createdAt: -1 });

export default mongoose.models.CommunityPost || mongoose.model("CommunityPost", communityPostSchema);
