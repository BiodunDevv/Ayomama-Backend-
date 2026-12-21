import { test } from "@playwright/test";
import { Client, eventually, expect, idOf, iso, newApi, registerMother, registerPartner, registerPartnerWith, registerWorker, rows } from "./lib.js";

let api, mum;
test.beforeAll(async () => { api = await newApi(); mum = await registerMother(api); });
test.afterAll(async () => { await api.dispose(); });

test("onboarding, profile, language and stage", async () => {
  await mum.call("PATCH /me/onboarding", { label: "Save onboarding progress", body: { onboardingCompleted: false, currentStep: 2, flow: "mother", quickSetupSelections: ["checklist", "reminders"], supportCircle: ["partner", "midwife"] } });
  await mum.call("PATCH /me/onboarding", { label: "Finish onboarding", body: { onboardingCompleted: true } });
  await mum.call("PATCH /me/profile", { label: "Update profile", body: { fullName: "Ada Obi", phoneNumber: "+2348031234567", address: "14 Marina Road, Lagos", weeklyVisitTarget: 5 } });
  await mum.call("PATCH /me/profile", { expect: 422, label: "Invalid profile value", body: { pregnancyWeek: 99 } });
  await mum.call("PATCH /me/language", { label: "Change language", body: { language: "yo" } });
  await mum.call("PATCH /me/language", { body: { language: "en" } });
  await mum.call("PATCH /me/mother-type", { label: "Change stage", body: { motherType: "postpartum" } });
  await mum.call("PATCH /me/mother-type", { body: { motherType: "pregnant" } });
  const dash = await mum.call("GET /dashboard/summary", { label: "Home screen data" });
  expect(dash.data.summary).toBeTruthy();
  await mum.call("PATCH /dashboard/summary", { label: "Legacy home update", body: { babyName: "Baby Obi" } });
});

test("pregnancy and baby records", async () => {
  const list = await mum.call("GET /me/pregnancies", { label: "List pregnancies" });
  let preg = rows(list.data)[0];
  if (!preg) preg = (await mum.call("POST /me/pregnancies", { expect: 201, label: "Start a pregnancy record", body: { dueDate: iso(140), lastPeriodDate: iso(-140), antenatalProvider: "Yaba Community Clinic" } })).data;
  const id = idOf(preg);
  expect((await mum.call("GET /me/pregnancies/{id}", { params: { id } })).data).toBeTruthy();
  await mum.call("PATCH /me/pregnancies/{id}", { params: { id }, label: "Update pregnancy", body: { antenatalProvider: "Lagos General Hospital" } });
  const baby = await mum.call("POST /me/pregnancies/{id}/babies", { params: { id }, expect: 201, label: "Add a baby", body: { preferredName: "Baby Obi", gender: "female", status: "expected" } });
  const babyId = idOf(baby.data);
  expect(rows((await mum.call("GET /me/pregnancies/{id}/babies", { params: { id } })).data).length).toBeGreaterThan(0);
  await mum.call("PATCH /me/pregnancies/{id}/babies/{babyId}", { params: { id, babyId }, label: "Update baby", body: { legalName: "Chiamaka Obi" } });
  await mum.call("DELETE /me/pregnancies/{id}/babies/{babyId}", { params: { id, babyId }, label: "Remove a baby" });

  // A new pregnancy can only start once the previous one has ended.
  const second = await registerMother(api);
  const first = rows((await second.call("GET /me/pregnancies")).data)[0];
  await second.call("POST /me/pregnancies", { expect: 409, label: "Only one active pregnancy at a time", body: { dueDate: iso(200) } });
  await second.call("PATCH /me/pregnancies/{id}", { params: { id: idOf(first) }, label: "End a pregnancy", body: { stage: "ended", outcome: "live_birth" } });
  await second.call("POST /me/pregnancies", { expect: 201, label: "Start a new pregnancy", body: { dueDate: iso(200), lastPeriodDate: iso(-80), antenatalProvider: "Lagos General Hospital" } });
});

test("vitals, meals, journal, checklist and medication reminders (full create, read, update, delete)", async () => {
  const vital = await mum.call("POST /me/vitals", { expect: 201, label: "Record vitals", body: { systolic: 118, diastolic: 76, weightKg: 68.4, temperatureC: 36.7, hemoglobinGdl: 11.5, note: "Morning reading" } });
  const vid = idOf(vital.data);
  await mum.call("POST /me/vitals", { expect: 422, label: "Vital out of range", body: { systolic: 400 } });
  expect(rows((await mum.call("GET /me/vitals", { label: "Vitals history", query: { page: 1, limit: 10 } })).data).length).toBeGreaterThan(0);
  await mum.call("GET /me/vitals/{id}", { params: { id: vid } });
  await mum.call("PATCH /me/vitals/{id}", { params: { id: vid }, label: "Correct a reading", body: { weightKg: 68.9 } });
  await mum.call("DELETE /me/vitals/{id}", { params: { id: vid } });
  await mum.call("GET /me/vitals/{id}", { params: { id: vid }, expect: 404, label: "Deleted record is gone" });

  const meal = await mum.call("POST /me/meals", { expect: 201, label: "Log a meal", body: { category: "Breakfast", meal: "Oat porridge with banana", weight: "250g", macroA: "40g", macroB: "9g", macroC: "6g" } });
  const mid = idOf(meal.data);
  await mum.call("GET /me/meals", { query: { category: "Breakfast" }, label: "Meals by category" });
  await mum.call("GET /me/meals/{id}", { params: { id: mid } });
  await mum.call("PATCH /me/meals/{id}", { params: { id: mid }, body: { meal: "Oat porridge with banana and nuts" } });
  await mum.call("DELETE /me/meals/{id}", { params: { id: mid } });

  const note = await mum.call("POST /me/journal-entries", { expect: 201, label: "Write a journal entry", body: { body: "Felt the baby kick for the first time today.", mood: "happy" } });
  const jid = idOf(note.data);
  await mum.call("GET /me/journal-entries");
  await mum.call("GET /me/journal-entries/{id}", { params: { id: jid } });
  await mum.call("PATCH /me/journal-entries/{id}", { params: { id: jid }, body: { mood: "calm" } });
  await mum.call("DELETE /me/journal-entries/{id}", { params: { id: jid } });

  const item = await mum.call("POST /me/checklist-items", { expect: 201, label: "Add a checklist item", body: { label: "Pack hospital bag", iconKey: "bag" } });
  const cid = idOf(item.data);
  await mum.call("GET /me/checklist-items", { label: "Today's checklist" });
  await mum.call("PATCH /me/checklist-items/{id}", { params: { id: cid }, label: "Tick an item", body: { completed: true } });
  await mum.call("PATCH /dashboard/checklist/{itemId}/toggle", { params: { itemId: cid }, label: "Legacy toggle from the home screen" });
  await mum.call("DELETE /me/checklist-items/{id}", { params: { id: cid } });

  const med = await mum.call("POST /me/medication-reminders", { expect: 201, label: "Add a medicine reminder", body: { title: "Folic acid", dosage: "5mg", timeLabel: "8:00 AM", timeOfDay: "08:00", timeZone: "Africa/Lagos", startDate: iso(0), enabled: true } });
  const rid = idOf(med.data);
  await mum.call("GET /me/medication-reminders", { query: { enabled: "true" } });
  await mum.call("GET /me/medication-reminders/{id}", { params: { id: rid } });
  await mum.call("PATCH /me/medication-reminders/{id}", { params: { id: rid }, label: "Switch a reminder off", body: { enabled: false } });
  await mum.call("DELETE /me/medication-reminders/{id}", { params: { id: rid } });
});

test("antenatal visits", async () => {
  const v = await mum.call("POST /visits", { expect: 201, label: "Book a visit", body: { serviceType: "Antenatal check-up", hospitalName: "Yaba Community Clinic", healthcareProvider: "Nurse Ngozi", scheduledFor: iso(7), durationMinutes: 45, notes: "Bring lab results", checklist: ["Lab results", "Insurance card"] } });
  const id = idOf(v.data);
  await mum.call("POST /visits", { expect: 422, label: "Visit missing required fields", body: { serviceType: "Antenatal" } });
  await mum.call("GET /visits", { query: { status: "scheduled", order: "asc" }, label: "Upcoming visits" });
  await mum.call("GET /visits/{visitId}", { params: { visitId: id } });
  await mum.call("PATCH /visits/{visitId}", { params: { visitId: id }, label: "Edit a visit", body: { durationMinutes: 60 } });
  await mum.call("PATCH /visits/{visitId}/status", { params: { visitId: id }, label: "Mark a visit completed", body: { status: "completed" } });
  const other = await mum.call("POST /visits", { expect: 201, body: { serviceType: "Scan", hospitalName: "Lagos General", healthcareProvider: "Dr Bello", scheduledFor: iso(14) } });
  await mum.call("PATCH /visits/{visitId}/status", { params: { visitId: idOf(other.data) }, label: "Cancel a visit", body: { status: "cancelled", reason: "Travelling that week" } });
  await mum.call("DELETE /visits/{visitId}", { params: { visitId: id } });
});

test("emergency contacts, alerts and nearby hospitals", async () => {
  const c = await mum.call("POST /me/emergency-contacts", { expect: 201, label: "Add an emergency contact", body: { name: "Chidi Obi", relationship: "Husband", phone: "08031234560", contactInformed: true, order: 0 } });
  const cid = idOf(c.data);
  await mum.call("POST /me/emergency-contacts", { expect: 422, label: "A contact needs a phone or an email", body: { name: "No way to reach" } });
  await mum.call("POST /me/emergency-contacts", { expect: 201, body: { name: "Mama Ada", relationship: "Mother", email: "mama@example.test" } });
  await mum.call("GET /me/emergency-contacts", { label: "List emergency contacts" });
  await mum.call("PATCH /me/emergency-contacts/{id}", { params: { id: cid }, body: { relationship: "Spouse" } });

  await mum.call("POST /emergency/alerts", { expect: 422, label: "Alert must be confirmed", body: { message: "Help" } });
  const alert = await mum.call("POST /emergency/alerts", { expect: 202, label: "Send an emergency alert", body: { confirmed: true, idempotencyKey: `e2e-${Date.now()}`, message: "I need help, bleeding heavily.", location: { latitude: 6.5244, longitude: 3.3792 } } });
  const aid = idOf(alert.data);
  await mum.call("GET /emergency/alerts", { label: "Alert history" });
  const status = await eventually(async () => { const a = (await mum.call("GET /emergency/alerts/{id}", { params: { id: aid }, label: "Alert delivery status" })).data; return ["completed", "partial_failure", "failed"].includes(a.status) ? a : null; });
  expect(status.status).toBe("completed"); // every contact was handed to a channel; "delivered" only ever comes from a provider receipt
  const near = await mum.call("GET /emergency/hospitals", { query: { latitude: 6.5244, longitude: 3.3792, radiusKm: 10 }, label: "Hospitals near me" });
  expect(rows(near.data).length).toBeGreaterThan(0);
  await mum.call("DELETE /me/emergency-contacts/{id}", { params: { id: cid } });
});

test("notifications, preferences and device tokens", async () => {
  const pending = await registerMother(api);
  await pending.call("PATCH /me/onboarding", { body: { onboardingCompleted: true } });
  const invite = await pending.call("POST /partner-invites", { expect: 201, body: {} });
  await registerPartnerWith(api, invite.data.inviteCode); // the worker turns "partner joined" into a notification
  const arrived = await eventually(async () => rows((await pending.call("GET /me/notifications", { label: "Notification feed", query: { filter: "unread", limit: 20 } })).data)[0]);
  expect((await pending.call("GET /me/notifications/unread-count", { label: "Unread badge" })).data.unreadCount ?? 1).toBeGreaterThan(0);
  await pending.call("PATCH /me/notifications/{id}/read", { params: { id: idOf(arrived) }, label: "Mark one as read", body: { read: true } });
  await pending.call("DELETE /me/notifications/{id}", { params: { id: idOf(arrived) }, label: "Delete a notification" });
  await mum.call("GET /me/notifications", { label: "Notification feed", query: { filter: "all", limit: 20 } });
  await mum.call("GET /me/notifications/unread-count", { label: "Unread badge" });
  await mum.call("POST /me/notifications/read-all", { label: "Mark all as read", body: {} });
  const prefs = await mum.call("GET /me/notification-preferences", { label: "Notification settings" });
  expect(prefs.data).toBeTruthy();
  await mum.call("PATCH /me/notification-preferences", { label: "Quiet hours and channels", body: { timeZone: "Africa/Lagos", quietHours: { enabled: true, start: "22:00", end: "07:00" }, categories: { community: { push: false } } } });
  await mum.call("PATCH /me/notification-preferences", { expect: 422, label: "Emergency alerts cannot be fully switched off", body: { categories: { emergency: { push: false } } } });
  const tok = await mum.call("POST /me/notification-tokens", { expect: 201, label: "Register a phone for push", body: { platform: "android", expoPushToken: `ExponentPushToken[e2e-${Date.now()}]`, deviceId: "pixel-7" } });
  const tid = idOf(tok.data);
  await mum.call("GET /me/notification-tokens");
  await mum.call("PATCH /me/notification-tokens/{id}", { params: { id: tid }, body: { enabled: false } });
  await mum.call("DELETE /me/notification-tokens/{id}", { params: { id: tid } });
});

test("care team: share a code, a health worker asks, the mother approves, adjusts and revokes", async () => {
  const worker = await registerWorker(api);
  const code = await mum.call("POST /me/care-codes", { expect: 201, label: "Create a one-time care code", body: { scopes: ["profile", "pregnancy", "vitals", "visits"] } });
  expect(code.data.code).toBeTruthy();
  const req = await worker.call("POST /healthworker/care-requests", { expect: 201, label: "Health worker enters the code", body: { code: code.data.code } });
  expect(req.status).toBe(201);
  const pending = await mum.call("GET /me/care-requests", { label: "Pending care requests" });
  const requestId = idOf(rows(pending.data)[0]);
  await mum.call("POST /me/care-requests/{id}/approve", { params: { id: requestId }, label: "Approve a request", body: { grantedScopes: ["profile", "vitals"], isLead: true } });
  const team = await mum.call("GET /me/care-team", { label: "My care team" });
  const grantId = idOf(rows(team.data)[0]);
  await mum.call("PATCH /me/care-team/{id}", { params: { id: grantId }, label: "Change what a worker can see", body: { grantedScopes: ["profile", "vitals", "visits"] } });
  await mum.call("DELETE /me/care-team/{id}", { params: { id: grantId }, label: "Remove one worker" });

  const code2 = await mum.call("POST /me/care-codes", { expect: 201, body: { scopes: ["profile"] } });
  const w2 = await registerWorker(api);
  await w2.call("POST /healthworker/care-requests", { expect: 201, body: { code: code2.data.code } });
  const r2 = idOf(rows((await mum.call("GET /me/care-requests")).data)[0]);
  await mum.call("POST /me/care-requests/{id}/decline", { params: { id: r2 }, label: "Decline a request" });
  await mum.call("DELETE /me/care-team", { label: "Remove the whole care team" });
});

test("partner: invite, join, suggest, respond, remove", async () => {
  await mum.call("GET /partner-invites", { label: "My invites and linked partners" });
  const partner = await registerPartner(api, mum);
  const invites = (await mum.call("GET /partner-invites")).data;
  expect(invites.partners.length).toBe(1);
  await partner.call("GET /dashboard/summary", { label: "Partner sees the mother's home screen (read only)" });
  await partner.call("GET /visits", { label: "Partner sees the mother's appointments" });
  await partner.call("GET /me/vitals", { expect: 403, label: "Personal records stay with the mother", });
  await partner.call("POST /me/vitals", { expect: 403, label: "Partner cannot change records", body: { systolic: 120, diastolic: 80 } });
  const up = await partner.call("POST /me/partner-updates", { expect: 201, label: "Partner sends a support message", body: { type: "support", message: "Thinking of you. I'll cook tonight.", idempotencyKey: `e2e-${Date.now()}` } });
  const sug = await partner.call("POST /me/partner-updates", { expect: 201, label: "Partner suggests a checklist item", body: { type: "checklist_suggestion", message: "Maybe add folic acid?", suggestion: { label: "Take folic acid", iconKey: "pill" } } });
  await mum.call("GET /me/partner-updates", { label: "Mother's inbox of partner messages", query: { status: "sent" } });
  await mum.call("POST /me/partner-updates/{id}/respond", { params: { id: idOf(sug.data) }, label: "Accept a suggestion", body: { decision: "accept" } });
  await partner.call("DELETE /me/partner-updates/{id}", { params: { id: idOf(up.data) }, label: "Partner withdraws a message" });
  await partner.call("GET /me/partner-updates", { label: "Partner's sent messages" });

  const accountId = partner.id;
  await mum.call("DELETE /partner-invites/partners/{accountId}", { params: { accountId }, label: "Remove a partner" });
  await partner.call("GET /dashboard/summary", { expect: 403, label: "Removed partner loses access" });
  const fresh = await mum.call("POST /partner-invites", { expect: 201, body: { invitedEmail: "future.partner@example.test" } });
  const preview = await new Client(api).call("GET /partner-invites/{token}", { params: { token: fresh.data.inviteCode }, label: "Preview an invite before signing up" });
  expect(preview.data.inviter.firstName).toBe("Ada");
  await mum.call("DELETE /partner-invites/{id}", { params: { id: fresh.data.id }, label: "Cancel an invite" });
});

test("existing partner accepts an invite and later leaves", async () => {
  const m1 = await registerMother(api), m2 = await registerMother(api);
  const partner = await registerPartner(api, m1);
  await partner.call("DELETE /partner-invites/link", { label: "Partner leaves" });
  const inv = await m2.call("POST /partner-invites", { expect: 201, body: {} });
  await partner.call("POST /partner-invites/{token}/accept", { params: { token: inv.data.inviteCode }, label: "Existing partner account accepts an invite", body: {} });
});

test("community: posts, comments, likes, reports, blocks, private messages", async () => {
  const other = await registerMother(api, { fullName: "Bola Adeyemi" });
  await other.call("PATCH /me/onboarding", { body: { onboardingCompleted: true } });
  const worker = await registerWorker(api);
  const post = await mum.call("POST /community/posts", { expect: 201, label: "Share a post", body: { content: "Week 22 and feeling good. Any tips for back pain?" } });
  const pid = idOf(post.data);
  await mum.call("POST /community/posts", { expect: 422, label: "Phone numbers and emails are not allowed in posts", body: { content: "Call me on 08031234567" } });
  await other.call("GET /community/posts", { label: "Community feed", query: { page: 1, limit: 10 } });
  await other.call("GET /community/posts/{postId}", { params: { postId: pid } });
  await mum.call("PATCH /community/posts/{postId}", { params: { postId: pid }, label: "Edit my post", body: { content: "Week 22 and feeling good. Any tips for back pain? (edited)" } });
  await other.call("POST /community/posts/{postId}/likes", { params: { postId: pid }, label: "Like or unlike" });
  const c = await other.call("POST /community/posts/{postId}/comments", { params: { postId: pid }, label: "Comment on a post", body: { content: "Warm baths and prenatal yoga helped me." } });
  const cid = String(c.meta.commentId);
  await mum.call("POST /community/posts/{postId}/comments", { params: { postId: pid }, label: "Reply to a comment", body: { content: "Thank you!", parentCommentId: cid } });
  await mum.call("GET /community/posts/{postId}/comments", { params: { postId: pid } });
  await other.call("PATCH /community/comments/{commentId}", { params: { commentId: cid }, body: { content: "Warm baths and prenatal yoga helped me a lot." } });
  await mum.call("POST /community/comments/{commentId}/report", { params: { commentId: cid }, expect: 201, label: "Report a comment", body: { reason: "spam", note: "Looks like an advert" } });
  await mum.call("POST /community/posts/{postId}/report", { params: { postId: pid }, expect: 409, label: "You cannot report your own post", body: { reason: "spam" } });
  await other.call("DELETE /community/comments/{commentId}", { params: { commentId: cid } });

  await mum.call("GET /community/health-workers", { label: "Health worker directory", query: { query: "Yaba" } });
  await mum.call("POST /community/health-workers/{workerId}/follow", { params: { workerId: worker.id }, label: "Follow a health worker" });
  const thread = await mum.call("POST /community/threads", { expect: 201, label: "Start a private conversation with a health worker", body: { targetAccountId: worker.id, content: "Good morning nurse, I have a question about my scan." } });
  const tid = idOf(thread.data);
  await mum.call("POST /community/threads", { expect: 403, label: "Mothers cannot message each other privately", body: { targetAccountId: other.id, content: "hi" } });
  await worker.call("GET /community/threads", { label: "Conversations" });
  await worker.call("GET /community/threads/{threadId}/messages", { params: { threadId: tid }, label: "Read a conversation", query: { limit: 30 } });
  const reply = await worker.call("POST /community/threads/{threadId}/messages", { params: { threadId: tid }, label: "Send a message", body: { content: "Good morning Ada, tell me more." } });
  await worker.call("POST /community/threads/{threadId}/read", { params: { threadId: tid }, label: "Mark a conversation as read" });
  const mid = idOf(reply.data);
  await worker.call("PATCH /community/messages/{messageId}", { params: { messageId: mid }, body: { content: "Good morning Ada, please tell me more." } });
  await mum.call("POST /community/messages/{messageId}/report", { params: { messageId: mid }, expect: 201, label: "Report a message", body: { reason: "inappropriate" } });
  await worker.call("DELETE /community/messages/{messageId}", { params: { messageId: mid } });

  await mum.call("POST /community/blocks", { expect: 201, label: "Block someone", body: { accountId: other.id } });
  await mum.call("GET /community/blocks", { label: "People I blocked" });
  await mum.call("DELETE /community/blocks/{accountId}", { params: { accountId: other.id }, label: "Unblock" });
  await mum.call("DELETE /community/posts/{postId}", { params: { postId: pid }, label: "Delete my post" });
});

test("AI assistant", async () => {
  const r = await mum.call("POST /chat/messages", { label: "Ask the assistant", body: { content: "What foods are rich in iron?" } });
  expect(r.data.role).toBe("assistant");
  const emergency = await mum.call("POST /chat/messages", { label: "An emergency phrase gets a fixed safety answer, never the AI", body: { content: "I have heavy bleeding right now" } });
  expect(emergency.data.safety).toBe("emergency");
  const hist = await mum.call("GET /chat/messages", { label: "Chat history", query: { limit: 20 } });
  await mum.call("GET /chat/settings", { label: "Chat privacy settings" });
  await mum.call("PATCH /chat/settings", { label: "Keep chat history for 30 days", body: { retentionDays: 30 } });
  await mum.call("PATCH /chat/settings", { expect: 422, label: "Retention must be 7, 30, 90, 365 or null", body: { retentionDays: 45 } });
  await mum.call("DELETE /chat/messages/{id}", { params: { id: idOf(hist.data[0]) }, label: "Delete one message" });
  await mum.call("DELETE /chat/messages", { label: "Clear the whole chat" });
});
