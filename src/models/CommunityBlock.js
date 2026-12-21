import mongoose from "mongoose";

const schema = new mongoose.Schema(
  { blocker: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true }, blocked: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true } },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
schema.index({ blocker: 1, blocked: 1 }, { unique: true, name: "one_block_per_pair" });
schema.index({ blocked: 1 });

export default mongoose.models.CommunityBlock || mongoose.model("CommunityBlock", schema);
