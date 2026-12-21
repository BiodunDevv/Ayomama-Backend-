import { z } from "zod";
import { objectId, pagination } from "./common.js";

const lang = z.enum(["en", "yo", "ha", "ig"]);
const iso = z.string().datetime();
const fields = {
  title: z.string().trim().min(1).max(200), slug: z.string().trim().max(80), excerpt: z.string().trim().max(500), content: z.string().max(100_000),
  coverImage: z.string().trim().max(2048), category: z.string().trim().min(1).max(60), language: lang,
};
const id = z.object({ id: objectId });

export const listPublicSchema = z.object({ query: pagination.extend({ category: z.string().trim().max(60).optional(), language: lang.optional(), query: z.string().trim().min(1).max(80).optional() }) });
export const slugSchema = z.object({ params: z.object({ slug: z.string().trim().min(1).max(80) }) });
export const listAdminSchema = z.object({ query: pagination.extend({ status: z.enum(["draft", "scheduled", "published", "archived"]).optional(), query: z.string().trim().min(1).max(80).optional(), deleted: z.enum(["true", "false"]).transform((v) => v === "true").optional() }) });
export const createBlogSchema = z.object({ body: z.object(fields).partial().required({ title: true }).extend({ status: z.enum(["draft", "scheduled", "published"]).optional(), scheduledFor: iso.optional() }) });
export const patchBlogSchema = z.object({
  params: id,
  body: z.object(fields).partial().extend({ status: z.enum(["draft", "scheduled", "published", "archived"]).optional(), scheduledFor: iso.nullable().optional() }).refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }),
});
export const blogIdSchema = z.object({ params: id });
export const versionSchema = z.object({ params: z.object({ id: objectId, version: z.coerce.number().int().min(1) }) });
