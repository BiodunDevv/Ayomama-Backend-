import mongoose from "mongoose";
import { z } from "zod";

export const objectId = z
  .string()
  .trim()
  .refine((value) => mongoose.isValidObjectId(value) && String(new mongoose.Types.ObjectId(value)) === value, {
    message: "Invalid identifier",
  });

export const phone = z
  .string()
  .trim()
  .regex(/^\+?[0-9][0-9 ()-]{6,19}$/, "Invalid phone number");

export const pagination = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export function paginationMeta({ page, limit, total }) {
  return { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) };
}
