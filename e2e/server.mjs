// Starts the real API for end-to-end tests against the LOCAL Docker services only.
// Every outside provider (email, SMS, AI model, hospital search) is switched off or replaced here, so a test run can never reach a real service.
const port = process.env.E2E_PORT || "4010";
Object.assign(process.env, {
  NODE_ENV: "test", PORT: port, BCRYPT_COST: "4",
  MONGO_URI: process.env.E2E_MONGO_URI, RABBITMQ_URL: "amqp://ayomama:ayomama-dev@127.0.0.1:5673", QUEUE_PREFIX: process.env.E2E_QUEUE_PREFIX,
  JWT_SECRET: process.env.E2E_JWT_SECRET, JWT_REFRESH_SECRET: `${process.env.E2E_JWT_SECRET}-refresh`,
  BREVO_FROM_API_KEY: "", ACCOUNT_SID: "", AUTH_TOKEN: "", TWILIO_PHONE_NUMBER: "", GROQ_API_KEY: "", PUBLIC_API_URL: "",
});
if (!/127\.0\.0\.1|localhost/.test(process.env.MONGO_URI || "")) throw new Error("E2E refuses to run against a non-local database");

const mongoose = (await import("mongoose")).default;
const { default: app } = await import("../src/app.js");
const { setChatBackend } = await import("../src/v1/controllers/chatController.js");
const { setHospitalFetcher } = await import("../src/v1/controllers/emergencyController.js");

setChatBackend({
  generate: async () => ({ text: "Drink plenty of water, rest, and mention any worries to your midwife at your next visit." }),
  stream: async () => ({ textStream: (async function* () { yield "Drink plenty "; yield "of water."; })() }),
});
setHospitalFetcher(async () => ({ elements: [
  { type: "node", id: 1, lat: 6.5245, lon: 3.3792, tags: { amenity: "hospital", name: "Lagos General Hospital", "contact:phone": "+2348000000001", "addr:street": "Broad Street" } },
  { type: "node", id: 2, lat: 6.5301, lon: 3.3851, tags: { amenity: "clinic", name: "Yaba Community Clinic" } },
] }));

// The real background worker runs too (outbox relay, notification dispatch, emergency dispatch, scheduler) on throw-away queues.
// Only the last hop to the outside world is replaced: nothing is ever emailed, texted or pushed.
const { setProviders } = await import("../src/workers/providers.js");
setProviders({
  push: async () => ({ status: "accepted", providerRef: "e2e-push" }),
  email: async () => ({ status: "accepted", providerRef: "e2e-email" }),
  sms: async () => ({ status: "accepted", providerRef: "e2e-sms" }),
  smsTo: async () => ({ status: "accepted", providerRef: "e2e-sms" }),
  emailTo: async () => ({ status: "accepted", providerRef: "e2e-email" }),
});
const { startWorker } = await import("../src/worker.js");

await mongoose.connect(process.env.MONGO_URI);
await startWorker();
app.listen(Number(port), "127.0.0.1", () => console.log(`e2e api on ${port}`));
