# Phase 2: backend API (started 2026-12-04)

## Goal
An Express + Sequelize API on top of `alembicdigilabs_Digi_dmap_revamp` that follows the database contracts: WORKFLOW.md §5 (transitions), RBAC.md §4 (scoped permissions), AUDIT_LOGGING.md (every event logged, secrets redacted).

## State at end of session 1 (Friday 2026-12-04)

**Done and tested** (`npm run test:api`: 72/72 passed; `npm run test:db`: still 52/52):

| Area | What works |
|---|---|
| Config | `.env` loading, Sequelize (mysql2 driver, UTC, pool) |
| Request context | request id + correlation id per call (AsyncLocalStorage), `X-Request-Id` / `X-Correlation-Id` headers |
| Logs | `api_request_logs` (every call, route template, no query values), `audit_logs`, `auth_events`, `security_events`, `data_access_logs`, `error_logs` (every 5xx, redacted stack, fingerprint), `SYSTEM.STARTED/STOPPED` |
| Auth | login (bcrypt, generic error, timing-safe for unknown emails), lockout from tenant settings (5 tries / 30 min), opaque bearer sessions (sha256 stored), idle timeout + absolute expiry, logout, `me`, change password (policy + last-5 history + other sessions signed out), forced change for temporary or expired passwords |
| RBAC | scoped grants: tenant / department / division / project. PMT is matched on the requester division; manager, lead and artist on the handling division. Artists see only their own tasks. List filters are applied in SQL. |
| Workflow engine | generic, driven by `workflow_transitions`: row lock, `row_version` check, transition lookup, permission + scope, reason rule, business rows, status update, `status_history`, audit, notifications + outbox in one transaction |
| Work requests | create / save draft, submit draft, accept, defer, resubmit, reject, cancel (cancels open tasks too), list (scoped, search), detail. System moves: start, complete, reopen. |
| Tasks | create (unassigned / assigned), assign, reassign, artist accept/decline/start/submit, manager approve/reject, PMT approve / request changes, post-completion change, accept change, assign change, hold/resume (back to the saved state), cancel. Revisions R1/R2…, submissions R1.S1…, change requests CR-… |
| Idempotency | optional `Idempotency-Key` header: a double click returns the first answer |
| Rate limits | login 10/min per IP, API 300/min per user (both logged as `SECURITY.RATE_LIMITED`) |
| Notifications | in-app rows + one `outbox_jobs` row each (mail worker not built yet), bell list, mark read |

## Files created this session
```
backend/src/app.js, server.js
backend/src/config/env.js, database.js
backend/src/utils/db.js, context.js, errors.js, redact.js, time.js, handler.js
backend/src/middleware/requestContext.js, apiLogger.js, authenticate.js, idempotency.js, errorHandler.js
backend/src/services/audit.service.js, settings.service.js, auth.service.js, rbac.service.js,
                     sequence.service.js, notify.service.js, workflow.service.js,
                     workRequest.service.js, task.service.js
backend/src/routes/index.js, health.routes.js, auth.routes.js, workflow.routes.js
tests/helpers/sql.js                  (splitter shared by both tests)
tests/integration/api.test.js         (72 checks)
docs/API.md, docs/ARCHITECTURE.md     (filled in), DECISIONS D-015..D-019, CHANGELOG 0.2.0, TEST_REPORT phase 2
```

## Bugs found by the tests and fixed
1. `work_requests.remarks` (not `remark`) and `submissions.comments` (not `comment`): wrong column names. Both were caught because `error_logs` recorded the SQL error.
2. Sequelize returns `[insertId, affectedRows]` for `INSERT INTO`, but `[header, header]` for other writes. `utils/db.exec` now returns the same shape for both.
3. Duplicate-key detection in the idempotency middleware: Sequelize renames the error, so the check now uses `ER_DUP_ENTRY`.

## Session 2 (2026-12-07)
- `.env` filled from the old backend's file. Removed: JWT/refresh secrets (D-016), Elasticsearch (D-013), placeholder reCAPTCHA keys and the old rate-limit keys. Renamed `EMAIL_*` to `SMTP_*`.
- API code reached the real MariaDB 11.4.14 (read-only check).
- Bootstrap admin created by the owner (id 1, `admin@alembicdigilabs.co.in`, TENANT_ADMIN). The check query hit `#1267`; fixed (D-021).
- Owner rule: only `@alembic.co.in` emails are allowed. Added `auth.allowed_email_domains` and enforced it at login (D-020). Patch for the live DB: `database/patches/2026-12-07_allowed_email_domains.sql`. **The owner must put the real admin email in the patch and run it**; until then the admin cannot sign in.
- Tests: 52/52 + 73/73.
- Postman collection (module folders + scenarios A-D) delivered and checked with newman: 47 requests / 67 assertions / 0 failures. docs/POSTMAN.md.
- Admin changed the password through the API. A read-only check found the IST/UTC bug above; it is fixed (0.2.2). The owner must run `database/patches/2026-12-07_fix_ist_times.sql`, which also revokes the session whose token was pasted in chat, and restart `npm start`.
- Owner ran the IST patch: times fixed, the leaked session revoked (`AUTH.SESSION_REVOKED`). A later call with the old token was correctly refused (`AUTH.TOKEN_INVALID`). Route templates in the logs normalised to `/api/...`.
- Bootstrap admin email changed to `admin@alembic.co.in` by the owner (patch run); `npm start` health OK on port 1005.

## RESUME HERE (Monday 2026-12-07)
**Latest status: see `docs/progress/STATUS.md`.** Steps 1–5 below are done (2026-12-07): live DB verified; admin API (docs/ADMIN_API.md); comments + files (docs/COLLABORATION.md); workers (docs/WORKERS.md, no Redis: D-026); log viewer (docs/LOG_VIEWER.md). 292/292 API tests. Next: step 6 (reports, leaves, field modules).

Run `npm install && npm test` first (it needs about 2 minutes and downloads MySQL on first run).

Next steps, in order:
1. **Run the API against your real MariaDB**: create `.env` from `.env.example`, use the bootstrap admin template (`database/seeders/900_bootstrap_admin.TEMPLATE.sql`), then run `npm start` and `curl /api/health`. On cPanel, use the Node.js app (Passenger) with startup file `backend/src/server.js`.
2. **Admin API**: users (create / activate / deactivate / soft delete with `USER.*` events), role grants (`ACCESS.GRANTED/REVOKED`), master data CRUD (`MASTER_DATA.*`), and manager handover (RBAC.md §5).
3. **Comments + attachments** (tables exist: `comments`, `comment_versions`, `attachments`). This includes the upload checks (`SECURITY.UPLOAD_BLOCKED`).
4. ✅ **Workers**: DB-polling outbox, mail worker (`notification_deliveries`), scheduled jobs (`auto_start` at 00:01, `sp_purge_logs`, session cleanup, grant expiry), admin `/admin/jobs` API.
5. ✅ **Admin log viewer API** (`/admin/logs/...`; reading them is itself logged as `DATA.AUDIT_LOG_VIEWED` / `DATA.SECURITY_LOG_VIEWED`).
6. Reports, leaves and field modules (phase 2b), then the legacy import tool, then the frontend.

Open business questions Q1-Q7 in DECISIONS.md still apply.

## 2f-1 Leaves ✅ (2026-12-07)
- API `/leaves` (own / team, KPIs, export, email with CC), D-027, docs/LEAVES.md, patch `database/patches/2026-12-07_leaves.sql`.
- Tests: API 338/338, DB 52/52. Postman folder `11 Leaves` (newman: 0 failures).
- RESUME HERE: read docs/progress/PLAN-2f-2-REPORTS.md, then 2f-2 Reports (work report, weekly report, dashboards, export with `DATA.REPORT_*`), then 2f-3 field modules.
