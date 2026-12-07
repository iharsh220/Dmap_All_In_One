# DMap revamp: status (what is done, what is left)

Last updated: Monday 2026-12-07 (admin API, comments/files, workers and log viewer finished).
Details per phase: `PHASE-01-DATABASE.md`, `PHASE-02-BACKEND.md` (read its "RESUME HERE" first).

## Overall

| # | Part | Status |
|---|---|---|
| 1 | Database (`alembicdigilabs_Digi_dmap_revamp`) | ✅ Done, imported on live cPanel MariaDB |
| 2a | Backend core: auth, logs, RBAC, workflow, work requests, tasks | ✅ Done; 77/77 API tests; tested by the user on the live DB with Postman |
| 2b | Backend admin API (users, grants, master data, handover) | ✅ Done; 138/138 API tests; Postman `07 Admin` + scenarios E/F (docs/ADMIN_API.md) |
| 2c | Comments + attachments | ✅ Done; 187/187 API tests; Postman `08` + scenario G (docs/COLLABORATION.md) |
| 2d | Workers: mail, outbox, scheduled jobs, log purge | ✅ Done; 240/240 API tests; Postman `09` (docs/WORKERS.md, D-026: no Redis) |
| 2e | Admin log viewer API | ✅ Done; 292/292 API tests; Postman `10` (docs/LOG_VIEWER.md) |
| 2f | Reports, leaves, field modules | 🟡 Leaves ✅, Work report API ✅, Dashboard ✅, Field force ✅ core (2026-12-07, 391/391; activity SSO dropped (D-028); deferred by the user: weekly PPT?, pivot Excel?, field login by SAP code?); next: pivot Excel / weekly report (waiting for the user's answers: PPT? pivot at launch?) (see PLAN-2f-2-REPORTS.md), then field modules |
| 3 | Legacy data import (old DB → new DB, plain SQL files run by the user in phpMyAdmin) | ✅ Parts 01–08 + 99 validate done and tested locally (2026-12-07): all counts match, all checks OK, backend smoke test on the migrated data OK. Waiting for the user to run them on live (docs/MIGRATION-RUN.md). See progress/MIGRATION-PROGRESS.md |
| 4 | Frontend | 🟡 Started 2026-12-07. Step A (backend: 5-device limit, pins, "waiting for me" order) ✅ 450/450 API + 52/52 DB tests. **RESUME HERE: docs/progress/PLAN-04-FRONTEND.md** (the user must run patch `2026-12-07_session_limit_pins.sql` on live) |
| 5 | Deployment on cPanel (Node app, UAT then live) | ⬜ Not started |

## Verified on the live DB (2026-12-04)
- `npm start` on port 1005, `/api/health` ok.
- Admin `admin@alembic.co.in` (TENANT_ADMIN): login, forced password change, `me`.
- Postman `90 Scenarios` A–D all green (full lifecycle R1 → changes → R2 → completed).
- Only `@alembic.co.in` emails can sign in.
- All times are stored in UTC.

## Next (in this order)
1. **The user**: run `npm install` (new packages multer + nodemailer) and restart `npm start`. Add the new `.env` keys from `.env.example` (mail + workers). Keep `MAIL_DELIVERY_ENABLED=false` until SMTP details are ready. **Postman import only at the very end** (the user's choice); the collection already has folders 07, 08 and 09.
2. **2f Reports, leaves, field modules**. Invite link ✅ DONE 2026-12-07 (D-029, sendInvite + send-password-link).
3. **Import tool** for legacy data, then the **frontend**, then **deployment** (cPanel cron `npm run worker:once` optional).

## Next session (around 13:00, 2026-12-07, after the 5-hour usage reset)
Plan agreed with the user: 2f does not fit in one half session, so split it:
1. ✅ DONE 2026-12-07: **Leaves**. Was planned as ~20–25% of a session: look at the legacy leave code/tables first (`Dmap_Backend`, read-only), then the API (apply / approve / reject / list / manager mail through the outbox), tests, docs `docs/LEAVES.md`. Tables `leaves*` already exist from phase 1; `.env` has `LEAVE_CC_EMAIL`.
2. **Reports** (~35–45%): work report, weekly report, dashboards, export (logged as `DATA.REPORT_*`).
3. **Field modules** (~25–40%): doctor, field activity (check the legacy size first).
4. Decided: **finish the whole backend first** (2f leaves, reports, field), then the frontend. Before the frontend starts, the user will brief what the frontend must do: wait for that brief.

Before starting: `npm test` must be green (DB 52, API 413; on this Mac run tests with the os.userInfo shim, see TEST_REPORT). Next: **Reports** (2): plan + legacy research + schema gap in `docs/progress/PLAN-2f-2-REPORTS.md` (read it first), then field modules (3). Postman import only at the very end (the user's choice).

## Postponed by the user
See `docs/progress/LATER.md` (do not ask again until the user brings it up).

## Open business questions
Q1–Q7 in `docs/DECISIONS.md` are still open. Legacy behaviour is used until answered.
