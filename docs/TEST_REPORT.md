# Test report

## 2026-12-07: admin log viewer (phase 2e)
- `npm run test:api`: **338 passed, 0 failed** (292 before + 46 new for leaves, 2026-12-07).
- Postman (newman): scenarios 91 requests / 118 assertions, then folders 09 + 10 + 11 Leaves + logout 33 / 34, 0 failures.
- New checks:
  - viewing: audit list / filters / search / windows / bad input;
  - view logging: every view and export writes a `data_access_logs` row with filters + count;
  - scoping: manager scoping (own division, no sensitive events, 404 outside), 403 for PMT and for managers on security logs, other tenant invisible;
  - the other logs: auth / security / api / errors / data-access / client lists, error stack only in the detail;
  - summary, catalog;
  - export: CSV export (formula neutralised, quoting) and JSON export;
  - retention: retention + legal hold changes with audit, purge skips a table on legal hold.
- Postman (newman): scenarios 91 / 118, then `09` + `10` + logout 23 / 24, 0 failures.
- Found during the run: nothing, all new checks passed first time.

## 2026-12-07: workers (phase 2d)
- `npm run test:api`: **240 passed, 0 failed** (187 before + 53 new). Fake SMTP transport; no real mail.
- New checks:
  - outbox: full drain, SENT / SKIPPED for each of the 5 reasons, masked deliveries, template subject + link, back-off, retry succeeds, DEAD after max attempts, unknown type DEAD, 2 parallel workers without double sends, crashed-worker release;
  - scheduler: first tick only schedules, 00:01 IST = 18:31 UTC, task auto start by the system, slot not run twice, grant expiry, session cleanup, reminder once per day, failing job logged, purge through "run now";
  - admin jobs API: list / detail / retry / run now, 403 for PMT, manager and platform-wide jobs, 409 / 404.
- Postman (newman): scenarios 91 requests / 118 assertions, then `09 Jobs + Emails` + logout 10 / 11, 0 failures.
- Found during the run:
  - `error_logs.level 'warning'` was refused by the ENUM (also in attachment.service). Fixed by mapping in `logError`.
  - `CALL sp_purge_logs` returned results in a shape `exec()` could not read. The purge now calls the procedure directly.

## 2026-12-07: comments + files (phase 2c)
- `npm run test:api`: **187 passed, 0 failed** (138 before + 49 new). Uploads go to a throwaway temp folder, which is removed at the end.
- New checks:
  - comments: visibility (PMT / creative / unassigned artist / other division), internal comments not sent to PMT, threads, author-only edit + history, moderator-only hide with reason, hidden text masked, COMMENT.* events;
  - uploads: pdf / png accepted with sha256 and random key on disk; refused for renamed exe, extension not allowed, content mismatch, no file, over size (413), unassigned artist (403), PMT "submission" purpose (400); every refusal logged; no temp files left;
  - downloads: PMT cannot see / download unshared files; manager download gives the same bytes with attachment + nosniff headers and is logged; share by manager only, with PMT notification; svg served as octet-stream;
  - delete: soft delete with reason; files of a submission not deletable by the artist; storage key outside UPLOAD_DIR → 400 + SECURITY.PATH_TRAVERSAL.
- Postman (newman): 93 requests / 120 assertions / 0 failures.

## 2026-12-07: admin API (phase 2, session 3)
- `npm run test:api`: **138 passed, 0 failed** (77 before + 61 new admin checks). Run with `TZ=Asia/Kolkata` (UTC check).
- New checks:
  - users: domain rule, temporary password returned once and never in audit_logs, duplicate 409, weak password 400, update / changed fields, detail + `DATA.USER_VIEWED`, list and search, manager sees only own division members, non-numeric id 404;
  - grants: scope not allowed 400, duplicate 409, platform guard 403, time-limited grant, revoke needs a reason, history kept, last-Admin guard 422, no self-deactivate;
  - account lifecycle: reset signs out, deactivate / inactive login refused / activate, unlock + `AUTH.ACCOUNT_UNLOCKED`, soft delete revokes grants and keeps the row;
  - master data: 403 for artist, unknown type 404, department / division create, duplicate 409, update, request-type routing, reference lists hide inactive rows, `ORG.*` + `CATALOG.MAPPING_CHANGED`;
  - handover: successor without manager role 422, reason required, draft finds items, second draft 409, complete moves request + task and revokes the old grant, successor sees the task, both notified, status_history + `ACCESS.HANDOVER_*`, complete twice 422, cancel.
- Postman (newman, throwaway DB): 80 requests / 107 assertions / 0 failures.
- Found during the run: nothing, all checks passed first time.

## 2026-12-07: email domain rule + live database
- `npm test`: DB 52/52, API **73/73** (new check: an `outsider@gmail.com` user with the right password is refused, and the refusal is logged).
- The patch `database/patches/2026-12-07_allowed_email_domains.sql` was tested on a throwaway DB with a phpMyAdmin-like `general_ci` connection. With the `CHANGE_ME` placeholder nothing changes. With a real email the address changes. Running it a second time changes nothing more, and only one `USER.UPDATED` audit row is written.
- Patch run by the owner: admin is now `admin@alembic.co.in`, setting present, `USER.UPDATED` written; `npm start` health = ok (18 migrations).
- Finding: rows inserted through phpMyAdmin (audit ids 2-4) got **server local time (IST)**, not UTC: phpMyAdmin does not keep `SET time_zone` between requests, so `DEFAULT CURRENT_TIMESTAMP` used IST. Those 3 rows are 5 h 30 min ahead (they cannot be edited, because logs are append-only). Templates and patches now start with `SET time_zone = '+00:00'`. Rows written by the API are UTC.
- Real MariaDB 11.4.14 (owner's cPanel): read-only check from the API code connected; 18 migrations, 183 events. The bootstrap admin was created (id 1, TENANT_ADMIN, tenant scope). Its check query failed with `#1267`; this is fixed (D-021).

## Phase 2: backend API, session 1 (2026-12-04)

**Command**: `npm run test:api` (runs `tests/integration/api.test.js`). Same throwaway MySQL 8.4.9 as phase 1. The app runs in-process on a random port and is called over real HTTP.

### Result: 72 passed, 0 failed (`npm run test:db` re-run after the refactor: 52 passed, 0 failed)

| Area | Checks |
|---|---|
| Health / auth | health + DB; unknown email and wrong password give the same generic 401; 5 failures lock the account and then the correct password is also refused; `AUTH.ACCOUNT_LOCKED` and `AUTH.LOGIN_FAILED` are logged; tokens stored as sha256 only; `me` returns roles and permissions; no token or a forged token → 401 |
| Password | a temporary password is flagged; API blocked until it is changed; reusing the same password is refused; after the change, access works |
| Work request | artist cannot raise a request; PMT cannot raise one outside their division; validation details; WR-YYYY-000001 numbering; handling manager notified; manager of another division gets 403; stale `rowVersion` → 409; system-only transition refused; accept |
| Tasks | create assigned / unassigned; request moves to IN_PROGRESS by itself; hold needs a reason; hold → resume returns to the saved state; cancel; another artist cannot accept or open the task; accept → start → submit (R1.S1); double submit with the same Idempotency-Key is replayed and only one row exists; PMT before manager → 422; reject needs a reason; rework → R1.S2; approve; PMT changes need a reason; changes open R2 + CR number; accept change; change assigned to another artist; R2.S1; approvals → COMPLETED; request COMPLETED by itself; change request RESOLVED |
| Read | task detail (2 revisions / 3 submissions / 5 decisions / ≥13 history rows); artist list shows only own tasks; other division sees 0; PMT list; request detail; notifications + mark read; workflow definitions; unknown route → JSON 404 |
| Logs | status_history; audit events for every step; audit row has role, scope, correlation id and route template; security events (denied, scope, invalid transition, stale version, replay); API log row per call with no query strings; detail views in `data_access_logs`; one outbox job per notification; **no password text in any log** |
| Logout | token dead after logout |

### Found and fixed during the run
Two wrong column names, the Sequelize write-result shape, and duplicate-key detection (see progress/PHASE-02-BACKEND.md). The first two were found through `error_logs`, which shows that error logging works.

### Not tested yet
- The API against the real MariaDB server (next step on Monday).
- Behaviour under load and with concurrent users (the row locks are in place, but no load test has been run).
- `npm audit`: 1 moderate advisory in `uuid` < 11.1.1, which comes through `sequelize`. It affects only `v3/v5/v6` called with a `buf` argument. Sequelize uses `v1/v4`, and our code uses `crypto.randomUUID`, so it does not apply here. The only "fix" npm offers is a downgrade to sequelize 3 (breaking). Accepted for now; check again when Sequelize updates.


## Phase 1: database (2026-12-04)

**Command**: `npm install && npm run test:db` (runs `tests/integration/database.test.js`)

**Environment**: throwaway MySQL **8.4.9** server started by `mysql-memory-server` in a temp folder, macOS, Node 24.18.0. No MySQL/MariaDB/Docker was installed on the machine, so **MariaDB 11.4 itself was not tested**. The SQL avoids MySQL-only and MariaDB-only syntax. Import on your MariaDB and run `database/validation/001_schema_checks.sql` to confirm (see "Still to verify").

### Result: 52 passed, 0 failed

| Step | Result |
|---|---|
| Import full build file (242 statements, incl. 40 triggers + procedure) | OK |
| Re-run every seeder a second time (idempotency) | OK, no errors, no duplicates |
| Validation queries | 86 tables, 6 views, 40 triggers, 1 procedure; all InnoDB/utf8mb4; seeds 1 tenant / 9 roles / 80 permissions / 307 role-permissions / 183 events / 26 states / 65 transitions / 42 divisions / 102 task types; 0 rows on every integrity check |
| Bootstrap admin template | OK |

Behaviour tests (each one is an actual INSERT/UPDATE/DELETE against the server):

| Area | Test | Result |
|---|---|---|
| RBAC | grant PMT / two managers on one division | PASS |
| RBAC | duplicate active grant refused | PASS |
| RBAC | tenant scope with non-zero id refused (CHECK) | PASS |
| RBAC | hard delete of grant refused; soft revoke + re-grant works; effective permission listed once | PASS |
| Workflow | two managers on one request | PASS |
| Workflow | revision 2 cannot be `original` | PASS |
| Workflow | same artist twice active on one revision refused | PASS |
| Workflow | submission immutable | PASS |
| Workflow | PMT cannot review before manager | PASS |
| Workflow | manager reject without reason refused; with reason OK | PASS |
| Workflow | second manager decision on same submission refused (duplicate approval) | PASS |
| Workflow | review of stale submission S1 refused after S2 | PASS |
| Workflow | PMT changes without reason refused; PMT "rejected" refused; with reason OK | PASS |
| Workflow | change request without reason refused; with reason opens revision 2 of the same task | PASS |
| Workflow | revision timeline view shows both submissions | PASS |
| History | status_history update/delete refused; task hard delete refused | PASS |
| Comments | edit without saved old version refused; with version OK | PASS |
| Attachments | share flag can change; storage key swap refused | PASS |
| Logs | audit_logs update/delete refused | PASS |
| Logs | auth event + API log inserts | PASS |
| Retention | `sp_purge_logs` deletes only rows past policy, writes `log_purge_runs` + `AUDIT.LOGS_PURGED` | PASS |
| Retention | legal hold keeps 3000-day-old audit row | PASS |
| Retention | purge of non-log table refused; retention < 30 days refused | PASS |
| Outbox | duplicate dedupe key refused | PASS |
| Handover | handover to self refused; valid handover OK | PASS |
| Views | `v_task_board` shows status, waiting_on=pmt, assignee | INFO (checked manually) |

### Verified on the real MariaDB server (cPanel / phpMyAdmin, 2026-12-04)

Build file imported by the owner; `database/validation/001_schema_checks.sql` run in phpMyAdmin. All checks matched:
86 tables / 6 views, 40 triggers, all tables InnoDB utf8mb4, seed counts 1/9/80/307/183/26/65/42/102, integrity checks 1-10 returned 0 rows.

Findings and fixes:
- The validation file failed at first (`#1109 Unknown table 'tenants' in information_schema`): phpMyAdmin switches the current database per query. Fixed by writing every table with its database name.
- The database already existed in cPanel with default collation `latin1_swedish_ci`. Tables were utf8mb4, but the database default was not. Fixed with `ALTER DATABASE ... utf8mb4_unicode_ci` (also added to the build file and as check 3b, which now returns `utf8mb4 / utf8mb4_unicode_ci`).
- An extra procedure `dmap_delete_unused_user` existed (created through cPanel phpMyAdmin, not by this project). It hard-deleted a user from the **legacy** tables `user_divisions` / `users`; in the new schema it could only fail (`user_divisions` does not exist, user hard delete is blocked by trigger). The owner dropped it from the revamp database only; the legacy database was not touched. User removal will be an admin feature (soft delete + `USER.DELETED`) in the backend phase.

### Still to verify (not tested yet)

1. Performance with production-size data (after the legacy import tool exists).
3. Everything above the database (API, UI, migration tool) is not built yet.

## Note (2026-12-07): this Mac has no account entry for the current user id
`whoami` prints only a number, so Node's `os.userInfo()` throws, and mysql-memory-server (the test DB) calls it. This is not a project bug. Run the tests with a small preload that falls back to `$USER`:
`NODE_OPTIONS="--require /path/to/userinfo-shim.js" npm test`
The shim replaces `os.userInfo` with a try/catch that returns `{ username: process.env.USER }`. On a normal machine nothing is needed.
