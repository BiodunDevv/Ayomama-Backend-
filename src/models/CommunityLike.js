import mongoose from "mongoose";

const schema = new mongoose.Schema(
  { post: { type: mongoose.Schema.Types.ObjectId, ref: "CommunityPost", required: true }, account: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true } },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
schema.index({ post: 1, account: 1 }, { unique: true, name: "one_like_per_account" });

export default mongoose.models.CommunityLike || mongoose.model("CommunityLike", schema);
