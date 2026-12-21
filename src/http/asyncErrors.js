// Express 4 does not forward rejected promises from async handlers to the error
// middleware, which crashes the process (unhandled rejection) on any thrown error.
// This patches Layer#handle_request once so every async route/middleware is safe.
import Layer from "express/lib/router/layer.js";

let patched = false;

export function enableAsyncErrors() {
  if (patched) return;
  patched = true;

  Layer.prototype.handle_request = function handleRequest(req, res, next) {
    const fn = this.handle;
    if (fn.length > 3) return next(); // error-handling middleware: not called here
    try {
      const result = fn(req, res, next);
      if (result && typeof result.catch === "function") result.catch(next);
    } catch (error) {
      next(error);
    }
  };
}
