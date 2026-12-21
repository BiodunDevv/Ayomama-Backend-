import BlogPost from "../../models/BlogPost.js";
import BlogVersion from "../../models/BlogVersion.js";

export const slugify = (value) => String(value || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CONTENT_FIELDS = ["title", "slug", "excerpt", "content", "coverImage", "category", "language"];

/** First free slug: "my-post", "my-post-2", ... */
export async function uniqueSlug(base, excludeId = null) {
  const root = slugify(base) || "post";
  for (let i = 1; i < 200; i += 1) {
    const candidate = i === 1 ? root : `${root}-${i}`;
    if (!(await BlogPost.exists({ slug: candidate, ...(excludeId ? { _id: { $ne: excludeId } } : {}) }))) return candidate;
  }
  return `${root}-${Date.now()}`;
}

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[?::1\]?$)/i;
/** Cover images must be https images on a public host. Returns an error string or "". */
export function validateCoverImage(url) {
  if (!url) return "";
  let u;
  try { u = new URL(url); } catch { return "Cover image must be a valid URL."; }
  if (u.protocol !== "https:") return "Cover image must use https.";
  if (PRIVATE_HOST.test(u.hostname) || !u.hostname.includes(".")) return "Cover image must be hosted on a public site.";
  if (url.length > 2048) return "Cover image URL is too long.";
  if (!/\.(jpe?g|png|webp|gif|avif)$/i.test(u.pathname)) return "Cover image must be a .jpg, .png, .webp, .gif or .avif file.";
  return "";
}

/** Raw HTML/script is not part of blog content (the app renders text); refuse rather than silently rewrite. */
export function hasUnsafeMarkup(text) {
  return /<\s*(script|iframe|object|embed|style)\b|javascript:|\bon[a-z]+\s*=/i.test(text || "");
}

/** What a post needs before readers can see it. */
export function publishProblems(blog) {
  const out = [];
  if (!blog.title?.trim()) out.push({ field: "title", code: "required" });
  if (!blog.excerpt?.trim()) out.push({ field: "excerpt", code: "required" });
  if (!blog.content?.trim()) out.push({ field: "content", code: "required" });
  if (validateCoverImage(blog.coverImage)) out.push({ field: "coverImage", code: "invalid" });
  return out;
}

export const snapshotOf = (blog) => Object.fromEntries(CONTENT_FIELDS.map((f) => [f, blog[f] ?? ""]));
export const contentChanged = (before, after) => CONTENT_FIELDS.some((f) => String(before[f] ?? "") !== String(after[f] ?? ""));

export async function recordVersion(blog, editor, note = "") {
  await BlogVersion.updateOne({ blog: blog._id, version: blog.version }, { $setOnInsert: { blog: blog._id, version: blog.version, snapshot: snapshotOf(blog), editedBy: editor, note } }, { upsert: true });
}

/** Publishes every scheduled post that is due. Atomic per post, so several workers are safe. */
export async function publishDueBlogs(now = new Date()) {
  let n = 0;
  for (;;) {
    const blog = await BlogPost.findOneAndUpdate({ status: "scheduled", deletedAt: null, scheduledFor: { $lte: now } }, { $set: { status: "published", publishedAt: now } }, { new: true });
    if (!blog) break;
    const { default: AuditEvent } = await import("../../models/AuditEvent.js");
    await AuditEvent.create({ actor: null, action: "blog.published", subjectType: "BlogPost", subjectId: blog._id, meta: { via: "schedule" } });
    n += 1;
  }
  return n;
}
