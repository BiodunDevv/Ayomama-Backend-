import crypto from "crypto";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";

export function hashValue(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

/** Cryptographically random numeric code (was Math.random). Length is configurable; the app's input boxes are 4 today. */
export function generateOtp(length = Number(process.env.OTP_LENGTH) || 4) {
  return String(crypto.randomInt(0, 10 ** length)).padStart(length, "0");
}

/** Keyed hash bound to the email, so a leaked database can't be reversed with a 10,000-entry table. */
export function hashOtp(email, otp) {
  return crypto.createHmac("sha256", env.jwtSecret).update(`${String(email).toLowerCase()}:${otp}`).digest("hex");
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function randomCode(length, alphabet) {
  return Array.from({ length }, () => alphabet[crypto.randomInt(alphabet.length)]).join("");
}

export function signAccessToken(payload) {
  return jwt.sign(payload, env.jwtSecret, { expiresIn: env.accessTokenTtl });
}

export function signRefreshToken(payload) {
  return jwt.sign({ ...payload, jti: crypto.randomUUID() }, env.jwtRefreshSecret, { expiresIn: env.refreshTokenTtl });
}

export function verifyAccessToken(token) {
  return jwt.verify(token, env.jwtSecret);
}

export function verifyRefreshToken(token) {
  return jwt.verify(token, env.jwtRefreshSecret);
}
