import mongoose from "mongoose";
import { sendProblem } from "../utils/problem.js";

export function notFoundHandler(req, res) {
  return sendProblem(res, req, {
    type: "/problems/not-found",
    title: "Not Found",
    status: 404,
    detail: "The requested endpoint does not exist.",
    errors: [{ field: "path", code: "route_not_found" }],
  });
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(error, req, res, _next) {
  if (res.headersSent) return;

  if (error?.type === "entity.parse.failed") {
    return sendProblem(res, req, {
      type: "/problems/validation-error",
      title: "Malformed JSON",
      status: 400,
      detail: "The request body is not valid JSON.",
      errors: [{ field: "body", code: "invalid_json" }],
    });
  }
  if (error?.type === "entity.too.large") {
    return sendProblem(res, req, {
      type: "/problems/validation-error",
      title: "Payload Too Large",
      status: 413,
      detail: "The request body is too large.",
      errors: [{ field: "body", code: "too_large" }],
    });
  }
  if (error instanceof mongoose.Error.CastError) {
    return sendProblem(res, req, {
      type: "/problems/validation-error",
      title: "Invalid identifier",
      status: 422,
      detail: "One of the supplied identifiers is not valid.",
      errors: [{ field: error.path, code: "invalid_id" }],
    });
  }
  if (error instanceof mongoose.Error.ValidationError) {
    return sendProblem(res, req, {
      type: "/problems/validation-error",
      title: "Validation Failed",
      status: 422,
      detail: "The request could not be processed because one or more fields were invalid.",
      errors: Object.values(error.errors).map((entry) => ({ field: entry.path, code: entry.kind || "invalid" })),
    });
  }
  if (error?.code === 11000) {
    return sendProblem(res, req, {
      type: "/problems/conflict",
      title: "Conflict",
      status: 409,
      detail: "The resource already exists.",
      errors: Object.keys(error.keyPattern || {}).map((field) => ({ field, code: "duplicate" })),
    });
  }

  console.error(`[error] ${req.method} ${req.originalUrl}:`, error);
  return sendProblem(res, req, {
    type: "/problems/server-error",
    title: "Server Error",
    status: 500,
    detail: "The request could not be completed due to an unexpected server issue.",
    errors: [],
  });
}
