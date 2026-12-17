# Decisions log

Format: decision, why, alternatives rejected. Newest at the bottom.

## D-001 Multi-tenant (SaaS) from day one
**Decision**: `tenants` table + `tenant_id` on every business and log table; Alembic is tenant 1. System roles, permissions and the event catalog are global; settings, features, retention and custom roles are per tenant.
**Why**: the product is to be built "like a SaaS product". Adding tenancy later means touching every table and query.
**Rejected**: database-per-tenant (heavier operations for a first version; can still be done later because every row already carries `tenant_id`).

## D-002 Keep MariaDB, design new schema from scratch
**Why**: requirement 2 (same dialect) and 5 (normalized, not a clone). Verified compatible SQL also runs on MySQL 8.4.

## D-003 Plain SQL migrations as the source of truth, Sequelize models follow
**Decision**: versioned `.sql` files + one generated import file. Sequelize models (backend phase) mirror the tables and use `sync()` never. A small runner will apply new files and record them in `schema_migrations`.
**Why**: the user asked for a database file to import directly; triggers/procedures/generated columns are clearer in SQL; phpMyAdmin can import it.
**Trade-off**: requirement 5 says "Sequelize models and versioned migrations". The SQL files **are** the versioned migrations; the backend phase will wrap each one in a Sequelize/Umzug migration that executes the file.

## D-004 One task identity, revisions for change requests, immutable submissions
See WORKFLOW.md §1. **Rejected**: copying the task per change (legacy `issue_assignments` duplicated 30 columns and split history).

## D-005 Data-driven state machine
`workflow_states` / `workflow_transitions` tables instead of `if` chains. The admin screen can show the diagram, and tests can enumerate every transition.

## D-006 Scoped RBAC, separate from job titles and from responsibility
See RBAC.md §1. Job roles kept only as HR titles with a *suggested* default role.

## D-007 Database-enforced integrity for audit-critical rules
Triggers for append-only logs, immutable history, current-submission review, comment versions; CHECKs for mandatory reasons. **Why**: the requirement says no duplicate/stale approvals and append-only audit; DB guards also protect against bugs and manual SQL. **Cost**: imports need `DELIMITER` support (all common tools have it).

## D-008 Logs without foreign keys, split by purpose
Business audit, auth, API, data access, security, errors, client events, jobs and email deliveries each have their own table with suitable indexes and retention. **Why**: different volume (API logs are 100× audit logs) and different retention. `correlation_id` joins them.

## D-009 UTC storage
All new timestamps are UTC `DATETIME(3)`; display uses `tenants.timezone`. Legacy mixed IST `DATETIME` and UTC `TIMESTAMP`.

## D-010 Status columns as ENUM
Readable, compact, validated by the DB. Adding a state = migration + seed row (rare, and it should be reviewed anyway).

## D-011 Public UUIDs on main entities
`public_id` in URLs/APIs to avoid guessable numeric ids. Numeric ids stay internal for joins.

## D-012 Task state `UNASSIGNED` instead of `DRAFT`
A task with no active artist (never assigned, or the artist declined) waits on the manager. "Draft" was misleading for the decline case.

## D-013 Elasticsearch removed
FULLTEXT indexes on the searchable text columns + scope filter (requirement 2).

## D-014 Optional future hardening (not done)
- Ship `audit_logs` to write-once external storage (tamper evidence against DBAs).
- Range partitioning of `api_request_logs` / `client_events` by month if volume needs it (requires dropping FKs on those tables, which they already lack).

## D-015 Workflow writes use explicit SQL through Sequelize
Sequelize gives the connection pool, transactions and parameter binding. Workflow services write plain parameterised SQL (`utils/db.js`) instead of model methods, so that row locks (`FOR UPDATE`), `WHERE row_version = ?` and the order of inserts that the DB triggers check stay exact and visible. Simple admin CRUD (next step) will use models.

## D-016 Opaque session tokens instead of JWT
Login returns a random 256-bit token. Only its sha256 is stored, in `user_sessions`. Each request reads the session, so logout, admin revoke, idle timeout and password change take effect **immediately**, which a stateless JWT cannot do. The cost is one indexed lookup per request; Redis can cache it later. `JWT_*` keys in `.env.example` are kept for a possible mobile/SSO flow but are not used.

## D-017 Password policy
At least 10 characters, with letters and digits, and not one of the last N passwords (`auth.password_history_count`, default 5). Expiry comes from `auth.password_expiry_days`. An expired or temporary password still allows sign-in, but only the change-password call works until the password is changed. That way nobody gets locked out without a reset flow.

## D-018 Denials are logged after rollback
A refused action throws an error that carries its `SECURITY.*` event. The error handler writes that event once the transaction has rolled back, so the denial is recorded even though the change was not.

## D-019 Who gets notified
From `workflow_transitions.notify_target`:
- **pmt**: the requester.
- **manager**: the request's managers and the task's responsible manager. If nobody has accepted yet, every MANAGER of the handling division.
- **artist**: the current assignee.
- **all_parties**: all of the above.

The actor is never notified about their own action. Each notification gets one `outbox_jobs` row, deduplicated per event, entity, row version and recipient.

## D-020 Only company email domains (legacy rule kept)
`tenant_settings.auth.allowed_email_domains` = `["alembic.co.in"]`. Legacy allowed registration only for `@alembic.co.in`. The new code applies the rule at **login** too, and `auth.service.assertEmailAllowed()` is there for user creation and registration. A refused login gives the same generic 401 and is logged as `AUTH.LOGIN_FAILED` with reason `other` and `email_domain_not_allowed`. Each SaaS tenant sets its own list; `[]` means any domain.

## D-021 Connection collation = table collation
MariaDB clients often default to `utf8mb4_general_ci`, while the tables are `utf8mb4_unicode_ci`. Comparing a column with a `@variable` then fails with `#1267 Illegal mix of collations`. The build file, the templates and the patches start with `SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci`, and the API connects with charset `utf8mb4_unicode_ci`.

## D-022 Admin writes need tenant scope
Creating or changing users, grants, master data and handovers needs the permission at tenant (or platform) scope. A division-scoped grant only gives read access (`user.view`: members of your divisions). This keeps "admin" a deliberate, organization-wide role. If the business later wants division admins, add a custom role and relax `requireTenantScope` per action.

## D-023 Temporary password is returned once by the API
The mail worker does not exist yet, so a new user's (or reset) temporary password is returned once in the response, for the admin to hand over. It is never stored in plain text or logged: the redaction covers it and a test checks it. The user must change it at first login. When the mail worker is ready, switch to an invite link (`user_tokens.purpose = 'invite'`) and stop returning the password.

## D-024 The last Admin cannot be removed
The last active TENANT_ADMIN cannot be deactivated, deleted, or have that grant revoked (`422 LAST_ADMIN`). Admins also cannot deactivate, delete or reset themselves. This makes sure an organization can never lock itself out.

## D-025 Files: local disk now, checked by content, served only through the API
Files are stored on the server disk (`UPLOAD_DIR`, outside `public_html`) under a random key. The DB keeps the original name and sha256. Each upload is checked by its first bytes, not only by its extension. Downloads always go through the API (permission + scope + visibility) and are sent as attachments, never rendered inline. "Creative side" (who sees internal comments and unshared files) means holding `comment.view_internal` on the record. Virus scanning and S3 / Azure storage are left for later; the columns already exist.

## D-026 Workers poll the database (no Redis)
The outbox and the scheduled jobs are run by a worker that reads the DB:
- `SELECT … FOR UPDATE SKIP LOCKED` for outbox rows;
- a conditional UPDATE on `next_run_at` plus a unique `run_key` for cron slots.

By default it runs inside the API process (`WORKERS_IN_API=true`); `npm run worker` / `worker:once` (cPanel cron) are optional. Reason: cPanel has no Redis, the volume is small (hundreds of mails a day), and the outbox already makes delivery safe. The architecture's Redis / BullMQ line is therefore replaced. Redis can be added later as a faster trigger without changing tables or handlers.

## D-027 Leaves stay records (no approval), access by permission
The legacy leave module only records leaves and emails the employee + managers + a fixed CC; there is no approve / reject step, so the revamp keeps that model (docs/LEAVES.md).

Access is no longer tied to job role ids 1 / 2 / 3. It uses permissions:
- `leave.apply` (new): own leaves;
- `leave.view`: team view, KPIs, export;
- `leave.manage`: write team leaves; at tenant scope also the checker remark.

"Team" = the members (`division_members`) of the divisions the grant covers. An approval flow can be added later as a status column without changing the API shape.

## D-029 Invite / set-password links by email (replaces D-023 when asked)
- `POST /admin/users` with `sendInvite: true` returns **no password**. The user gets an email with a one-time link (7 days).
- `POST /admin/users/:id/send-password-link` sends a new link:
  - `invite` if the user never signed in;
  - otherwise `password_reset` (24 hours).
- The user opens `/set-password?token=…` on the frontend, which calls `POST /auth/password-link/check` and then `POST /auth/password-link/use { token, newPassword }`.

Rules:
- Only the sha256 of the token is stored.
- A newer link closes older ones. A link works once and is checked under a row lock.
- Using a link closes all sessions.
- Password policy and history apply.
- The old password keeps working until the link is used.

The email is sent **at request time, not through the outbox**, so the plain token is never written to the DB (outbox / notifications are readable by admins).
- If sending fails, or mail is disabled or not in the allow list, the answer says `sent: false` + `reason`, and the admin sends a new link.
- Every send is logged as `USER.INVITE_SENT` (masked address, result).
- Bad / used / expired links are logged as `AUTH.TOKEN_INVALID`.

The temporary-password way (D-023) still works when `sendInvite` is not given. The frontend should use invites.

## D-028 No activity single sign-on
The legacy field "activity SSO" (`open_activity` / `sso_check`, table `activity_access`) is not used any more (user, 2026-12-07), so it is not rebuilt or migrated. Activities keep a plain `activity_link`.

Still open (user will decide later):
- weekly report PPT or Excel only;
- pivot Excel at launch or later;
- field-user login by SAP / employee code.

## D-030 Max 5 signed-in devices; the next login is blocked
The user's brief (2026-12-07): "login session 5 allowed"; the 6th login is **blocked** (the oldest is not thrown out).
- Setting `auth.max_sessions` (default 5; 0 = no limit).
- Sessions that ended by time (expired or idle) are closed first and do not count.
- Over the limit the login answers 409 `SESSION_LIMIT` with the device list. The list is only shown after a correct password.
- The user picks a device, and the login is sent again with `logoutSessionId`.
- Count + insert run under a row lock on the user, so two logins at the same moment cannot both pass.
- `GET /auth/sessions` lists the user's devices. `DELETE /auth/sessions/:id|others` signs devices out.
- Events: `AUTH.SESSION_LIMIT_REACHED` (failure_reason `other`, metadata.reason `session_limit`) and `AUTH.SESSION_REVOKED`.

## D-031 Personal pins
- Users pin the work requests / tasks they work on (table `user_pins`, migration 013).
- Pinned items come first in their own lists. Nobody else sees a user's pins.
- A user can only pin what they may see. Max 50 pins per user.
- Events: `USER.PIN_ADDED` / `USER.PIN_REMOVED`.

## D-032 "Waiting for me" first
- Default list order: pins → my turn → open → latest activity.
- "My turn" follows `workflow_states.waiting_on` plus the permission of the next step (`backend/src/services/myTurn.service.js`). Admin (tenant-wide) grants are ignored, otherwise everything would be the admin's turn.
- `?turn=mine`, `?pinned=true` and `?sort=newest` change the list.
- `GET /me/summary` gives the menu badges.

## D-033 Admin panel stays exactly like the legacy one
On 2026-12-07 the user first said "redesign the admin panel too", then changed it the same evening.
- The admin panel must look and work **exactly like the legacy admin panel** (screens, layout, menus), because everyone already uses it. Only the data comes from the new API.
- The new design (D-034, pins, waiting-for-me) is for the work screens (PMT, manager, artist).
- PMT has no admin panel today. Whether to add one is the user's call later (LATER L9).

## D-034 Lists: table on PC, cards on mobile
- One list component renders a table on wide screens and cards on small ones (breakpoint about 768px).
- Every row / card shows the pin star and the "waiting for me" mark.
- Same colours and font as legacy (purple `#491acb`, Instrument Sans).

## D-035 Live notifications: side popup + bell, by polling (2026-12-08)
- The user asked for it: when work arrives, a popup slides in at the side, stays a few seconds, then hides by itself. Mails still go out as before.
- How: the app asks `GET /me/updates?afterId=<last id>` every 30 s while the tab is visible, and at once when the tab comes back. No WebSocket: it works behind Passenger / shared hosting with nothing extra.
- The first call (no `afterId`) only returns the newest id, so old notifications never pop up after sign-in.
- Popup: top right on PC, top on phone, max 3 stacked (more than 3 at once = one "N new updates" card that opens the bell). It hides after 7 s with a small progress bar; hover keeps it open. Click = mark read + open the item.
- The same answer refreshes the menu badges, the bell count and the tab title `(3) My work · D-Map`. List pages and My work reload by themselves; forms and detail pages do not (no lost typing).
- The poll is **not** written to `api_request_logs` when it succeeds (it would be ~1,000 rows per user per day). Failures are still logged.
- The poll does **not** count as activity: it does not move `last_seen_at`, so an idle session still times out.
- Bell: only `in_app` rows (mail rows are for the mail worker). New "Mark all read" (`POST /notifications/read-all`).
- Notification titles are plain words now ("New task for you: TK-2026-000003 Banner resize"), not the technical transition text. Mail subjects use the same title.

## D-036 No forced password change (2026-12-08)
- The user: "password change wala option nahi chahiye, user ke paas baar baar password change karne ka time nahi hoga."
- Cause seen on live: migrated users kept their legacy `password_expires_at`. Many of those dates are in the past, so the 90-day rule blocked them ("Change your password to continue").
- Now: setting `auth.force_password_change` (default **false**; a missing row also means false). When off, neither an expired password nor a temporary password (admin-created user / admin reset) forces a change. Login gives `mustChangePassword: false` and no `PASSWORD_CHANGE_REQUIRED`.
- Users can still change their password from Profile when they want. Invite links (set password) work as before.
- An admin can turn it back on by setting the value to `true` (takes effect within 60 s, settings cache).

## D-037 Request form = legacy fields, new look; edit before accept (2026-12-08)
- The user: "PMT request ka flow Dmap_Frontend jaisa chahiye; pehle title, description, phir linked dropdowns; UI naya, features same."
- Same fields, order, labels and rules as legacy `JobRequestv02_singleform`: project name, description (10–100 words, live counter), brand (max 50), type of work, type of project (list depends on the type of work), "Where do you need this published?" and "Whom are you targeting?" (checkboxes from `brief_options`), files (max 10), "How planned is your request?" (Visionary / Well-timed / Rushed / Delayed = low / medium / high / critical). Submit stays disabled until all is filled; confirm dialogs for Submit and Cancel. After submit the legacy "Project Request Submitted!" screen (team, creative manager, ongoing works).
- Priority shows the legacy names everywhere (lists, detail).
- Not in the legacy form, so left out: due date, remarks, save as draft. Kept one extra: "Which team should do it?" appears only when a type of work has more than one creative team (e.g. Consulting & Advisory); otherwise the team is picked automatically.
- Edit (legacy `?id=` edit of the same form): `PUT /work-requests/:id`, requester only, before a manager accepts. After a defer the page says why and offers "Edit & send again" (save + resubmit; the deferral is marked resubmitted).

## D-038 Leave cover: PMT backup, Creative Lead covers managers (2026-12-08)
- The user: "PMT leave par jaye to date select karega, utna time project backup jisko rakha hoga (apni division me) usko dikhega; manager leave par ho to Creative Lead sambhale."
- PMT backup: the PMT picks a backup and the dates (`access_covers`, max 90 days, no overlapping backups). From `starts_on` to `ends_on` (India dates) the backup sees and handles the requests that PMT raised, with that PMT's rights only (rbac adds a virtual grant `PMT@requester:<absent id>`). Notifications for the PMT also go to the backup. The PMT (or an admin) can remove the backup early. Logged: `ACCESS.COVER_SET`, `ACCESS.COVER_REMOVED`.
- Manager on leave: when **every** active manager of a division has a Full day / Half day leave today (WFH does not count), the division's Creative Lead gets the manager rights for that division for the day (reject, assign manager, cancel task, moderate comments, export, weekly report, audit view) and the manager notifications. No table: it follows the `leaves` table and ends by itself when a manager is back.
- To do (PLAN-04c): backup only from the PMT's own division; logs "done by X on behalf of Y".

## D-039 Profile and My Team (2026-12-08)
- The user: "profile me user ko apna information dikhega, apni team ka list; manager ko apni team ke task / changes ke count; user ko apni team ka information."
- A team = the people who share a division on the same side: requester side (PMT) or creative side (Manager, Creative Lead, Artist). Admin roles are not team members. Artists see their colleagues (Q6 answered: yes).
- My Team (`GET /team`): per division the members, who is on leave today (and their backup), and the workload: open tasks, in review, changes, overdue; for PMT open / waiting projects. Load: 0 tasks = Available, 1–5 = Balanced, more = Overloaded. Member page (`GET /team/members/:id`): contact, numbers, open tasks or open projects. Profile (`GET /me/profile`): my details, divisions, managers, my numbers, leave backup card (PMT).
- Menu: "My Team" for every role (legacy had it).

## D-040 Approval, delete and cancel rights (2026-12-08)
- The user: "1 hi approve chahiye, chahe manager kare ya project manager"; "delete project manager and task manager kar sakta, users and PMT nahi; project cancel PMT kar sakte hai and manager"; "admin ko sab kuch view hai".
- When a task is handled by another division's manager (task manager), ONE manager approval is enough: task manager or project manager, whoever approves first; then it goes to the PMT.
- Delete is always soft (`deleted_at`, who, why; never a real DELETE). Only the project manager, the task manager and admins may delete. Artists and PMT cannot delete.
- Cancel (reason required, everyone told): project = PMT or manager; task and change = manager; PMT may cancel a change they asked for.
- Admin sees everything.

## D-041 Creative Lead = same rights as the manager (2026-12-14)
- User: "jo rights manager ko hai same creative lead ko hai". The role CREATIVE_LEAD now has every permission of MANAGER (seeder 002 copies them last; live patch `2026-12-14_lead_same_as_manager.sql`). The scope stays the lead's own division.
- This replaces the part of D-038 where the lead got the extra manager rights (reject, cancel, ...) only while all managers of the division were on leave. The leave-cover part that still matters: new-request mails and "waiting for me" for the lead while the managers are away.
- Task templates (item 78): a manager / lead saves a template only from the tasks of their own team (`template_divisions` on the project page); the template is kept for that team.

## D-042 D-Map V03: rules for giving, moving and checking work (2026-12-16)
Decided by the user, point by point (C1 to C16 in `progress/PLAN-105-V03.md`).
- **Person and deadline** are always required when a task or change is given. Exception: a task sent to a sister vertical (its manager picks the person).
- **Moving a deadline** needs a reason. Late counts from the newest deadline; the first deadline, the number of moves and the reasons stay visible to managers and admin.
- **Change requests** have no deadline from the requester. The needed-by date stays; the expected delivery date moves and the requester sees it. The requester can cancel a change until the artist starts, and can put that task on hold and start it again.
- **Sending work** needs a file or a link. A note alone is refused, on the screen and on the server.
- **Checking the numbers:** the approver can correct a number (old and new value, who, when and why are kept; the artist is told) or send the work back.
- **Own work:** a manager may approve work they did themselves; it is marked "Self-approved". The requester still approves.
- **Calendar:** requesters cannot pick weekends or company holidays; managers can, with a warning.
- **Names:** the manager side sees every name. The requester sees a name only when the manager does the work, otherwise "Creative team".
- **Notices:** the bell for every action, e-mail only for important steps. Changeable in `tenant_settings`.
- **QC questions:** a pop-up for the manager with "Later" (hidden for 1 hour). From the third "Later" a stronger text is shown.
- **Project started by a manager for a requester:** accepted at once; the requester sees everything and gives the final approval. An unknown requester gets an account and an invite (company e-mail only, D-020).
- **Creative Head:** manager rights in every vertical; notices only for late work, "Say no" and work given to them.
- **Words:** simple English in the main D-Map; "sister vertical" everywhere. Replaces the D-033 / D-037 wording for the request form. The Dashboard keeps its words.

## D-043 Choices made while fixing the open bugs (2026-12-17)
The user asked to fix all open bugs; where a rule was open, the suggested option was taken. The user can change each one.
- **Feedback (B-02):** projects finished in the old D-Map are never asked.
- **Work count (B-09 to B-11):** whole number from 1 to 99,999.
- **Double request (B-18):** the same request of the same person within 15 seconds is one project.
- **Person switched off (B-08):** allowed, but the managers are told; the tasks stay with the person until a manager gives them to someone else.
- **Admin edits (B-34, B-35):** the admin may correct a task, change or request after work has started. Every edit is logged; a new deadline needs a reason.
- **Change delete:** the delete button of a change was removed from the Dashboard. A change is cancelled on the task page, so that its history stays.
- **Old tasks (B-44):** no daily reminder until somebody works on them here (`notify.skip_old_items`, on by default).
- **Drafts (B-38):** only the writer has a draft in the list.
- **Clear notifications:** hides them for that person; the rows stay for the admin.

## D-044 One status and a second status (2026-12-17)
Decided by the user (item 107). Overrides C10 for the status words: the Dashboard uses them too.
- 9 statuses for projects, tasks and changes (see `progress/PLAN-107-STATUS.md`). "Upcoming" = accepted by the artist, start date after today.
- No "Do not accept" button: the manager turns a new request down with "Cancel request" (reason required). Old rejected requests show "Cancelled" with "Not accepted by the manager"; sending back for details stays "More details needed".
- No new drafts for now ("Draft is not required as of now").
- Second status: "Your turn" for everyone who must act; the admin sees "Waiting on"; "Overdue" for everyone.
- Excel: columns Status, Waiting on, Overdue, Days overdue.

## Open questions (business must confirm)

| # | Question | Current default in DB |
|---|---|---|
| Q1 | May PMT see work requests of **other** divisions? | No: own division (legacy rule). Extra division grants make it possible without code changes |
| Q2 | May a Creative Lead approve/reject submissions like a manager? | Yes (legacy role 3 used manager routes); setting `workflow.creative_lead_can_review` |
| Q3 | Manager handover: who chooses the successor, admin only or also the outgoing manager? | Admin only (`handover.manage` is sensitive) |
| Q4 | Cancelling an IN_PROGRESS work request: cancel its open tasks automatically? | Yes per legacy `projectCancellationService`, to verify |
| Q5 | Can a manager **reject** a PMT change request (legacy issue status `rejected`)? | Allowed (transition `change_request.reject`), to confirm |
| Q6 | Should artists see colleagues' tasks in their division? | **Answered 2026-12-08: yes** (My Team, D-039) |
| Q7 | Legacy task status `rejected`: what did it mean in practice? | Mapped to MANAGER_REWORK / UNASSIGNED, to verify on data |
