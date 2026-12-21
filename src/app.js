import express from "express";
import cookieParser from "cookie-parser";
import { enableAsyncErrors } from "./http/asyncErrors.js";
import { errorHandler, notFoundHandler } from "./http/errorHandlers.js";
import { renderProblemPage } from "./http/problemPage.js";
import { env } from "./config/env.js";

// Must run before any router is created.
enableAsyncErrors();

const { default: v1Routes } = await import("./v1/routes/index.js");
const { default: docsRoutes } = await import("./v1/routes/docsRoutes.js");

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

app.use((req, res, next) => {
  const allowedOrigins = [env.frontendUrl, env.adminUrl];
  const origin = req.headers.origin;
  if (origin && allowedOrigins.includes(origin)) {
    res.header("Access-Control-Allow-Origin", origin);
    res.header("Vary", "Origin");
    res.header("Access-Control-Allow-Credentials", "true");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization, Idempotency-Key");
    res.header("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.use(express.json({ limit: "1mb" }));
// Twilio posts form-encoded delivery receipts; the signature is verified in the handler.
{
  const { twilioSmsStatus } = await import("./v1/controllers/webhookController.js");
  app.post("/webhooks/twilio/sms-status", express.urlencoded({ extended: false, limit: "20kb" }), twilioSmsStatus);
}
app.use(cookieParser());

app.get("/", (_req, res) => res.send({ message: "This is ayomama backend" }));
app.get("/health", (_req, res) => res.json({ status: "ok", uptime: process.uptime() }));
app.get("/problems/:problemType", renderProblemPage);

app.use("/api/v1/docs", docsRoutes);
app.use("/api/v1", v1Routes);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
