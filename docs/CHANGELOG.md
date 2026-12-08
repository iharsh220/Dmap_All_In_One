# Changelog

## 0.15.1 (2026-12-08): no forced password change
- Login no longer forces "Change your password" for expired (legacy-migrated) or temporary passwords (D-036). Setting `auth.force_password_change`, default false.
- Optional live patch `database/patches/2026-12-08_force_password_change_off.sql` (only makes the setting visible; not needed for the fix).
- Tests: API 477/477 (4 new), DB 52/52.

## 0.15.0 (2026-12-08): live notifications (side popup)
- New work shows up on the panel by itself (D-035):
  - a popup slides in at the side (top on phone), stays ~7 s with a progress bar, hover keeps it, click opens the item;
  - menu badges, bell count and tab title `(n)` update every 30 s and when you come back to the tab;
  - My work and the lists reload by themselves when something new arrives.
- Bell: "Mark all read", icon per kind of update, only in-app rows.
- API: `GET /me/updates`, `POST /notifications/read-all`. The 30-second check is not logged as an API call and does not keep an idle session alive.
- Notification titles in plain words ("New task for you: …") instead of "… -> ASSIGNED". Also used as the mail subject when no template sets one.
- Tests: API 473/473 (13 new), DB 52/52.

## 0.14.0 (2026-12-08): frontend main app, first version
- `frontend/`: vanilla ES modules, no build step, served by the API process at `/digilabs/dmap` (`backend/src/frontend.js`). Purple theme + Instrument Sans as in legacy.
  - PC: sidebar + glass top bar. Phone: bottom navigation + floating "New request" button.
  - Lists: table on PC, cards on phone (D-034), with pins and "Your turn".
- Screens:
  - sign in, with a "5 devices" picker;
  - set password (invite link) and forced password change;
  - My work;
  - Requests / Projects and Tasks / Reviews;
  - New request (3 steps + files);
  - request and task detail: one-tap actions per role, add task + artist picker, submit work with files, ask for changes, deliveries per version, files, comments, timeline;
  - profile: devices, password.
- API:
  - `GET /work-requests/:id/assignees`;
  - detail endpoints return display names + `pinned`;
  - request types return `projectTypeIds`;
  - frontend page / file requests are not logged as API calls.
- Tests: API 460/460 (10 new), DB 52/52. Clicked end to end in Chrome at 1440 / 390 px, no console errors.

## 0.13.0 (2026-12-08): frontend phase, backend part
- Max 5 signed-in devices: the 6th login is blocked with the device list, `logoutSessionId` on login, `GET/DELETE /auth/sessions` (D-030).
- Personal pins: table `user_pins` (migration 013), `GET /pins`, `PUT/DELETE /pins/:type/:id` (D-031).
- Lists: default order pins → waiting for me → open → latest. New `turn=mine`, `pinned=true`, `sort=newest`, `total`, `pinned`, `my_turn`, `status_label` (D-032). `GET /me/summary` for menu badges.
- Live patch `database/patches/2026-12-07_session_limit_pins.sql` (run by the user 2026-12-08).
- Postman: `01 Auth` (devices), `Read` (waiting for me), new folder `15 Me + Pins`.
- Tests: API 450/450 (37 new), DB 52/52.

## 0.12.0 (2026-12-07): legacy data migration (parts 01-08 + 99)
- `database/legacy-migration/sql/01…08, 99`: plain SQL files that the user imports in phpMyAdmin, in order. They read the legacy DB (never changed) and write the new DB, and each one is safe to run again. Parts: users, work requests, tasks, changes, reviews/submissions/metrics, file records, history (audit_logs + status_history, typed passwords redacted), other modules (feedback, leaves, work/weekly reports, field activity, master data, reminder emails). `99_validate.sql` is read only: legacy vs migrated counts, issue summary, sanity checks.
- Time-zone rule: legacy app DATETIMEs are UTC before 2026-04-29 and IST after it, so values after that date get -5:30. Part 01 (users' login/password dates) was corrected to use it.
- `npm run migrate:check-files [-- --record]`: after the legacy `uploads` folder is copied to `storage/uploads/legacy/`, reports missing files.
- Docs: `docs/MIGRATION-RUN.md` (step-by-step guide for the user), `docs/progress/MIGRATION-PROGRESS.md`.

## 0.11.0 (2026-12-07): invite / set-password links

### Added
- `sendInvite: true` on user create.
- `POST /admin/users/:id/send-password-link`.
- Public `POST /auth/password-link/check` and `/auth/password-link/use`, rate limited (D-029).
- Event `USER.INVITE_SENT`; patch `database/patches/2026-12-07_invite_links.sql`.
- Tests: API 413/413 (22 new).

## 0.10.0 (2026-12-07): field force

### Added
- `/field/*` (docs/FIELD.md):
  - HO activity management;
  - field-user view: activities by division + level, doctors by SAP hierarchy;
  - field-user list and own profile.
- Fixes the legacy field security gaps: plain-text passwords, forgeable tokens, hard-coded HO id.
- Postman folder `14 Field`.
- Tests: API 391/391 (22 new).

### Pending (user decision)
- Field-user login by SAP / employee code.
- Activity SSO links.

## 0.9.0 (2026-12-07): dashboard

### Added
- `GET /dashboard` (docs/DASHBOARD.md):
  - requests, tasks, changes, monthly trend, by request type / task type / division, and per-artist numbers;
  - same scope as the lists;
  - logged as `DATA.REPORT_VIEWED`.
- Postman folders `12 Work reports` and `13 Dashboard`.
- Tests: API 369/369 (8 new).

## 0.8.0 (2026-12-07): daily work report

### Added
- `/work-reports` API (docs/WORK_REPORTS.md):
  - own / team list, add, edit, delete, detail with history, CSV / JSON export;
  - work types Task / Changes / Operational, and the admin "Operational" vertical.
- Schema: `work_reports.division_id` and `task_type_id` are now NULL-able, new column `operational_task`, `work_type` ENUM + CHECK.
- MANAGER / CREATIVE_LEAD get `work_report.create` + `work_report.manage`.
- Patch `database/patches/2026-12-07_work_reports_operational.sql`.
- Tests: API 361/361 (23 new), DB 52/52.

## 0.7.0 (2026-12-07): leaves

### Added
- `/leaves` API (docs/LEAVES.md):
  - own / team list, add, edit, delete, detail with history + email status;
  - KPIs and CSV / JSON export.
- Days calculated (Sat/Sun not counted, Half day 0.5), WFH max 2 days, `Optional Leave` day type.
- New permission `leave.apply`. `leave.manage` is now granted to MANAGER and CREATIVE_LEAD (D-027).
- "Leave applied" email through the outbox: To the employee, CC the managers + `LEAVE_CC_EMAIL`.
  - Notifications can now carry CC addresses; the allow list applies to them too.
- Events: `LEAVE.CREATED` / `UPDATED` / `DELETED` (before / after), `DATA.REPORT_VIEWED` / `DATA.REPORT_EXPORTED`.
- Patch `database/patches/2026-12-07_leaves.sql` for an already imported DB.
- Postman folder `11 Leaves`.
- Tests: API 338/338 (46 new), DB 52/52.

## 0.6.0 (2026-12-07): admin log viewer

### Added
- `/admin/logs/:kind` for audit, auth, security, api, errors, data-access and client logs (docs/LOG_VIEWER.md):
  - filters, time window, search, detail;
  - audit detail shows related rows (same correlation id).
- Scope rules:
  - managers see the audit log of their own divisions only, without sensitive events;
  - login / security / API / error logs need tenant scope;
  - always tenant-isolated.
- Every view / export of logs is logged (`DATA.AUDIT_LOG_VIEWED`, `DATA.SECURITY_LOG_VIEWED`, `DATA.AUDIT_LOG_EXPORTED`).
- Audit export, CSV (Excel-safe) or JSON, max 10 000 rows.
- Security summary (`/admin/logs/summary`) and event catalog.
- Retention screen API: view, change days / legal hold with reason (`AUDIT.RETENTION_CHANGED`, `AUDIT.LEGAL_HOLD_CHANGED`), purge runs.
- Postman folder `10 Logs`.
- Tests: API 292/292 (52 new).

## 0.5.0 (2026-12-07): workers (emails + scheduled jobs)

### Added
- Background worker (docs/WORKERS.md, D-026: DB polling, no Redis). It runs inside the API (`WORKERS_IN_API`), or with `npm run worker` / `npm run worker:once` (cPanel cron).
- Outbox → email (Nodemailer 10.6):
  - template subject, escaped HTML layout, "Open in D-Map" link;
  - skip rules: inactive user, opted out, mail disabled, UAT allow list, template off;
  - back-off retry, then DEAD;
  - every attempt in `job_runs`, every email in `notification_deliveries` (masked).
- Scheduler: cron + time zone, one run per slot across processes, catch-up once. Jobs: task auto start 00:01 IST, PMT reminder (off), outbox sweep, grant expiry, session cleanup, idempotency cleanup, log retention purge (`DB_PURGE_USER` optional).
- Admin API `/admin/jobs/...`: scheduled jobs + runs, run now, outbox list / detail / retry, email deliveries.
- `.env`: `SMTP_SECURE`, `MAIL_ALLOWED_RECIPIENTS`, `FRONTEND_URL`, `WORKERS_IN_API`, `WORKER_POLL_MS`, `WORKER_BATCH`. npm scripts `worker`, `worker:once`.
- Postman folder `09 Jobs + Emails`.
- Tests: API 240/240 (53 new).

### Fixed
- `error_logs.level` was written as `warning` (the column allows `warn`). The write failed, so the error was not logged. This affected the attachment "missing on storage" case. `logError` now maps the level.

## 0.4.0 (2026-12-07): comments + files

### Added
- Comments on work requests and tasks:
  - internal or all-parties visibility, threads (replies);
  - edit by author with history, hide by moderator;
  - notifications to the other parties (never internal ones to PMT).
- File upload / list / download / share with PMT / soft delete on requests and tasks:
  - checks: size, extension allow-list, content must match the extension, executables blocked, permission checked before receiving bytes;
  - storage: random storage key + sha256, download always as an attachment, path-traversal guard.
- `multer` 2.5 (multipart uploads). `UPLOAD_DIR` is read from `.env`.
- Postman: folder `08 Comments + Files`, scenario G. newman: 93 requests / 120 assertions / 0 failures.
- Tests: API 187/187 (49 new). See docs/COLLABORATION.md.

## 0.3.0 (2026-12-07): admin API

### Added
- Admin API (`/api/admin/...`, docs/ADMIN_API.md):
  - users: list, detail, create with temporary password, update, activate / deactivate, soft delete, unlock, admin reset, sign out everywhere, division membership;
  - roles, permissions and scoped grants (grant / revoke / history);
  - master data CRUD for 9 types, plus request type → division routing;
  - manager handover: draft, complete, cancel.
- `GET /api/reference/:type`: active lists for dropdowns.
- Guards: admin writes need tenant scope (D-022), temporary password returned once (D-023), last Admin cannot be removed (D-024), no self deactivate / delete / reset, platform access only by platform admins.
- `utils/validate.js` (collects every validation error), `rbac.requireTenantScope` / `visibleDivisions`, `notify.toUsers`.
- Postman: folder `07 Admin`, scenarios E (admin) and F (handover), env var `handlingDivisionId`.
- Tests: API 138/138 (61 new).

## 0.2.2 (2026-12-07)

### Fixed
- Times written by the API (last login, session expiry and last seen, lockout end, password changed and expires) were stored in the machine's local zone (IST, +5:30) instead of UTC. Sequelize formats JS Dates in local time. `utils/db.js` now converts every Date to UTC before binding. This also broke the idle timeout: a "last seen" in the future never expired. Two regression checks were added (API tests 75/75, run with `TZ=Asia/Kolkata`).
- Route templates in `api_request_logs` / `audit_logs` are now always `/api/...`. Before, they were `/digilabs/dmap/api/...` or `/auth/...` depending on the mount, and requests refused by `authenticate` had no route. API tests: 77/77.
- Postman: Login / Change password / id-saving scripts now act only on a successful response. Before, a failed Change password (old token) overwrote the stored `password` with an empty value. Re-checked with newman: 47 requests / 67 assertions / 0 failures.
- Patch `database/patches/2026-12-07_fix_ist_times.sql` moves the admin's wrong times back and revokes the admin's open sessions.

## 0.2.1 (2026-12-07)

### Added
- Postman collection + environment (`docs/postman/`), generated by `scripts/generate-postman.js` (`npm run postman:build`): module folders + runnable scenarios. Checked with newman (47 requests / 67 assertions). See docs/POSTMAN.md.
- Email domain rule `auth.allowed_email_domains` (`@alembic.co.in`), enforced at login (D-020).
- `database/patches/2026-12-07_allowed_email_domains.sql` for the already imported database: adds the setting and changes the admin email.

### Fixed
- `#1267 Illegal mix of collations` in the bootstrap check query when run in phpMyAdmin: the connection collation is now set explicitly (D-021).

## 0.2.0 (2026-12-04): Phase 2, backend session 1

### Added
- Express API (`backend/src`): config, Sequelize connection, request context with correlation ids.
- Logging middleware and services: `api_request_logs`, catalog-checked `audit_logs` / `auth_events` / `security_events` / `data_access_logs`, `error_logs` with redaction.
- Auth: login with lockout, opaque sessions, idle and absolute expiry, logout, me, password change with history, forced change.
- Scoped RBAC checks and list filters.
- Generic workflow engine driven by `workflow_transitions`.
- Work request and task APIs covering the whole PMT → manager → artist → review → change request → R2 cycle.
- Notifications + outbox rows. Idempotency keys. Rate limits.
- `tests/integration/api.test.js` (72 checks); `tests/helpers/sql.js`.
- npm scripts `start`, `dev`, `test:api`, `test`.

### Changed
- `mysql2` moved to dependencies; `.env.example` uses `DB_DIALECT=mysql` and has the new API settings.

## 0.1.0 (2026-12-04): Phase 1, database

### Added
- Folder structure `dmap_allinone/` (frontend, backend/src, database, tests, docs, scripts).
- Database `alembicdigilabs_Digi_dmap_revamp`: 12 migrations, 86 tables, 6 views, 40 triggers, `sp_purge_logs`.
- Multi-tenant platform layer (tenants, settings, features, id sequences, migration ledger).
- Scoped RBAC: 9 system roles, 80 permissions, effective-dated grants, handover tables.
- Workflow: data-driven state machine (26 states, 65 transitions), task revisions, immutable submissions and review decisions, change requests, status history.
- Logging: 183-event catalog, audit/auth/API/data-access/security/error/client/job/email logs, retention policies + purge procedure, append-only triggers.
- Outbox + notifications + email delivery log + cron run log.
- Legacy migration bookkeeping tables; master data generated from the 2 Dec 2026 dump (ids kept).
- `scripts/build-database.js`, `database/legacy-migration/generate-master-data-seed.js`, `tests/integration/database.test.js` (52 checks), validation SQL, grants and bootstrap-admin templates.
- Docs: DATABASE, AUDIT_LOGGING, RBAC, WORKFLOW, MIGRATION, LEGACY_INVENTORY, DECISIONS, REQUIREMENTS, TEST_REPORT, DEPLOYMENT, progress/PHASE-01-DATABASE.
