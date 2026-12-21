import dotenv from "dotenv";

dotenv.config();

const required = ["MONGO_URI", "JWT_SECRET", "BREVO_FROM_EMAIL", "BREVO_FROM_NAME", "BREVO_FROM_API_KEY"];

for (const key of required) {
  if (!process.env[key]) {
    console.warn(`[env] Missing ${key}`);
  }
}

const WEAK_SECRETS = new Set(["change-me", "change-me-refresh", "your_secret_key", "secret", ""]);
const isProduction = (process.env.NODE_ENV || "development") === "production";
const secretIsWeak = !process.env.JWT_SECRET || WEAK_SECRETS.has(process.env.JWT_SECRET) || process.env.JWT_SECRET.length < 32;

if (secretIsWeak) {
  const message = "[env] JWT_SECRET is missing or weak (use a random value of 32+ characters).";
  if (isProduction) {
    throw new Error(message);
  }
  console.warn(message);
}

export const env = {
  nodeEnv: process.env.NODE_ENV || "development",
  port: Number(process.env.PORT || 3000),
  mongoUri: process.env.MONGO_URI,
  jwtSecret: process.env.JWT_SECRET || "change-me",
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET || process.env.JWT_SECRET || "change-me-refresh",
  accessTokenTtl: process.env.JWT_ACCESS_TTL || "15m",
  refreshTokenTtl: process.env.JWT_REFRESH_TTL || "30d",
  frontendUrl: process.env.FRONTEND_URL || "http://localhost:8081",
  adminUrl: process.env.ADMIN_URL || "http://localhost:3001",
  groqApiKey: process.env.GROQ_API_KEY || "",
  brevoFromEmail: process.env.BREVO_FROM_EMAIL,
  brevoFromName: process.env.BREVO_FROM_NAME,
  brevoApiKey: process.env.BREVO_FROM_API_KEY,
  rabbitmqUrl: process.env.RABBITMQ_URL || "amqp://ayomama:ayomama-dev@127.0.0.1:5673",
  queuePrefix: process.env.QUEUE_PREFIX || "",
  twilioAccountSid: process.env.ACCOUNT_SID || "",
  twilioAuthToken: process.env.AUTH_TOKEN || "",
  publicApiUrl: (process.env.PUBLIC_API_URL || "").replace(/\/+$/, ""), // public base URL Twilio can call back
  twilioPhoneNumber: process.env.TWILIO_PHONE_NUMBER || "",
};
