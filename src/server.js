import http from "http";
import app from "./app.js";
import connectDB from "./utils/db.js";
import { env } from "./config/env.js";
import { setSocketServer } from "./realtime/socketServer.js";
import { verifyAccessToken } from "./utils/authTokens.js";
import Account from "./models/Account.js";

// NOTE: the legacy node-cron reminder job (src/jobs/reminderJobs.js) is intentionally
// not started here. It referenced the removed `User` model and sent every SMS to a
// hard-coded number. Reminders move to the RabbitMQ worker (src/worker.js).

const server = http.createServer(app);
let stopEmbeddedWorker = null;

async function attachRealtime() {
  let SocketIOServer = null;
  try {
    ({ Server: SocketIOServer } = await import("socket.io"));
  } catch (_error) {
    console.warn("socket.io is not installed. Realtime features are disabled.");
    setSocketServer(null);
    return;
  }

  const io = new SocketIOServer(server, {
    cors: { origin: "*" },
  });

  io.use(async (socket, next) => {
    try {
      const token =
        socket.handshake.auth?.token ||
        socket.handshake.headers?.authorization?.replace("Bearer ", "");
      if (!token) return next(new Error("Unauthorized"));

      const payload = verifyAccessToken(token);
      const account = await Account.findById(payload.sub);
      if (!account || account.status === "suspended") return next(new Error("Unauthorized"));

      socket.data.account = account;
      return next();
    } catch (_error) {
      return next(new Error("Unauthorized"));
    }
  });

  io.on("connection", (socket) => {
    const account = socket.data.account;
    const id = account._id.toString();
    socket.join(`account:${id}`);
    if (account.role === "mother") {
      socket.join(`mother:${id}`);
      socket.join(`partner-link:${id}`);
    }
  });

  setSocketServer(io);
}

async function start() {
  await connectDB();
  await attachRealtime();
  server.listen(env.port, () => {
    console.log(`server running on http://localhost:${env.port}`);
  });
  // Free hosting has no separate worker service. EMBED_WORKER=true runs the relay, consumers and scheduler
  // inside this process. Keep it off when a dedicated worker (npm run worker) is deployed.
  if (process.env.EMBED_WORKER === "true") {
    const { startWorker } = await import("./worker.js");
    stopEmbeddedWorker = await startWorker();
    console.log("[worker] running inside the web process");
  }
}

function shutdown(signal) {
  console.log(`${signal} received, shutting down`);
  server.close(async () => {
    try { await stopEmbeddedWorker?.(); } catch { /* exiting anyway */ }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

start().catch((error) => {
  console.error("Failed to start server:", error.message);
  process.exit(1);
});
