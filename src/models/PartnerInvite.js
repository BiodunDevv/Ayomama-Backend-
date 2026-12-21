import mongoose from "mongoose";

const partnerInviteSchema = new mongoose.Schema({
  inviterAccount: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
  invitedEmail: { type: String, default: "" },
  inviteType: { type: String, enum: ["partner"], default: "partner" },
  token: { type: String, trim: true, uppercase: true, unique: true, sparse: true },
  inviteCode: { type: String, trim: true, uppercase: true, unique: true, sparse: true },
  tokenHash: { type: String, required: true, unique: true },
  expiresAt: { type: Date, default: () => Date.now() + 7 * 24 * 60 * 60 * 1000 },
  usedAt: { type: Date, default: null },
  revokedAt: { type: Date, default: null },
  codeHint: { type: String, default: "" }, // last 4 characters, so the owner can recognise an invite; the code itself is stored only as a hash
  acceptedByAccount: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null },
}, { timestamps: true, versionKey: false });

// Keep used/expired invites 90 days for the owner's history, then delete.
partnerInviteSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });
partnerInviteSchema.index({ inviterAccount: 1, createdAt: -1 });

export default mongoose.models.PartnerInvite || mongoose.model("PartnerInvite", partnerInviteSchema);
