import RateLimit from "../models/RateLimit.js";
import { sendProblem } from "../utils/problem.js";

/** Fixed-window counter. Returns {allowed, retryAfter}. Fails open if the database is unavailable (availability over blocking). */
export async function hit(key, limit, windowSec) {
  const windowId = Math.floor(Date.now() / (windowSec * 1000));
  const expiresAt = new Date((windowId + 1) * windowSec * 1000);
  try {
    const doc = await RateLimit.findOneAndUpdate({ key: `${key}:${windowId}` }, { $inc: { count: 1 }, $setOnInsert: { expiresAt } }, { upsert: true, new: true });
    return { allowed: doc.count <= limit, retryAfter: Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000)), count: doc.count };
  } catch (error) {
    if (error?.code === 11000) return hit(key, limit, windowSec); // two first-hits raced on the upsert
    return { allowed: true, retryAfter: 0, count: 0 };
  }
}

export const clientIp = (req) => req.ip || req.socket?.remoteAddress || "unknown";

/**
 * rateLimit("login", { limit: 20, windowSec: 900, by: (req) => ip })
 * `by` may return a string or an array of strings; every one is counted and any one over its limit blocks.
 */
export function rateLimit(name, { limit, windowSec, by = clientIp, detail = "Too many attempts. Please wait and try again." }) {
  const middleware = async (req, res, next) => {
    const keys = [].concat(by(req)).filter(Boolean);
    for (const k of keys) {
      // eslint-disable-next-line no-await-in-loop
      const r = await hit(`${name}:${k}`, limit, windowSec);
      if (!r.allowed) {
        res.setHeader("Retry-After", String(r.retryAfter));
        return sendProblem(res, req, { type: "/problems/too-many-requests", title: "Too many requests", status: 429, detail, errors: [{ field: "request", code: "rate_limited" }] });
      }
    }
    return next();
  };
  middleware.limiter = { name, limit, windowSec };
  return middleware;
}
