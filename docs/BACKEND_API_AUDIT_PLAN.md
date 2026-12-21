# AYOMAMA backend API audit and implementation plan

This is a code-based audit of the current frontend and backend, prepared for the next backend implementation phase. It describes what exists, what is only shown with local sample data, and the proposed API contract. **No endpoint in the proposed column has been implemented by this document.** All paths below are under `/api/v1`. “Existing” means the route is registered in source, not that its database behavior has passed an integration test.

## Scope and current findings

- Roles: mother (pregnant or postpartum), health worker (with or without clinic), partner linked by invitation, and admin for content/oversight. Do not create duplicate role-specific data stores where one scoped model serves both variants.
- The mother and partner dashboards use `GET /dashboard/summary`; the partner visit list uses `GET /visits`. Health worker dashboards, patient lists, visit lists, add-patient and log-visit screens use hard-coded arrays or delayed success responses. Existing health worker routes do not yet supply the full screens.
- Pregnant and partner emergency screens share a screen that fetches hospitals, but its three-tap alert claims a message was sent without sending one. Family, friend and hospital contacts shown in `components/shared/emergency/data.js` are static. Postpartum emergency uses `useMockEmergency` for contacts and hospitals, and likewise claims an alert was sent without delivery.
- Postpartum home has local checklist and wellness actions and much static content. Pregnant home reads a real summary and writes some dashboard state. Shared data and status rules need alignment across pregnancy, postpartum and partner views.
- `PATCH /dashboard/summary` replaces whole arrays for reminders, nutrition, journal, contacts and checklist with little route validation. This risks lost updates and accidental deletion; move repeated records to item-level APIs.
- Health worker `addHealthLog`/`logCHWVisit` look up patients by ID without confirming ownership by the current worker. `HealthLog` requires history and vital fields that the route marks optional. `CHWVisit.chwId` refers to removed `CHW`; `Visit.userId` refers to removed `User`. Worker visits currently create an `Appointment` whose `ownerMotherAccount` can be a health-worker account, mixing ownership domains. Phone-number matching is not a safe basis to link a patient to a mother account.
- The backend server contains duplicate `/api/v1` route mounting and other repeated setup. Review startup before expanding routes. No database-backed end-to-end verification was performed in this audit.

## Contract rules to settle before implementation

1. All records have stable IDs, created/updated timestamps, a scoped owner, validated inputs and consistent error responses. Use pagination and filters for lists. Mutations must check role and record ownership; a partner's read access follows the accepted mother link.
2. Keep health worker patient records distinct from mother accounts until the mother approves a scoped care-team invitation. Do not merge by phone number. Multiple workers may share care under mother-granted access, with a named lead worker, membership status, author attribution and immediate revocation. The exact approval mechanism below is a proposal awaiting confirmation.
3. Patient, health-log, journal and emergency records use soft deletion with deletedAt, deletedBy and reason; active reads exclude them. A protected history/audit view preserves prior versions and access events. Restoration and permanent retention/deletion rules still need policy decisions.
4. Never report an emergency alert as delivered until the delivery provider confirms it. The app should always show a local call option even when location, network, or alert delivery fails. No API can place a phone call merely because the client opened the dialer.
5. Partners may view the mother-shared dashboard, checklist, reminders and appointments after accepting an invite. They may send a check-in or update to the inviting mother; this creates a separate partner update, not a direct edit of her health records. They manage their own profile and devices.
6. Model each pregnancy separately and allow multiple babies per pregnancy (including twins), plus historical pregnancies. Baby name, preferred nickname, birth details and status belong to each baby record. Do not silently use a nickname as the legal name or invent stage/medical information when dates are missing.

## Endpoint inventory: authentication and accounts

| Action | Existing | Proposed work and verification |
| --- | --- | --- |
| Register mother, partner, worker | `POST /auth/register/{mother,partner,health-worker}` | Validate role-specific fields, email uniqueness, invitation acceptance, partial failure cleanup; test each subtype and duplicate email. |
| Login, refresh, logout, current account | `POST /auth/login`, `/refresh`, `/logout`; `GET /auth/me` | Test expired/revoked tokens, concurrent refresh, wrong-role sign-in, blocked account, reinstall, multi-device logout; add `POST /auth/logout-all` if multi-device revocation is required. |
| Password recovery | `POST /auth/forgot-password`, `/verify-reset-otp`, `/reset-password`; `PATCH /me/password` | OTP expiry, attempt limits, resend/rate limiting, one-time use, session invalidation; never reveal whether an email exists. |
| Profile and language | `PATCH /me/profile`, `/me/language`; `GET /auth/me` | Make role-specific validation explicit, support clearing optional fields, profile image ownership, date validation; expose `GET /me/profile` only if `/auth/me` is insufficient. |
| Onboarding and transition | `PATCH /me/onboarding`, `/me/mother-type` | Persist drafts safely, validate stage transitions, preserve prior pregnancy data, require birth details only when appropriate; define resume and completion tests. |
| Account closure | None | Proposed `POST /me/deactivation-request` and `DELETE /me` only after retention/privacy and linked-partner/clinical-record behavior are agreed. Do not hard-delete medical history by default. |
| Partner invites/link | `POST /partner-invites`; `GET /partner-invites/:token`; `POST /partner-invites/:token/accept` | Add `GET /partner-invites` (active/past), `DELETE /partner-invites/:id` (revoke), `GET /partner-link`, `DELETE /partner-link` (unlink) after consent and access rules are agreed. Expired/reused/wrong-email/revoked invites must fail predictably. |
| Notification devices/feed | `GET /me/notifications`; `POST /me/notification-tokens`; `DELETE /me/notification-tokens/:id` | Add `PATCH /me/notifications/:id/read`, `POST /me/notifications/read-all`; paginate feed, deduplicate device tokens, handle opt-out. |

## Endpoint inventory: mother, baby, dashboards and modals

| Resource / screen | Existing | Proposed CRUD / behavior |
| --- | --- | --- |
| Mother and partner dashboard | `GET /dashboard/summary` | Keep as a role-aware projection; include explicit stage, baby display name, due/birth dates, checklist/reminder counts, next visit, partner link, and source/update times. Never show placeholder medical values as measurements. |
| Mother profile and baby details | `PATCH /me/profile` carries babyName, nickname, birth date/weight/hospital; `GET /auth/me` | Replace single-baby profile writes with scoped `GET/POST /me/pregnancies`, `GET/PATCH /me/pregnancies/:id`, and `GET/POST /me/pregnancies/:id/babies`, `GET/PATCH/DELETE /me/pregnancies/:id/babies/:babyId` (soft delete). Avoid duplicate conflicting writes through generic dashboard update. |
| Due date / birth transition | `PATCH /me/profile`, `PATCH /me/mother-type` | Use one validated `POST /me/pregnancies/:id/birth-events` with one or more babies, which changes stage atomically; support a partial birth record and later correction without inventing names. Support correction with `PATCH /me/pregnancies/:id/birth-events/:eventId` and preserve prior values in history. |
| Daily checklist | `PATCH /dashboard/checklist/:itemId/toggle`; `PATCH /dashboard/summary` array | Add `GET/POST /me/checklist-items`, `PATCH/DELETE /me/checklist-items/:id`; use `PATCH .../:id` with desired completed value and date, not a non-idempotent toggle. Define daily reset/history and who may edit. |
| Medication reminders | Whole-array `PATCH /dashboard/summary` | `GET/POST /me/medication-reminders`, `GET/PATCH/DELETE /me/medication-reminders/:id`; validate schedule/time zone, enabled state, expiry and notification job. Do not prescribe dosage in backend defaults. |
| Vitals | `PATCH /dashboard/summary` vitalsOverview | `GET/POST /me/vitals`, `GET/PATCH/DELETE /me/vitals/:id` for history; latest value belongs in dashboard projection. Define units, measurement time, provenance and correction policy. |
| Nutrition plan and meals | Whole-array `PATCH /dashboard/summary` | `GET/POST /me/nutrition-plans` or one active plan; `GET/POST /me/meals`, `GET/PATCH/DELETE /me/meals/:id`. Clarify whether plans are user-authored or clinician-authored. |
| Journal | Whole-array `PATCH /dashboard/summary` | `GET/POST /me/journal-entries`, `GET/PATCH/DELETE /me/journal-entries/:id`; paginate, preserve timestamps, private by default. |
| Wellness/activity | Whole-array `PATCH /dashboard/summary`; postpartum action is local | `GET /me/wellness-activities`, `POST /me/wellness-sessions`, `PATCH/DELETE /me/wellness-sessions/:id` if activity tracking is intended; otherwise keep navigation/content-only actions out of CRUD. |
| Baby development | `GET /dashboard/summary` generates snapshot | `GET /me/baby-development?stage=...` or keep in summary; mark educational content, not measured growth. Cache and use approved content, with fallback when stage date is missing. |
| Visits/appointments | `GET/POST /visits`, `PATCH /visits/:visitId` | Add `GET /visits/:id`, `PATCH /visits/:id/status` (complete/cancel/reschedule), `DELETE /visits/:id` for unsent drafts only; define notification changes and partner visibility. Separate worker clinical visit from mother's appointment. |
| Profile and medical history modals | `PATCH /me/profile` covers some fields | Audit `EditProfile`, `MedicalHistory`, `Security`, dashboard edit modals and postpartum forms field by field; add dedicated medical-history `GET/POST/PATCH/DELETE /me/medical-history` only if users can manage structured entries. Keep security actions in auth routes. |

## Endpoint inventory: healthcare professionals

| Resource / screen | Existing | Proposed CRUD / behavior |
| --- | --- | --- |
| Dashboard | `GET /healthworker/dashboard`, `GET /healthworker/upcoming` | Replace sample stats, lists and progress with owned records. Define safe/monitor/urgent as latest status per patient, not all historical logs. Include patients needing attention, upcoming and recent visits, weekly target source and period. |
| Patients | `POST /healthworker/patients` | Add `GET /healthworker/patients?query=&stage=&risk=&page=`, `GET /healthworker/patients/:id`, `PATCH /healthworker/patients/:id`, `DELETE /healthworker/patients/:id` as archive/unassign by policy. Enforce worker ownership on every ID. Validate phone and prevent duplicates. |
| Link to mother account | None | Proposed `POST /healthworker/patients/:id/link-requests`, `GET /.../link-requests`, `POST /.../:requestId/accept` from mother side, `DELETE /.../link` to revoke. No phone-only auto-link. Decide consent scope first. |
| Health logs and risk | `POST /healthworker/patients/:id/healthlogs` | Add `GET /.../healthlogs`, `GET /.../healthlogs/:logId`, `PATCH /.../healthlogs/:logId` for corrections, guarded archive if policy permits. Validate complete vitals/units and risk enum; record author, observation time and audit trail. |
| Worker visits | `POST /healthworker/patients/:id/visits` | Add `GET /healthworker/visits`, `GET /healthworker/visits/:id`, `PATCH /healthworker/visits/:id`, status endpoint and guarded archive/delete. Store patient and worker ID; distinguish planned versus completed visits. |
| Profile | `PATCH /me/profile`; `GET /auth/me` | Validate clinic/facility fields separately for with-clinic and without-clinic workers. Preserve clinic type. Support worker notification settings. |
| Patient detail and attention queue | No read endpoint beyond dashboard | Feed `motherInfo`, patient list, visits, risk timeline, medical history and next visit with scoped reads. Pagination, search and empty states must match the frontend. |

## Endpoint inventory: emergency and communications

| Scenario | Existing | Proposed behavior |
| --- | --- | --- |
| Contact management | Mother `PATCH /me/profile` or `/dashboard/summary` replaces contacts; partner/postpartum UI has static/mock contacts | `GET/POST /me/emergency-contacts`, `GET/PATCH/DELETE /me/emergency-contacts/:id`; validate contact name/phone, owner, order and consent to notify. Require each active contact to have at least one reachable, consented channel (valid phone for SMS, email address, or registered app account with push token); a push token alone can disappear, so request a fallback phone or email when possible. Let the mother specify channel preference and verify details where feasible. |
| Nearby facilities | `GET /emergency/hospitals?latitude=&longitude=` uses Overpass | Validate coordinates, timeout, category, usable phone, deduplicate, distance calculation and empty results. Return location quality/source; do not imply facilities are verified or currently open. Test permission denied and service unavailable. |
| Trigger alert | None; UI falsely shows success | Proposed `POST /emergency/alerts` with idempotency key, selected contact IDs, optional coordinates and explicit user confirmation; dispatch SMS, push and email concurrently to every selected contact with a valid, consented destination for that channel; respond with queued/failed state, never “delivered” prematurely. Avoid requiring location. |
| Alert delivery/read | None | `GET /emergency/alerts/:id`, `GET /emergency/alerts` and delivery statuses per recipient and per channel (`queued`, `accepted`, `delivered` where confirmed, `failed`, `unknown`); worker/partner notifications only after access consent. Add cancellation only while queued if provider supports it. Log attempts; rate limit and prevent repeated triple taps from generating duplicates. |
| Calls and directions | Client `tel:` and external map links | No server create endpoint for dialing. Return contact/facility phone or map coordinates; client opens dialer/maps and reports failure locally. |
| Offline or no signal | None | Keep local contact call actions visible; show clear alert-not-sent state and retry without claiming delivery. Add an emergency guidance fallback reviewed by domain experts. |
| Community and chat | Existing post/thread/message/like/follow routes; `GET/POST/DELETE /chat/messages` | Include community and AI chat in this backend phase: paginate posts/threads/messages; add scoped edit and soft-delete for own posts/comments/messages, report/block/moderation queues, AI chat session history and retention controls, streaming failure handling and usage limits. Do not expose private clinical details to community. |
| Blog/admin | `GET /blogs`, admin `GET/POST/PATCH /blogs/admin` | Include admin content in this phase: add `GET /blogs/:slug`; admin publish/archive via PATCH, guarded soft `DELETE` and restore; content versions, scheduled publication, image/media validation and role-based audit logs. No mobile write route for public blogs. |

## Delivery order and acceptance checks

1. **Baseline and security:** run backend syntax/tests, remove duplicated route registration, map frontend fields to schemas, fix patient ownership checks, model refs and CHW/Appointment separation. Verify forbidden cross-worker and cross-mother IDs, malformed ObjectIds, missing profile, missing DB and standardized responses.
2. **Auth and identity:** exercise all role registrations, login/refresh/recovery, partner invitation and onboarding resume; add account/device actions where approved. Use local test accounts and a test DB; no production data.
3. **Mother and partner data:** normalize baby/profile state, checklist, reminders, vitals, nutrition, journal and visits; maintain summary projections. Verify create → list/detail → edit → delete/archive for every collection and partner read restrictions.
4. **Healthcare data:** replace mocked patient and visit screens with worker-scoped APIs, repair risk aggregation and consent linking. Test pagination, filters, ownership, invalid records and missing fields.
5. **Emergency:** contact CRUD, facility lookup, delivery adapter and status. Simulate provider success/failure, duplicate tap, denied location, offline, empty contacts and cancellation. Never show delivery success on a queued request.
6. **Notifications, content and messaging:** implement event preferences, channel delivery/outbox, partner check-ins, community moderation, AI chat history, admin blog content and the AYOMAMA template set. Verify provider failures, opt-outs, role visibility and delivery receipts.
7. **Cross-screen integration:** replace sample data in mother/postpartum, worker and partner dashboards; confirm notifications, loading/empty/error states, no stale dates or placeholder names, and iOS/Android flows. Add API contract tests and route-level integration tests with a test database.
8. **Documentation:** update OpenAPI schemas and example requests/responses per role; include migration notes for existing profiles and linked records. Record any remaining content-only UI actions separately from CRUD.

## Decisions needed before implementing APIs

1. Approve or amend the proposed mother-controlled worker invitation, scopes and lead-worker model below.
2. For emergency contacts, is one reachable channel mandatory with a second channel encouraged, or should SMS **and** email both be mandatory for every contact? Push requires an app account and device token.
3. Should emergency messages include only a request for help and optional location, or any health details? Recommendation: no medical details by default.
4. What retention period and who can restore soft-deleted clinical, journal and emergency records?
5. Can a partner send only a check-in/message, or also a proposed checklist/appointment change that the mother must approve?
6. Should the first release include all community moderation and AI chat history controls, or phase them after core safety and care flows? All are included in overall scope.

## Proposed care-team consent and shared care

**Recommendation for your approval:** a worker searches for an existing patient only after the mother offers a short-lived care code or QR code from her app, or sends a request that the mother must approve in her app. Show the worker's verified name, facility, role, requested access, and expiry before the mother grants access. If the mother has no app account, the worker can keep a separate unlinked patient record; no automatic account linking by phone. A code alone never grants access without her confirmation.

- The mother can approve a worker as **lead** or **care-team member**, see every active worker, and revoke one or all. Multiple workers can share a pregnancy's care. A care-team member can read the granted pregnancy's relevant profile, observations and visits and write their own clinical observations; other pregnancies, private journal and emergency contacts stay excluded unless separately approved. Only the mother may grant or remove members. The lead designation helps coordination, not unrestricted access.
- Grant fields: motherAccountId, pregnancyId, workerAccountId, requestedScopes, grantedScopes, status, expiresAt, grantedAt, revokedAt, grantedBy, and facility snapshot. Every clinical record stores authorWorkerId and source; authorization checks current membership on each request, not just when a token was issued. Emit an audit event for invite, approval, access to sensitive records, correction and revocation.
- Proposed endpoints: mother `POST /me/care-codes`, `GET /me/care-requests`, `POST /me/care-requests/:id/approve`, `POST /me/care-requests/:id/decline`, `GET /me/care-team?pregnancyId=`, `PATCH /me/care-team/:membershipId` (scopes/lead/expiry), `DELETE /me/care-team/:membershipId` (revoke); worker `POST /healthworker/care-requests` and `GET /healthworker/care-team`. Expire codes and pending requests; reject reused codes, self-approval, wrong role and revoked membership.
- Test two workers viewing the same pregnancy, independent authored notes, one worker being revoked while another remains, switching lead, a worker trying another pregnancy, and a linked partner trying worker-only clinical endpoints.

## Pregnancy and baby data model

Proposed `Pregnancy` belongs to one mother and has stage (`pregnant`, `postpartum`, `ended`), dates, status and archivedAt. `Baby` belongs to one pregnancy and has optional legalName, preferredName, birthDate, birthWeight, gender when provided, and status. Do not require a name before birth or treat a size comparison as a measured vital. A mother can have a current pregnancy and historical pregnancies; twins share pregnancyId but have distinct baby IDs. Visits, journal entries, observations and care-team access reference pregnancyId and babyId only where relevant. Migrate existing MotherProfile baby fields into one pregnancy and one baby without overwriting originals; ask the mother to confirm ambiguous history. Dashboard projections summarize the selected pregnancy and show separate baby cards for twins. Soft-delete and restore must not orphan dependent records.

## Partner check-ins and update requests

Proposed `POST /partner-updates` creates a short message/check-in to the inviting mother, with optional type (`support`, `appointment_suggestion`, `checklist_suggestion`), linked pregnancy, and idempotency key. `GET /partner-updates` lists sent/received; `GET /partner-updates/:id` reads one; `PATCH /partner-updates/:id` edits an unsent draft; `DELETE /partner-updates/:id` soft-deletes an own draft or hides an own received item. A suggested appointment/checklist change does not update the mother record until she accepts via `POST /partner-updates/:id/accept`; rejection is explicit. This approval feature is optional pending your decision. Unlinking immediately stops future shared reads and sends.

## Notification preferences, delivery and security screen

The existing Security page only changes a password. Extend it with a separate **Notification preferences** section, per user and per event: emergency alerts, care-team requests/changes, partner updates, visit schedule/reminders, medications, new messages/community activity, account/security events and educational content. Store per-event channel choices (`push`, `email`, `sms` where supported), quiet hours/time zone and device status. Security-critical notices and a user's own emergency action should have explicit policy rather than a single global off switch. Proposed `GET/PATCH /me/notification-preferences`, `GET /me/notification-devices`, `DELETE /me/notification-devices/:id`, plus the existing feed and token routes. Show permission-denied state when OS push is off; preference changes do not re-enable OS permission.

A notification event creates an outbox record, then channel workers send independently with retry limits, idempotency, per-channel attempts and provider callbacks/receipts. `GET /me/notifications` returns user-visible events; `GET /me/notification-deliveries/:id` is a scoped diagnostic view where useful. Dispatching to a provider is not proof the device received a push; reflect receipt and delivery semantics accurately. Audit templates, delivery attempts, costs and failures without storing sensitive content in logs.

## AYOMAMA email template set

Use one responsive AYOMAMA system (logo/wordmark, #006D5B accent, warm neutral background, high-contrast text, plain-text alternative, accessible CTA, footer with why this was sent and support link). Escape all user-provided names and text; keep tokens and codes out of URLs where possible. Create versioned templates with typed variables, preview fixtures, localization placeholders and snapshots. Avoid inserting clinical details into subject lines or lock-screen-visible excerpts.

| Event | Intended recipient and safe content |
| --- | --- |
| Welcome / onboarding resume | Mother, partner or worker; role-aware next step and link. |
| Verification and password reset | Account owner; short-lived code, expiration and unrequested-action guidance. Existing Brevo reset template becomes part of this set. |
| New login, password change, device/session change | Account owner; when/where in broad terms and action if unrecognized. |
| Partner invite, accepted, revoked | Invitee and mother; relationship and access status without health details. |
| Partner check-in or suggestion | Mother; sender and link to review, no clinical data in subject. |
| Care request, approval, decline, expiry, scope change, revocation | Mother and worker as relevant; worker identity/facility and review link. |
| Visit booked, changed, cancelled, due reminder, completed | Mother and consented partner/worker where relevant; minimal appointment detail according to preference. |
| Medication/reminder and care checklist | Account owner; opt-in reminders, no dosage instruction invented by template. |
| Emergency alert, partial failure, delivery update | Selected contacts and initiating mother; urgent request, callback/contact and optional shared location, no private history. Failure email does not substitute for immediate in-app failure state. |
| Community messages, mentions, follow activity | Recipient; generic prompt to open app, moderation controls and opt-out. |
| Admin content publication/moderation and support | Relevant admin/user; decision/status and safe link. |

Existing `src/utils/brevo.js` handles reset OTP while legacy `src/utils/email.js` and `src/jobs/reminderJobs.js` use a separate SMTP path and legacy `Visit.userId`. Consolidate them under one template renderer and delivery interface after provider choice, and migrate the reminder job to the current appointment model. Test every template with missing names, long text, HTML injection attempts, dark mail clients and plain text.

## Full-scope additions to delivery order

Add a **screen-to-contract checklist** for every Expo Router page, including auth, both mother stages, both worker variants, partner, emergency, community, chat, blogs, profile/security, notifications, visits and all edit modals. For each screen record data source, state transitions, API method, role, offline/empty/error state and acceptance test. The upcoming backend work includes community, AI chat, admin content, notifications, visits and the email template set. Schedule the safety and ownership fixes before replacing mock screens; the broader backlog may ship in successive milestones without dropping scope.
