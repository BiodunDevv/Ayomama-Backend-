import mongoose from "mongoose";

const chatMessageV1Schema = new mongoose.Schema(
  {
    account: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true, index: true },
    conversationKey: { type: String, default: "primary", index: true },
    role: {
      type: String,
      enum: ["user", "assistant", "system"],
      required: true,
    },
    content: { type: String, required: true },
    meta: { safety: { type: String, enum: ["emergency", "self_harm", null], default: null } },
  },
  { timestamps: true, versionKey: false },
);

chatMessageV1Schema.index({ account: 1, conversationKey: 1, createdAt: -1 });

export default mongoose.models.ChatMessageV1 ||
  mongoose.model("ChatMessageV1", chatMessageV1Schema);
