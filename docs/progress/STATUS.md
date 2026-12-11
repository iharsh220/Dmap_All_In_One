# DMap revamp: status (what is done, what is left)

Last updated: Friday 2026-12-11. **Items 61-67 + 70-72 DONE v0.54.0** (see PLAN-61; patch `2026-12-11_task_others_transfer.sql` to run on live; 18 migrations; API 920/920, DB 52/52). **Item 60 file expiry DONE v0.55.0** (patch `2026-12-11_file_expiry.sql` RUN by the user 2026-12-11, starts in dry run; 19 migrations; API 929/929). **Item 59 DONE v0.56.0**: `npm run migrate:legacy` (dry run) / `-- --apply` (full fresh load), see MIGRATION-RUN.md. All listed items 59-72 are done. v0.56.1: manager sees only the own division's task types (patch `2026-12-11_division_task_types.sql`). v0.57.0 (item 74): a manager can give a task to anyone of the team or to themself (patch `2026-12-11_assign_to_team.sql`). NEW item 73 (linked work: a team waits for other teams' tasks, unlocked + notified when they are approved) in PLAN-73-LINKED-TASKS.md, **planned for Monday 2026-12-14**, not started. Earlier: (item 36 Dashboard done v0.46.0; item 53 app in Dashboard look part 1 v0.47.0; item 54 field login + upload v0.48.0; item 55 universal search + profile tabs v0.49.0; item 56 comments list + comments in search v0.50.0 (no patch); item 57 fix: assigned task opens for a cross-division artist v0.50.1 (no patch); item 58 unread comments count v0.51.0 (patch 2026-12-10_comment_reads.sql run by the user 2026-12-10; 17 migrations). Patch `2026-12-10_field_import_events.sql` run by the user (check = 2). Next: wait for the user's feedback; item 53 DONE v0.52.0. **TO DO before the production launch: item 59 auto-migration of legacy data**, see PLAN-59-AUTO-MIGRATION.md. Also TO DO: item 60, files expire after the project is finished (download disabled, ask the manager by mail), see PLAN-60-FILE-EXPIRY.md. Also TO DO: items 61-69 from the user feedback round (Self/Others on Add task, emails along the flow, compulsory client feedback, Reopen missing for the PMT, transfer on "wrong kind of work", files + deadline on Ask changes, Dashboard end date, task/change dates, actual start/end rule), see PLAN-61-FEEDBACK-ROUND-2026-12-10.md). Reset for testing: patch `2026-12-10_reset_test_data.sql` given to the user (v0.52.2, see RESET-TEST-DATA-2026-12-10.md); not yet confirmed as run. NEW item 70 (bug: "Task not found" JSON on first sign-in with an empty DB), item 71 (PMT reopens changes on a completed project from the project page) and item 72 (change approval shows on the project) added to PLAN-61. Items 68 + 69 DONE v0.53.0 (real start / end dates of tasks + changes; optional patch `2026-12-10_fill_task_dates.sql` for old rows). **Next session: Monday 2026-12-14, items 70, 64 + 71, 67, 62, then 72, 66, 65, 61, 63.**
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
| 2f | Reports, leaves, field modules | 🟡 Leaves ✅, Work report API ✅, Dashboard ✅, Field force ✅ core (2026-12-07, 391/391; activity SSO dropped (D-028); deferred by the user: weekly PPT?, pivot Excel?, field login by SAP code?); weekly report PPT + pivot Excel ✅ 2026-12-10 inside the Dashboard (item 36, v0.46.0); field login by SAP / employee code + upload ✅ 2026-12-10 (item 54, v0.48.0) |
| 3 | Legacy data import (old DB → new DB, plain SQL files run by the user in phpMyAdmin) | ✅ Parts 01–08 + 99 validate done and tested locally (2026-12-07): all counts match, all checks OK, backend smoke test on the migrated data OK. Waiting for the user to run them on live (docs/MIGRATION-RUN.md). See progress/MIGRATION-PROGRESS.md |
| 4 | Frontend | 🟡 Main app first version ✅ 2026-12-08 (login + 5 devices, My work, lists table/cards with pins + waiting-for-me, new request, detail pages with one-tap actions, files, comments, profile). Live notification popups ✅ 2026-12-08 (D-035, see PLAN-04b-LIVE-NOTIFICATIONS.md); No forced password change ✅ (D-036). Request form like legacy ✅ (D-037). My Team + profile + leave cover ✅ 2026-12-08 (D-038/D-039/D-040, v0.17.0, live patch run by the user). Done 2026-12-08 night up to v0.26.0 (project tabs, view-only teammate projects + 2 backups, auto needed-by date, glass UI, flow rule; API tests 600/600, DB 52/52). Items 22-25 ✅ 2026-12-09 (v0.27.0-0.30.0, changes / task to another artist, auto complete, manager picks PMT outputs; API 627/627). Live patch `2026-12-09_output_sharing.sql` run by the user 2026-12-09. 25b ✅ (v0.31.0). 26-28 + 18 ✅ (v0.32.0, task to another division's manager; live patch `2026-12-09_task_delegation.sql` run by the user 2026-12-09). 29-31 ✅ (v0.33.0, legacy step fields, planned vs actual, date rules). 32 ✅ (v0.34.0, project Updates tab). 33-35 ✅ (v0.35.0, alerts + reminders; live patch `2026-12-09_alerts.sql` run by the user 2026-12-09). 48 ✅ (v0.36.0, next step line). 45 ✅ (v0.37.0, hold with limits; live patch `2026-12-09_hold_limits.sql` run by the user 2026-12-09). 37 ✅ (v0.38.0, self sign-up + forgot password). Mail queue + sender names + 30-min links ✅ (v0.39.0, patch `2026-12-09_link_expiry.sql` run by the user 2026-12-10). 50 + 51 + 52 ✅ (v0.40.0, email templates, links follow the app URL, sign-up division dropdown; API 722/722). 49 ✅ (v0.41.0, raw file on request; patch `2026-12-09_raw_files.sql` run by the user 2026-12-10). 46 ✅ (v0.42.0, asset complexity; patch `2026-12-09_task_complexity.sql` run by the user 2026-12-10). 47 ✅ (v0.43.0, QC questions; patch `2026-12-09_qc_feedback.sql` run by the user 2026-12-10). Timeline table + TAT report ✅ (v0.44.0, no DB change). 36 Dashboard (exact legacy admin panel copy, D-033) ✅ 2026-12-10 (v0.45.0 + v0.46.0, all pages live, see PLAN-36-ADMIN-PANEL.md; patch `2026-12-10_dashboard_events.sql` run by the user 2026-12-10; server needs `npm install`). **Next: NEW 53, whole app in the Dashboard look (PLAN-04c).** |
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
