# AYOMAMA audit findings and screen-to-API checklist

Companion to `BACKEND_API_AUDIT_PLAN.md`. Scope for this phase: mother (pregnant), partner,
health worker (one implementation; clinic / no-clinic variants stay in the codebase untouched),
admin, community, AI chat, blogs, notifications, emergency. Postpartum screens/endpoints stay
in the codebase but are not extended.

## Fixed in Phase 1 (baseline)
| Finding | Fix |
| --- | --- |
| Hidden obfuscated loader appended to `src/server.js` and `src/scripts/seedAuth.js` (commits 3720b1a, 2c8c335) | Removed. Rotate secrets; review history. |
| Routes and `/problems` handler mounted twice | `src/app.js` mounts once; server entry split into `src/server.js` |
| `/problems/:slug` reflected the URL into HTML unescaped (XSS) | Output escaped; tested |
| Async handler rejections crash Node (Express 4) | `src/http/asyncErrors.js` + central `errorHandler`/404 |
| `smsService` ignored its argument and texted one hard-coded number | Uses the real E.164 recipient, validates it, returns provider sid/status |
| Legacy cron reminders ran in the API process against removed `User` model | Not started; moves to the RabbitMQ worker |
| Suspended accounts could still use valid tokens (HTTP and socket) | `requireAuth` and socket auth reject `suspended` |
| Worker routes looked up patients by ID without owner check | All patient access scoped to `linkedHealthWorker` and `deletedAt: null`; zod `ObjectId` params |
| `HealthLog` required fields the route marked optional; no author | Vitals optional (null, never invented); `authorWorkerId`, soft-delete fields added |
| `CHWVisit.chwId` ref `CHW`, `Visit.userId` ref `User`, `Partner.linkedPatient` ref `User` | Re-pointed to existing models |
| Worker visit created an `Appointment` owned by a worker account; phone-based mother linking | Removed; worker visits are only `CHWVisit` |
| Risk counts counted every historical log | Latest status per patient; `unassessed` bucket |
| Weak `JWT_SECRET` (`your_secret_key`) | Warns in dev, refuses to start in production |

## Open findings (scheduled)
1. `buildMotherContext` fabricates vitals ("120/80 mmHg", "65 kg"), a journal entry, reminders and
   "week 18" when data is missing, and GET `/dashboard/summary` writes to the DB and calls Groq each time. (Phase 3)
2. `PATCH /dashboard/summary` replaces whole arrays with no validation. (Phase 3: item-level CRUD)
3. Emergency: no alert endpoint; both UIs claim "alert sent". Static/mock contacts. (Phase 5)
4. Status vocabulary mismatch: worker UI uses `stable|monitor|high_risk`, API uses `safe|monitor|urgent`. (Phase 4)
5. Worker UI includes "Postpartum" patients; deferred with postpartum scope.
6. No pagination anywhere; no rate limiting on login/OTP; refresh-token rotation/reuse detection unreviewed. (Phase 2)
7. `frontend/services/socket.js` loads `socket.io-client` through `globalThis.eval("require")`; replace with a normal import (dependency is already declared).
8. `tmp_patient.json` is a leftover test file at the backend root.
9. Frontend `api.js` logs every request URL and error body to the console in production.

## Screen status (frontend `app/`)
Legend: REAL = calls the API today, MOCK = hard-coded or `useMock*`, FAKE = `setTimeout` pretends success.

### Auth and onboarding
| Screen | Status | Needs |
| --- | --- | --- |
| `(auth)/auth/{mother,partner,healthworker}/{login,signup}`, forgot/reset password | REAL via `authApi` | Rate limits, concurrent refresh, wrong-role login tests |
| `Onboarding`, `onboarding/{mother/pregnant,partner,healthworker}` | REAL (`/me/onboarding`) | Draft resume tests |
| `info/*`, `healthinfo/*`, `updateVitals/update.jsx` | MOCK/FAKE | Replace with `/me/vitals`, medical history |
| `account/{selection,setup,type-selection}` | partly REAL | Verify against `/me/mother-type` |

### Mother (pregnant) and partner
| Screen | Status | Endpoint work |
| --- | --- | --- |
| `(pregnant-women-tabs)/index`, `(partner-tabs)/index` | REAL summary | Remove placeholders; counts, next visit, partner link |
| `visit.jsx`, `visit/visitInput.jsx` | REAL | `GET/PATCH/DELETE /visits/:id`, status endpoint |
| `pregnant-mother/forms/*` (meal, medication, journal, nutrition, vitals, new-entry) | REAL via whole-array PATCH | Item-level CRUD under `/me/*` |
| `emergency.jsx` (pregnant and partner) | REAL hospitals, FAKE alert, STATIC contacts | `/me/emergency-contacts`, `/emergency/alerts` |
| `hub.jsx`, `community/*` | REAL (partly) | Pagination, edit/delete, report/block |
| `babyDevelopment/development.jsx` | REAL summary projection | Pregnancy/Baby models, no invented stage |
| `profile/{EditProfile,MedicalHistory,Security}`, `(…)/profile.jsx` | partly REAL | Notification preferences, medical history CRUD, logout-all |
| `notifications.jsx` | REAL feed | Read/read-all, pagination |
| `chat/SmartChat.jsx` | REAL (Groq stream) | Sessions, retention, rate limits |

### Health worker (same API for both variants)
| Screen | Status | Endpoint work |
| --- | --- | --- |
| `dashboard`, `index` | MOCK | `/healthworker/dashboard` (fixed; extend with attention queue, weekly target) |
| `patients`, `motherInfo` | MOCK | `GET /healthworker/patients`, `/:id`, PATCH, archive |
| `addPatient`, `logVisit` | FAKE | `POST` patients/visits (exist, now owner-scoped); wire the screens |
| `visits` | MOCK | `GET /healthworker/visits`, status |
| `profile` | MOCK | `/me/profile` |

### Postpartum (kept, not extended): `(post-partum-women-tabs)/*`, `onboarding/mother/postpartum`.

## Phase 2 (infrastructure) — done
- `docker-compose.yml`: Mongo 7 (single-node replica set, transactions) and RabbitMQ 3 with management UI
  (http://127.0.0.1:15673), bound to localhost. `npm run infra:up` / `infra:down`.
- Messaging (`src/messaging/`): topic exchange `ayomama.events`; per-queue retry tiers (5s / 30s / 5min) then `<queue>.dlq`;
  transactional outbox (`emitEvent`, optionally inside a Mongo session) + relay with publisher confirms;
  consumer with `(consumer, messageId)` idempotency and permanent-vs-transient error handling.
- Worker (`npm run worker`): `notification.requested` -> feed row + per-channel `delivery.*` commands -> providers.
  Delivery status is `accepted` (provider took it); `delivered` is reserved for provider receipts.
- Channel policy: per-category defaults, user overrides, quiet hours, non-disableable emergency push / security email.
- New models: Pregnancy, Baby, CareGrant, EmergencyContact, EmergencyAlert, PartnerUpdate, AuditEvent,
  Notification, NotificationDelivery, NotificationPreference, OutboxEvent, ProcessedMessage.
- `npm test`: 24 tests against the local containers only (unique throwaway DB + queue prefix per file).

## Known follow-ups from Phase 2
- Auth OTP uses `Math.random()`; switch to `crypto.randomInt` (Phase 2 auth hardening).
- `emergency.dispatch` and `reminders.due` queues exist but have no consumers yet (Phases 5 and 3/6).
- Expo push receipts (delivered vs error) not polled yet; add a receipt-check job with the notification phase.

## Phase 3 (mother and partner API) — done
All routes are under `/api/v1`, need a bearer token, and use zod validation, pagination (`page`, `limit<=100`) and soft delete.
"Partner reads" means an accepted-link partner may GET; every write is mother-only. Another user's id is always a 404.

| Resource | Endpoints | Partner reads |
| --- | --- | --- |
| Pregnancy | `GET/POST /me/pregnancies`, `GET/PATCH /me/pregnancies/:id` (end with `stage:"ended"` + `outcome`) | no |
| Babies | `GET/POST /me/pregnancies/:id/babies`, `PATCH/DELETE .../babies/:babyId` | no (shown in summary) |
| Checklist | `GET/POST /me/checklist-items`, `PATCH/DELETE /me/checklist-items/:id` (`completed` = desired state, optional `date`) | yes |
| Medication reminders | `GET/POST /me/medication-reminders`, `GET/PATCH/DELETE .../:id` | yes |
| Vitals | `GET/POST /me/vitals`, `GET/PATCH/DELETE /me/vitals/:id` (edits keep prior values in `correctedFrom`) | no |
| Meals | `GET/POST /me/meals`, `GET/PATCH/DELETE .../:id` | no |
| Journal | `GET/POST /me/journal-entries`, `GET/PATCH/DELETE .../:id` | no (private) |
| Visits | `GET/POST /visits`, `GET/PATCH/DELETE /visits/:id`, `PATCH /visits/:id/status` | yes (read) |
| Summary | `GET /dashboard/summary` (read-only projection, no writes, no AI call) | yes |

Behaviour worth knowing
- Summary never invents data: empty vitals are `""`, `pregnancyWeek` and `developmentSnapshot` are `null` until a due date or
  last-period date exists, journal/reminders are `[]`. Development text is flagged `kind: "educational"`.
- Visits notify mother + linked partner through the outbox, and schedule 24h / 2h reminders as delayed events. The reminder
  handler re-checks the visit, so rescheduled, cancelled, completed or deleted visits do not notify.
- Visit status: `scheduled -> completed | cancelled`, `cancelled -> scheduled` (needs a new date). A scheduled visit must be
  cancelled before it can be removed.
- `PATCH /dashboard/summary` and `PATCH /dashboard/checklist/:id/toggle` remain for the current app, now validated, and the
  PATCH reconciles per record (never a blind overwrite). Move the app's forms to the item endpoints, then retire them.
- Old embedded arrays are copied once per mother into the new collections on first access; originals stay on `MotherProfile`.
  `PATCH /me/profile` keeps the Pregnancy/Baby records in step.
- A mother with no active pregnancy (all ended) still gets a dashboard; she starts the next one with `POST /me/pregnancies`.

Open from Phase 3
- Frontend forms still call the legacy PATCH; migrate them to the item endpoints.
- Medication reminders are stored with `timeOfDay` but daily dose-time notifications are not scheduled yet (notification phase).
- Birth-event endpoint and postpartum flows are deferred with the postpartum scope.
- Groq-written development copy was removed from the read path; if wanted, generate it in the worker and cache it.

## Phase 4 (health worker API and care team) — done
One implementation serves both worker variants (with/without clinic stay in the codebase untouched). Routes need the
`health_worker` role; every record is scoped to the signed-in worker, and anyone else's id is a 404.

| Resource | Endpoints |
| --- | --- |
| Dashboard | `GET /healthworker/dashboard` (risk counts from the LATEST log per patient, `needsAttention` queue, upcoming, recent, `weeklyVisits`, care-team counts), `GET /healthworker/upcoming` |
| Patients | `GET /healthworker/patients?query=&stage=&risk=&sort=name\|recent\|risk&page=&limit=`, `POST`, `GET/PATCH/DELETE /healthworker/patients/:patientId` (DELETE = archive with reason) |
| Health logs | `GET/POST /healthworker/patients/:patientId/healthlogs`, `GET/PATCH/DELETE .../:logId` (PATCH = correction, prior values kept in `revisions`) |
| Visits | `GET/POST /healthworker/visits`, `POST /healthworker/patients/:patientId/visits`, `GET/PATCH/DELETE /healthworker/visits/:visitId`, `PATCH .../status` |
| Care team (worker) | `POST /healthworker/care-requests {code, patientId?, scopes?}`, `GET /healthworker/care-team`, `GET /healthworker/care-team/:grantId` (shared overview), `DELETE .../:grantId` (leave) |
| Care team (mother) | `POST /me/care-codes`, `GET /me/care-requests`, `POST /me/care-requests/:id/approve\|decline`, `GET /me/care-team?pregnancyId=`, `PATCH/DELETE /me/care-team/:id`, `DELETE /me/care-team?pregnancyId=` (revoke all) |

Care-team rules as built
- The mother creates a single-use 8-character code (15 min, stored hashed). A worker redeems it, which creates a PENDING request. Nothing is
  shared until the mother approves, choosing scopes (`profile`, `pregnancy`, `vitals`, `visits`, `observations_write`), lead and an optional expiry.
- Authorization is re-checked on every request (active, unexpired, unrevoked, scope present), so revocation, narrowing and expiry take effect
  on the next call with the same token. Journal, meals, emergency contacts, phone/address and other pregnancies are never shared.
- 5 wrong codes in 15 minutes locks that worker out of redeeming (429). Codes cannot be guessed against other workers.
- First approved worker becomes lead by default; switching lead is transactional; at most one lead per pregnancy (database-enforced).
- A worker's patient record is linked only through an approved grant (never by phone). Revoking unlinks it; the worker keeps their own record.
- Audit events: code created/redeemed/failed, approved, declined, updated, revoked, left, every read of shared mother data, log corrections, archives.

Other behaviour
- Planned visits get a 1-hour reminder to the worker (generic text, no patient name on the lock screen); it re-checks the visit when it fires.
- Visit status: `planned -> completed | cancelled`, `cancelled -> planned` (needs a future date). A planned visit must be cancelled before removal.
- `weeklyVisits.target` comes from `PATCH /me/profile {weeklyVisitTarget}`; with no target set, `percentOfTarget` is `null` (never invented).
  The week is Monday to Sunday in UTC.

Open from Phase 4
- Restoring archived patients/logs is not built: retention and who may restore are still a policy decision.
- Workers' observations are not yet shown back to the mother (`observations_write` is stored but only gates future sharing).
- Request-by-worker without a code is intentionally absent (it would let workers probe for mothers).
- Frontend worker screens (dashboard, patients, visits, motherInfo, addPatient, logVisit) still use mock data; wire them to these endpoints.
  Status vocabulary: the UI uses stable/monitor/high_risk, the API uses safe/monitor/urgent.

## Phase 5 (emergency) — done
| Resource | Endpoints |
| --- | --- |
| Contacts (mother) | `GET/POST /me/emergency-contacts`, `PATCH/DELETE /me/emergency-contacts/:id` (max 10; soft delete) |
| Alerts (mother) | `POST /emergency/alerts {confirmed:true, message?, location?, contactIds?}` + `Idempotency-Key` header (or body `idempotencyKey`), `GET /emergency/alerts`, `GET /emergency/alerts/:id` |
| Hospitals | `GET /emergency/hospitals?latitude=&longitude=&radiusKm=` |
| Receipts | `POST /webhooks/twilio/sms-status` (signature-verified) |

Rules as built
- A contact must have a reachable channel: a phone (normalised to E.164; Nigerian `0XXXXXXXXXX` is converted, nothing else is guessed) or an email. An email that matches an app account also enables push.
- The old embedded contacts are copied once into the collection (numbers that cannot be normalised stay on the profile, never deleted). The legacy
  `PATCH /me/profile`, `PATCH /dashboard/summary` and the dashboard payload now read and write the same collection.
- An alert needs explicit `confirmed: true` and an idempotency key. A repeated tap or retry returns the same alert and sends nothing twice. No reachable contact means
  409 and NOTHING is queued (the app must tell her to call directly). Limit: 10 alerts per hour.
- The alert is written with its outbox event in one transaction, published on a priority queue, and the worker sends SMS, email and push to every channel a contact has.
  Message: who needs help, optional note, map link, her phone number. No medical details.
- Status is per contact and per channel: `queued -> accepted | failed | skipped`. `delivered` happens only when Twilio's signed receipt says so, and a late
  failure receipt can still downgrade an alert and notify her; a late failure never overwrites a delivered message.
- Transient provider errors retry (5 s / 30 s / 5 min) without re-sending channels that already went; after the last attempt they are marked failed.
  When everything has settled she gets a notice: sent, partially reached (call the others), or nobody reached.
- Hospitals: haversine distance, two Overpass mirrors, 10-minute cache, stale results when both mirrors are down, 503 without leaking upstream errors,
  unnamed facilities labelled instead of "Nearby Hospital", duplicates removed.

Setup needed for delivery receipts: set `PUBLIC_API_URL` to the public base URL of this API so Twilio can call back. Without it, SMS stays at `accepted`.

Open from Phase 5
- Alert cancel / "I'm safe" follow-up message is not built.
- Contact consent/verification (`contactInformed` is stored; no confirmation message to the contact yet).
- Expo push receipts are still not polled, so push stays `accepted`.
- Frontend emergency screen still uses the placeholder lists in `components/shared/emergency/data.js` and shows a success message without calling the API.

## Phase 6 (notifications, partner check-ins, reminders) — done
| Resource | Endpoints |
| --- | --- |
| Feed (all roles) | `GET /me/notifications?filter=all\|unread&category=&page=&limit=`, `GET /me/notifications/unread-count`, `PATCH /me/notifications/:id/read {read}`, `POST /me/notifications/read-all {category?}`, `DELETE /me/notifications/:id` |
| Preferences | `GET/PATCH /me/notification-preferences` (per category and channel, quiet hours, time zone) |
| Devices | `GET /me/notification-tokens`, `PATCH /me/notification-tokens/:id {enabled}`, existing `POST`/`DELETE` |
| Partner check-ins | `POST /me/partner-updates` (partner), `GET /me/partner-updates` (partner: sent, mother: received), `DELETE /me/partner-updates/:id` (withdraw), `POST /me/partner-updates/:id/respond {decision}` (mother) |

As built
- The feed is now the real `Notification` collection, written by the worker. The old synthetic items (fake "medication reminder", "blog story", "daily routine") are gone.
  The response keeps `data.items[] {id, icon, title, message, type, createdAt}` and `notificationsEnabled`, and adds `read`, `category`, `data`, `unreadCount`.
  `notificationsEnabled` now means "has an active push device".
- Preferences show the effective channels per category and which are `locked`. Switching off emergency push or security email returns 422. Quiet hours silence push for
  non-mandatory categories only. A category with push off still lands in the feed.
- Partner check-ins: only a linked partner can send; idempotency key supported; 20 per day. The lock-screen text is generic and the content stays in the app.
  A suggestion changes nothing until the mother accepts; accepting creates only the suggested checklist item or visit (with normal visit reminders). A suggested time that has
  passed cannot be accepted (409, the suggestion stays open). The partner is told the outcome. A partner can withdraw anything not yet answered.
- Dose reminders: a scheduler in the worker (every 30 s) computes `nextDoseAt` in the reminder's own time zone (DST-safe), including start/end dates. Edits, disabling and
  deletes invalidate the schedule automatically (schema hooks). Firing is an atomic claim plus a dedupe key, so several workers send once. A dose more than 2 h late is skipped
  instead of sent as if on time. Text is generic ("It's time for your 09:30 reminder"); drug names never reach a lock screen.
- Push receipts: Expo tickets are stored; every 5 minutes the worker asks Expo for receipts of pushes older than 15 min. `delivered` only on an `ok` receipt, `failed` with
  Expo's reason otherwise, dead devices (`DeviceNotRegistered`) are switched off, and no receipt after 24 h becomes `unknown`.
- Email: a versioned template set (`TEMPLATE_VERSION`) with a variant per category (urgent red for emergencies, security notice, ...), escaped values, plain-text twin.

Open from Phase 6
- Partners get no medication or visit nudges beyond visit notices (the old fake "support nudge" was removed rather than kept).
- Emails are English only; per-language templates need the translation copy.
- Emergency pushes (to contacts) are not receipt-polled yet, only ordinary notification pushes.
- Frontend: notification screen should use `read`/`unreadCount` and the new mark-read endpoints; there is no settings screen wired to preferences yet.

## Phase 7 (community, AI chat, admin, blogs) — done

### Problems found in the old code (all fixed)
- Anyone could start a private thread with ANY account id, and the thread payload returned the other person's **email, phone and address**. Now only mother/partner <-> health worker threads exist, workers can only reply (mothers start them),
  and a mother's/partner's contact details are never returned. A worker's professional phone, facility and area are shown to the mother. No endpoint returns anyone's email.
- Community showed members' full names and used the e-mail prefix as a fallback name. Members now appear as "Ada O."; workers keep their professional name; unknown names show "AYOMAMA member".
- Posts, comments, likes and thread messages were unbounded arrays inside one document, loaded in full with one query per author. They are now collections with counters, batched lookups and pagination.
- No edit, delete, report, block or moderation existed. No limits on posting. The AI chat had no limits, no safety triage, a stage default of "week 18" for everyone, sent due dates/contacts count to the model, used a parameter the SDK ignores (`maxTokens`),
  could crash mid-stream, and its output filter replaced any answer containing the word "unsafe".
- Blogs: any admin edit could silently change a live URL, publish date reset on every save, no validation of the cover image, no versions, no soft delete.

### Community (`/community`, all roles except admin)
`GET/POST /posts`, `GET/PATCH/DELETE /posts/:id`, `POST /posts/:id/likes`, `POST /posts/:id/report`, `GET/POST /posts/:id/comments`, `PATCH/DELETE /comments/:id`, `POST /comments/:id/report`,
`GET/POST /blocks`, `DELETE /blocks/:accountId`, `GET/POST /threads`, `GET/POST /threads/:id/messages` (cursor `before`), `POST /threads/:id/read`, `PATCH/DELETE /messages/:id`, `POST /messages/:id/report`,
`GET /health-workers?query=`, `POST /health-workers/:id/follow`. Everything lists with `page/limit` and `meta`.
- Own content only can be edited/deleted (soft). Posts and comments cannot contain phone numbers or email addresses (422 `contains_contact_details`). Limits per hour: 10 posts, 60 comments, 120 messages.
- Blocking is mutual: neither side sees the other's posts, comments or conversation, and neither can message the other. Moderators can pause someone's posting (`communityMutedUntil`); they can still read.
- Three different reporters hide a post/comment automatically ("under review") until a moderator decides. Notices to owners are generic and carry no content.
- `data/comments` keep the shape the current screen reads (`author`, `authorName`, `likes`, `liked`, `comments[]`, `commentsCount`); the feed shows the 5 latest comments per post, the rest via `GET /posts/:id/comments`.
- Old embedded data: run `npm run migrate:community` once per database (idempotent, deletes nothing). It also adds the new fields to old documents. **Not run on Atlas by me.**

### Moderation and admin (`/admin`, admin + super_admin unless noted)
`GET /overview`, `GET /accounts?role=&status=&query=`, `GET /accounts/:id` (name, status, activity counts; no health data), `POST/DELETE /accounts/:id/community-mute`,
`GET /moderation/reports?status=&targetType=` (one row per reported item, most reported first), `POST /moderation/reports/:id/resolve {action: dismiss|remove, muteDays?, note?}`,
`PATCH /moderation/content/:type/:id {status}` (undo or direct takedown), `GET /audit-events`, `PATCH /accounts/:id/status {status, reason?}` (super_admin only).
- Resolving closes every open report for that item. Dismissing returns auto-hidden content. Removing can pause the author and notifies them.
- Suspending signs the account out everywhere, and you cannot change your own status. Every moderation, blog and account action is written to the audit log.
  Content admins see only `blog.*`, `moderation.*`, `account.*` events; clinical access logs (`mother_data.read`, care grants) are super_admin only.

### Blogs
Public: `GET /blogs?page=&category=&language=&query=` (cards only, no body), `GET /blogs/:slug` (full text, counts a read).
Admin: `GET/POST /blogs/admin`, `GET/PATCH/DELETE /blogs/admin/:id`, `POST .../restore`, `GET .../versions`, `GET .../versions/:n`, `POST .../versions/:n/restore`.
- Status flow: draft -> scheduled/published; published -> archived; archived -> draft/published. Publishing needs title, excerpt and body. Scheduling needs a future time; the worker publishes due posts (once, safe with several workers).
- Every content change creates a version; restoring copies an old version forward as a new one. A published post's slug can't change. Only drafts/archived posts can be deleted (soft) and restored.
- Cover image must be https, a public host and an image file; raw HTML/script in content is refused. The mobile app has no write route.

### AI chat (`/chat`, mother, partner, health worker)
- `GET /messages?limit=&before=`, `POST /messages` (also SSE with `?stream=true`), `DELETE /messages` (clear all), `DELETE /messages/:id`, `GET/PATCH /settings {retentionDays: 7|30|90|365|null}`.
- Messages describing an emergency (heavy bleeding, reduced baby movement, seizure, severe headache with vision changes, waters breaking, breathing trouble, ...) or self-harm get a fixed "go to hospital / call emergency" answer; the model is never called, and the reply is tagged `safety`.
  The match is deliberately broad (English only for now).
- Limits: 6 messages per minute and 60 per day (429 with `Retry-After`). A failed or aborted turn (model down, timeout 45 s, client left, stream dropped) removes the question again, so a retry is clean; streams end with an `error` event.
- The prompt contains only a first name, the stage (when known; never invented) and the language. No due date, phone, contacts or support circle.
- History is kept 365 days by default; the user can choose 7/30/90/365 days or keep until cleared. The worker purges daily. **Decision for you:** if you would rather keep history forever by default, change the default in `models/Account.js`.

### Open from Phase 7
- Triage and unsafe-reply phrases are English only; Yoruba/Hausa/Igbo lists need clinician-reviewed wording.
- Reports of whole accounts (not only content), appeals, and mention notifications are not built.
- Blog media upload (we only validate an external image URL), image alt text and per-language translations of one post.
- Frontend: community and chat screens should use the new endpoints (paging, edit/delete, report/block, `safety` flag, retention settings); admin screens do not exist yet.

## Phase 8 (auth hardening, partner invites, API docs, contract tests) — done

### Problems found (all fixed)
- **Password-reset code could be brute-forced.** The code was 4 digits from `Math.random()`, stored as a plain SHA-256 (reversible with a 10,000-line table), and `reset-password` did not count wrong tries at all, so all 10,000 codes could be tried in minutes.
- **No rate limits anywhere**: login, sign-up, reset, invite lookup.
- **Account enumeration**: login, forgot-password and admin login said "no account with this email".
- **Refresh tokens**: two refreshes at once both succeeded; a replayed old token was just "invalid"; two logins in the same second produced the same token. Access tokens kept working after logout, logout-all or a password change until they expired. Suspended users could still sign in and refresh.
- **Partner invites**: the code was `AYOMAMA` + 4 digits (9,000 possibilities, guessable); the public lookup returned the mother's **email**; two partners could register with the same code at once; "accept" didn't link anything; a new invite silently overwrote the old one; no list, cancel, or unlink.
- Passwords: minimum 6, no maximum (bcrypt silently ignores everything after 72 bytes); bcrypt cost 10.

### Sign-in and sessions (`/auth`)
- `POST /login`, `/admin/auth/login`: one answer for "unknown email" and "wrong password" (401 `invalid_credentials`, same timing). 5 wrong passwords lock the account 15 minutes (429 `account_locked`, `Retry-After`); a correct login resets the count. Limits: 12/15 min per email and 40/15 min per network address.
  Suspended accounts get 403 `suspended` after a correct password.
- **Sessions:** every login is a session. The access token carries the session id, and the server checks it on every request, so logout, "end this session", logout-all, password reset and suspension take effect **immediately**. Up to 5 sessions per account.
  `GET /auth/sessions`, `DELETE /auth/sessions/:id`, `POST /auth/logout`, `POST /auth/logout-all`.
- **Refresh rotation:** each refresh token works once. Reusing an old one (401 `reused`) revokes every token from that login and writes an `auth.refresh_token_reuse` audit event. The app must always store the newest refresh token; a request that is retried after a lost response can sign the user out (they simply sign in again).
- **Change password** `PATCH /me/password`: signs out every OTHER device, keeps this one, and sends an `account_security` notice (email is mandatory for that category). 10/hour.
- **Password rules:** 8–72 characters, at least one letter and one number (sign-up, reset, admin creation, change). Login still accepts any password so existing accounts can sign in.

### Password reset
- Always answers 200 with the same text, whether or not the account exists (and the email is sent in the background so timing doesn't reveal it). 3 codes/hour per email, 60-second cooldown.
- Code from a cryptographic random generator, stored as an HMAC bound to the email, compared in constant time, valid 10 minutes, **5 tries in total across verify + reset, counted atomically** (parallel guesses can't beat it), burned after the fifth miss, single use, and a successful reset ends every session and clears any lock.
- Length is 4 because the app's input has 4 boxes. **To move to 6 digits:** set `OTP_LENGTH=6` on the server and pass `length={6}` to `OtpInputRow` in the app; the API already accepts 4–8.

### Partner invites (`/partner-invites`)
- Code `AYO-XXXX-XXXX` (31^8 ≈ 850 billion possibilities, no look-alike characters), stored only as a hash, shown **once** at creation. Old `AYOMAMA1234` invites keep working until they expire. Case and dashes don't matter.
- `POST /` (mother, 5/day) creates one and cancels the previous active one; an optional `invitedEmail` is enforced at sign-up. `GET /` lists her invites (status, last 4 characters) and linked partners. `DELETE /:id` cancels. `DELETE /partners/:accountId` removes a partner's access. A partner can leave with `DELETE /link`. Max 3 partners.
- `GET /:token` (public, 20/15 min per address) returns only the inviter's first name and a masked email hint. `POST /:token/accept` is for an existing partner account (one mother at a time). `POST /auth/register/partner` claims the code atomically: two people submitting together, exactly one succeeds and the loser leaves no account behind.
- The mother is notified when a partner joins; link and unlink events are audited.

### API documentation (`/api/v1/docs`)
- The spec is now **generated from the live routes** (180 operations): parameters, request bodies (from the same zod schemas that validate requests), which routes need sign-in, which roles, and the rate limits. The older hand-written descriptions are kept where they exist.
- `tests/contract.test.js` fails if a route is missing from the docs (or documented but missing), if a reference is broken, if any of the 166 protected routes answers a missing token with anything but a 401 problem, if a mother can reach an admin route, and if invalid input doesn't produce a 422 problem listing the fields.

### Changes the app must make
- Login errors: show one message for 401 `invalid_credentials`; handle 429 `account_locked` / `rate_limited` using `Retry-After`.
- Always call `/auth/refresh` when an access token returns 401, and store the new refresh token each time.
- Partner invite: show the code once; use `GET /partner-invites` to show status afterwards. The preview no longer returns the inviter's email.
- Password fields: 8+ characters with a letter and a number.
- Existing sessions: access tokens issued before this release have no session id and are refused once; the app's normal refresh logic signs users back in.

### Operations notes
- `JWT_SECRET` in the current `.env` is flagged by the server's own startup check as weak or short. It should be a random 32+ character value (changing it signs everyone out once). Not touched.
- Rate limits are stored in MongoDB (`ratelimits`, auto-expiring), so they hold across several API servers. `trust proxy` is already set to 1 hop; if you put more than one proxy in front (for example a CDN and a load balancer), raise it so limits use the visitor's address.
- Set `BCRYPT_COST` only for tests; production uses 12.

### Open
- Email verification at sign-up, 2-factor sign-in for admins, "new device" sign-in notices, and password-breach checks are not built.
- A session list shows the device text only (no location).
