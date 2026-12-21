import crypto from "node:crypto";
import { defineConfig } from "@playwright/test";

// One throw-away database per run, on the local Docker MongoDB only.
// The config is loaded again inside each worker, so values are generated once and then inherited.
const suffix = process.env.E2E_SUFFIX ||= crypto.randomBytes(4).toString("hex");
const PORT = 4010;
process.env.E2E_PORT ||= String(PORT);
process.env.E2E_BASE ||= `http://127.0.0.1:${PORT}/api/v1`;
process.env.E2E_MONGO_URI ||= `mongodb://127.0.0.1:27018/ayomama_test_e2e_${suffix}?directConnection=true`;
process.env.E2E_QUEUE_PREFIX ||= `teste2e${suffix}`;
process.env.E2E_JWT_SECRET ||= crypto.randomBytes(32).toString("hex");

export default defineConfig({
  testDir: "./e2e",
  testMatch: /.*\.spec\.js/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [["list"], ["json", { outputFile: "e2e/.out/report.json" }]],
  globalSetup: "./e2e/global-setup.js",
  globalTeardown: "./e2e/global-teardown.js",
  webServer: {
    command: "node e2e/server.mjs",
    url: `http://127.0.0.1:${PORT}/api/v1/docs/openapi.json`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("E2E_")).map(([k, v]) => [k, String(v)])),
  },
  use: { baseURL: process.env.E2E_BASE },
});
