import mongoose from "mongoose";

const blogPostSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, trim: true },
    excerpt: { type: String, default: "" },
    content: { type: String, default: "" },
    coverImage: { type: String, default: "" },
    category: { type: String, default: "General" },
    language: {
      type: String,
      enum: ["en", "yo", "ha", "ig"],
      default: "en",
    },
    status: {
      type: String,
      enum: ["draft", "scheduled", "published", "archived"],
      default: "draft",
    },
    authorAccount: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
    publishedAt: { type: Date, default: null },
    reads: { type: Number, default: 0 },
    scheduledFor: { type: Date, default: null },
    version: { type: Number, default: 1 }, // bumped on every content change; full history is in BlogVersion
    lastEditedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Account", default: null },
  },
  { timestamps: true, versionKey: false },
);

blogPostSchema.index({ status: 1, deletedAt: 1, publishedAt: -1 });
blogPostSchema.index({ status: 1, scheduledFor: 1 });

export default mongoose.models.BlogPost || mongoose.model("BlogPost", blogPostSchema);
