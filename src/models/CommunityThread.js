import mongoose from "mongoose";

const threadMessageSchema = new mongoose.Schema(
  {
    senderAccount: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
    content: { type: String, required: true, trim: true, maxlength: 4000 },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true, versionKey: false },
);

const communityThreadSchema = new mongoose.Schema(
  {
    title: { type: String, default: "", trim: true, maxlength: 160 },
    participantAccounts: {
      type: [mongoose.Schema.Types.ObjectId],
      ref: "Account",
      default: [],
      validate: [(value) => value.length > 0, "At least one participant is required."],
    },
    targetHealthWorkerAccount: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null },
    latestMessageAt: { type: Date, default: Date.now },
    messages: { type: [threadMessageSchema], default: [], select: false }, // legacy embedded; migrated to CommunityMessage
    pairKey: { type: String, default: null }, // sorted `a:b` of the two participants: one thread per pair, enforced by an index
    lastMessagePreview: { type: String, default: "" },
    lastMessageSender: { type: mongoose.Schema.Types.ObjectId, default: null },
    reads: { type: [{ _id: false, account: mongoose.Schema.Types.ObjectId, at: Date }], default: [] },
    migratedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

communityThreadSchema.index({ pairKey: 1 }, { unique: true, name: "one_thread_per_pair", partialFilterExpression: { pairKey: { $type: "string" } } });
communityThreadSchema.index({ participantAccounts: 1, latestMessageAt: -1 });

export default mongoose.models.CommunityThread || mongoose.model("CommunityThread", communityThreadSchema);
