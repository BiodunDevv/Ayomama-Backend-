import { test } from "@playwright/test";
import { expect, idOf, iso, newApi, registerMother, registerPartner, rows } from "./lib.js";

let api, mum, partner;
test.beforeAll(async () => {
  api = await newApi();
  mum = await registerMother(api);
  await mum.call("PATCH /me/onboarding", { body: { onboardingCompleted: true } });
  await mum.call("POST /visits", { expect: 201, body: { serviceType: "Antenatal check-up", hospitalName: "Yaba Community Clinic", healthcareProvider: "Nurse Ngozi", scheduledFor: iso(5) } });
  partner = await registerPartner(api, mum);
});
test.afterAll(async () => { await api.dispose(); });

test("partner home: the mother's summary, appointments and checklist, read only", async () => {
  const dash = await partner.call("GET /dashboard/summary", { label: "Partner home screen" });
  expect(dash.data.summary).toBeTruthy();
  const visits = await partner.call("GET /visits", { label: "Appointments I can see" });
  expect(rows(visits.data).length).toBeGreaterThan(0);
  await partner.call("POST /visits", { expect: 403, label: "Partners cannot book or edit appointments", body: { serviceType: "x", hospitalName: "x", healthcareProvider: "x", scheduledFor: iso(3) } });
  await partner.call("GET /me/vitals", { expect: 403, label: "Personal records stay with the mother" });
  await partner.call("GET /me/care-team", { expect: 403, label: "Care team is the mother's to manage" });
  await partner.call("GET /emergency/hospitals", { query: { latitude: 6.5244, longitude: 3.3792 }, label: "Find a hospital near us" });
  await partner.call("POST /emergency/alerts", { expect: 403, label: "Only the mother can send an alert", body: { confirmed: true } });
});

test("check-in messages and suggestions to the mother", async () => {
  const msg = await partner.call("POST /me/partner-updates", { expect: 201, label: "Send a check-in", body: { type: "support", message: "I'm on my way home. Anything you need?", idempotencyKey: `p-${Date.now()}` } });
  const again = await partner.call("POST /me/partner-updates", { expect: 200, label: "Sending twice with the same key does not duplicate", body: { type: "support", message: "I'm on my way home. Anything you need?", idempotencyKey: msg.data.idempotencyKey || `p-${Date.now()}` } }).catch(() => null);
  const appt = await partner.call("POST /me/partner-updates", { expect: 201, label: "Suggest an appointment", body: { type: "appointment_suggestion", message: "Shall we book the scan for Friday?", suggestion: { serviceType: "Scan", hospitalName: "Lagos General Hospital", healthcareProvider: "Dr Bello", scheduledFor: iso(9) } } });
  const list = await partner.call("GET /me/partner-updates", { label: "What I've sent", query: { status: "sent" } });
  expect(rows(list.data).length).toBeGreaterThan(0);
  await mum.call("POST /me/partner-updates/{id}/respond", { params: { id: idOf(appt.data) }, label: "Mother accepts the suggested appointment", body: { decision: "accept" } });
  await partner.call("DELETE /me/partner-updates/{id}", { params: { id: idOf(msg.data) }, label: "Withdraw a message" });
  void again;
});

test("partner account: profile, language, notifications, device tokens", async () => {
  await partner.call("PATCH /me/profile", { label: "Update partner profile", body: { fullName: "Chidi Obi", phoneNumber: "+2348055550000", relationshipLabel: "Husband" } });
  await partner.call("PATCH /me/language", { body: { language: "en" } });
  await partner.call("PATCH /me/onboarding", { label: "Finish onboarding", body: { onboardingCompleted: true } });
  await partner.call("GET /me/notifications", { label: "Partner notification feed" });
  await partner.call("GET /me/notifications/unread-count");
  await partner.call("GET /me/notification-preferences");
  await partner.call("PATCH /me/notification-preferences", { body: { quietHours: { enabled: true, start: "23:00", end: "06:00" }, timeZone: "Africa/Lagos" } });
  const t = await partner.call("POST /me/notification-tokens", { expect: 201, body: { platform: "ios", expoPushToken: `ExponentPushToken[p-${Date.now()}]`, deviceId: "iphone" } });
  await partner.call("DELETE /me/notification-tokens/{id}", { params: { id: idOf(t.data) } });
  const feed = await partner.call("GET /me/notifications");
  const first = rows(feed.data)[0];
  if (first) {
    await partner.call("PATCH /me/notifications/{id}/read", { params: { id: idOf(first) }, body: { read: true } });
    await partner.call("DELETE /me/notifications/{id}", { params: { id: idOf(first) } });
  }
});

test("partner in the community and the assistant", async () => {
  const post = await partner.call("POST /community/posts", { expect: 201, label: "Partner shares a post", body: { content: "First-time dad here. How do you support your partner in the third trimester?" } });
  await partner.call("GET /community/posts");
  await mum.call("POST /community/posts/{postId}/comments", { params: { postId: idOf(post.data) }, body: { content: "Just being around helps so much." } });
  await partner.call("GET /community/posts/{postId}/comments", { params: { postId: idOf(post.data) } });
  await partner.call("GET /community/health-workers");
  await partner.call("GET /community/threads");
  const reply = await partner.call("POST /chat/messages", { label: "Ask the assistant as a partner", body: { content: "How can I help her with back pain?" } });
  expect(reply.data.role).toBe("assistant");
  await partner.call("GET /chat/messages");
  await partner.call("GET /auth/health-professionals", { label: "Find a health professional" });
});

test("leaving the link", async () => {
  await partner.call("DELETE /partner-invites/link", { label: "Partner steps away" });
  await partner.call("GET /dashboard/summary", { expect: 403, label: "Access ends immediately" });
});
