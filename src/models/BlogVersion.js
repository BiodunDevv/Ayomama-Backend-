import mongoose from "mongoose";

// Immutable snapshot of a post each time its content changes.
const schema = new mongoose.Schema(
  {
    blog: { type: mongoose.Schema.Types.ObjectId, ref: "BlogPost", required: true },
    version: { type: Number, required: true },
    snapshot: {
      title: String, slug: String, excerpt: String, content: String, coverImage: String, category: String, language: String,
    },
    editedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
    note: { type: String, default: "" },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
schema.index({ blog: 1, version: 1 }, { unique: true, name: "one_snapshot_per_version" });

export default mongoose.models.BlogVersion || mongoose.model("BlogVersion", schema);
