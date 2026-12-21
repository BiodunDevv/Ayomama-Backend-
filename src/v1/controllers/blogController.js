import mongoose from "mongoose";
import BlogPost from "../../models/BlogPost.js";
import BlogVersion from "../../models/BlogVersion.js";
import { sendProblem, sendSuccess } from "../../utils/problem.js";
import { notFound } from "../utils/access.js";
import { audit } from "../services/careTeam.js";
import { SLUG_RE, contentChanged, hasUnsafeMarkup, publishProblems, recordVersion, snapshotOf, uniqueSlug, validateCoverImage } from "../services/blog.js";
import { paginationMeta } from "../validation/common.js";

const RESERVED = new Set(["admin"]);
const TRANSITIONS = {
  draft: ["draft", "published", "scheduled"],
  scheduled: ["draft", "scheduled", "published"],
  published: ["published", "archived"],
  archived: ["archived", "draft", "published"],
};
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const invalid = (res, req, detail, errors) => sendProblem(res, req, { type: "/problems/validation-error", title: "Validation failed", status: 422, detail, errors });
const conflict = (res, req, detail, field, code) => sendProblem(res, req, { type: "/problems/conflict", title: "Conflict", status: 409, detail, errors: [{ field, code }] });

const card = (b) => ({ id: b._id, title: b.title, slug: b.slug, excerpt: b.excerpt, coverImage: b.coverImage, category: b.category, language: b.language, publishedAt: b.publishedAt, reads: b.reads });
const adminRow = (b) => ({ ...card(b), status: b.status, scheduledFor: b.scheduledFor, version: b.version, updatedAt: b.updatedAt, createdAt: b.createdAt, deletedAt: b.deletedAt, authorAccount: b.authorAccount, lastEditedBy: b.lastEditedBy });
const adminFull = (b) => ({ ...adminRow(b), content: b.content });

// ---------------------------------------------------------------- public
export async function listPublishedBlogs(req, res) {
  const { page, limit, category, language, query } = req.validated.query;
  const filter = { status: "published", deletedAt: null, ...(category ? { category } : {}), ...(language ? { language } : {}), ...(query ? { $or: [{ title: { $regex: escapeRegex(query), $options: "i" } }, { excerpt: { $regex: escapeRegex(query), $options: "i" } }] } : {}) };
  const [blogs, total] = await Promise.all([BlogPost.find(filter).sort({ publishedAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(), BlogPost.countDocuments(filter)]);
  return sendSuccess(res, { message: "Blogs loaded successfully.", data: blogs.map(card), meta: paginationMeta({ page, limit, total }) });
}

export async function getPublishedBlog(req, res) {
  const blog = await BlogPost.findOneAndUpdate({ slug: req.validated.params.slug, status: "published", deletedAt: null }, { $inc: { reads: 1 } }, { new: true }).lean();
  if (!blog) return notFound(res, req, "Blog not found", "slug");
  return sendSuccess(res, { message: "Blog loaded successfully.", data: { ...card(blog), content: blog.content } });
}

// ---------------------------------------------------------------- admin
export async function listAdminBlogs(req, res) {
  const { page, limit, status, query, deleted } = req.validated.query;
  const filter = { deletedAt: deleted ? { $ne: null } : null, ...(status ? { status } : {}), ...(query ? { title: { $regex: escapeRegex(query), $options: "i" } } : {}) };
  const [blogs, total] = await Promise.all([BlogPost.find(filter).sort({ updatedAt: -1 }).skip((page - 1) * limit).limit(limit).select("-content").lean(), BlogPost.countDocuments(filter)]);
  return sendSuccess(res, { message: "Admin blogs loaded successfully.", data: blogs.map(adminRow), meta: paginationMeta({ page, limit, total }) });
}

export async function getAdminBlog(req, res) {
  const blog = await BlogPost.findById(req.validated.params.id).lean();
  if (!blog) return notFound(res, req, "Blog not found");
  return sendSuccess(res, { message: "Blog loaded.", data: adminFull(blog) });
}

function checkFields(res, req, b) {
  if (b.coverImage !== undefined && validateCoverImage(b.coverImage)) { invalid(res, req, validateCoverImage(b.coverImage), [{ field: "coverImage", code: "invalid_media" }]); return false; }
  for (const f of ["title", "excerpt", "content"]) if (b[f] !== undefined && hasUnsafeMarkup(b[f])) { invalid(res, req, "Raw HTML or scripts are not allowed in blog content.", [{ field: f, code: "unsafe_markup" }]); return false; }
  if (b.slug !== undefined && (!SLUG_RE.test(b.slug) || RESERVED.has(b.slug))) { invalid(res, req, "Use lowercase letters, numbers and single dashes for the slug.", [{ field: "slug", code: "invalid_slug" }]); return false; }
  return true;
}

function applyStatus(res, req, blog, b) {
  const target = b.status ?? blog.status;
  if (!TRANSITIONS[blog.status].includes(target)) { conflict(res, req, `A ${blog.status} post cannot become ${target}.`, "status", "invalid_transition"); return false; }
  if (target === "published" || target === "scheduled") {
    const problems = publishProblems(blog);
    if (problems.length) { invalid(res, req, "This post is missing what it needs to be published.", problems); return false; }
  }
  if (target === "scheduled") {
    const at = b.scheduledFor ?? blog.scheduledFor;
    if (!at || new Date(at) <= new Date()) { invalid(res, req, "Choose a future date and time to schedule publication.", [{ field: "scheduledFor", code: "must_be_future" }]); return false; }
    blog.scheduledFor = new Date(at);
  } else if (target !== blog.status || b.status) blog.scheduledFor = null;
  if (target === "published" && !blog.publishedAt) blog.publishedAt = new Date();
  blog.status = target;
  return true;
}

export async function createAdminBlog(req, res) {
  const b = req.validated.body;
  if (!checkFields(res, req, b)) return;
  if (b.slug && (await BlogPost.exists({ slug: b.slug }))) return conflict(res, req, "This slug is already used.", "slug", "duplicate_slug");
  const blog = new BlogPost({
    title: b.title, slug: b.slug || (await uniqueSlug(b.title)), excerpt: b.excerpt || "", content: b.content || "", coverImage: b.coverImage || "", category: b.category || "General",
    language: b.language || "en", status: "draft", authorAccount: req.account._id, lastEditedBy: req.account._id,
  });
  if (b.status && b.status !== "draft" && !applyStatus(res, req, blog, b)) return;
  try { await blog.save(); } catch (error) { if (error?.code === 11000) return conflict(res, req, "This slug is already used.", "slug", "duplicate_slug"); throw error; }
  await recordVersion(blog, req.account._id, "Created");
  await audit({ actor: req.account._id, action: "blog.created", subjectType: "BlogPost", subjectId: blog._id, meta: { status: blog.status } });
  if (blog.status === "published") await audit({ actor: req.account._id, action: "blog.published", subjectType: "BlogPost", subjectId: blog._id });
  return sendSuccess(res, { status: 201, message: "Blog created successfully.", data: adminFull(blog) });
}

export async function updateAdminBlog(req, res) {
  const b = req.validated.body;
  const blog = await BlogPost.findOne({ _id: req.validated.params.id, deletedAt: null });
  if (!blog) return notFound(res, req, "Blog not found");
  if (!checkFields(res, req, b)) return;
  if (b.slug !== undefined && b.slug !== blog.slug) {
    if (blog.publishedAt) return conflict(res, req, "The address of a post that has been published can't change; readers may have saved the link.", "slug", "slug_locked");
    if (await BlogPost.exists({ slug: b.slug, _id: { $ne: blog._id } })) return conflict(res, req, "This slug is already used.", "slug", "duplicate_slug");
  }
  const before = snapshotOf(blog);
  const prevStatus = blog.status;
  for (const f of ["title", "slug", "excerpt", "content", "coverImage", "category", "language"]) if (b[f] !== undefined) blog[f] = b[f];
  if ((b.status !== undefined || b.scheduledFor !== undefined) && !applyStatus(res, req, blog, b)) return;
  const edited = contentChanged(before, snapshotOf(blog));
  if (edited) { blog.version += 1; blog.lastEditedBy = req.account._id; }
  await blog.save();
  if (edited) await recordVersion(blog, req.account._id);
  const action = blog.status !== prevStatus ? { published: "blog.published", archived: "blog.archived", scheduled: "blog.scheduled", draft: "blog.unpublished" }[blog.status] : "blog.updated";
  await audit({ actor: req.account._id, action, subjectType: "BlogPost", subjectId: blog._id, meta: { from: prevStatus, to: blog.status, version: blog.version } });
  return sendSuccess(res, { message: "Blog updated successfully.", data: adminFull(blog) });
}

/** Only drafts and archived posts can be removed: take a post down (archive) before deleting it. */
export async function deleteAdminBlog(req, res) {
  const blog = await BlogPost.findOne({ _id: req.validated.params.id, deletedAt: null });
  if (!blog) return notFound(res, req, "Blog not found");
  if (blog.status === "published" || blog.status === "scheduled") return conflict(res, req, "Archive or unschedule this post before deleting it.", "status", "archive_first");
  blog.deletedAt = new Date(); blog.deletedBy = req.account._id;
  await blog.save();
  await audit({ actor: req.account._id, action: "blog.deleted", subjectType: "BlogPost", subjectId: blog._id });
  return sendSuccess(res, { message: "Blog deleted. It can be restored.", data: { id: blog._id } });
}

export async function restoreAdminBlog(req, res) {
  const blog = await BlogPost.findOneAndUpdate({ _id: req.validated.params.id, deletedAt: { $ne: null } }, { $set: { deletedAt: null, deletedBy: null } }, { new: true });
  if (!blog) return notFound(res, req, "Deleted blog not found");
  await audit({ actor: req.account._id, action: "blog.restored", subjectType: "BlogPost", subjectId: blog._id });
  return sendSuccess(res, { message: "Blog restored.", data: adminRow(blog) });
}

export async function listBlogVersions(req, res) {
  if (!(await BlogPost.exists({ _id: req.validated.params.id }))) return notFound(res, req, "Blog not found");
  const versions = await BlogVersion.find({ blog: req.validated.params.id }).sort({ version: -1 }).select("-snapshot.content").lean();
  return sendSuccess(res, { message: "Versions loaded.", data: versions.map((v) => ({ version: v.version, title: v.snapshot.title, editedBy: v.editedBy, note: v.note, createdAt: v.createdAt })) });
}

export async function getBlogVersion(req, res) {
  const v = await BlogVersion.findOne({ blog: req.validated.params.id, version: req.validated.params.version }).lean();
  if (!v) return notFound(res, req, "Version not found", "version");
  return sendSuccess(res, { message: "Version loaded.", data: { version: v.version, ...v.snapshot, editedBy: v.editedBy, note: v.note, createdAt: v.createdAt } });
}

/** Restoring copies an old version forward as a NEW version; history is never rewritten. */
export async function restoreBlogVersion(req, res) {
  const blog = await BlogPost.findOne({ _id: req.validated.params.id, deletedAt: null });
  if (!blog) return notFound(res, req, "Blog not found");
  const v = await BlogVersion.findOne({ blog: blog._id, version: req.validated.params.version }).lean();
  if (!v) return notFound(res, req, "Version not found", "version");
  const snap = { ...v.snapshot, slug: blog.publishedAt ? blog.slug : v.snapshot.slug }; // a live address never changes
  if (!blog.publishedAt && snap.slug !== blog.slug && (await BlogPost.exists({ slug: snap.slug, _id: { $ne: blog._id } }))) snap.slug = blog.slug;
  Object.assign(blog, snap);
  blog.version += 1; blog.lastEditedBy = req.account._id;
  await blog.save();
  await recordVersion(blog, req.account._id, `Restored from v${v.version}`);
  await audit({ actor: req.account._id, action: "blog.version_restored", subjectType: "BlogPost", subjectId: blog._id, meta: { restoredFrom: v.version, version: blog.version } });
  return sendSuccess(res, { message: `Restored version ${v.version} as version ${blog.version}.`, data: adminFull(blog) });
}

export { mongoose };
