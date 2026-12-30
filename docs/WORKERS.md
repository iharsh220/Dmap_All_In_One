# Background workers: emails, outbox, scheduled jobs (phase 2d, 2026-12-07)

Code: `backend/src/worker/`
- `index.js`: loop and `--once`;
- `outbox.js`;
- `notifications.js`;
- `scheduler.js`;
- `jobs/index.js`.

Also used: `services/mail.service.js`, `utils/cron.js`, and the admin API in `services/admin/jobs.service.js`.

Tables (from phase 1): `outbox_jobs`, `job_runs`, `notifications`, `notification_deliveries`, `notification_templates`, `notification_preferences`, `scheduled_jobs`, `scheduled_job_runs`, `log_retention_policies`, `log_purge_runs`.

## How it runs (D-026: no Redis)
The worker reads its work from the database. Nothing extra needs to be installed.

| Way | How | When to use |
|---|---|---|
| Inside the API (default) | `WORKERS_IN_API=true`. `npm start` also runs the loop: every `WORKER_POLL_MS` (5 s) it runs the scheduler tick, then the outbox drain. | Simplest. Enough for one cPanel Node app. |
| Separate process | `npm run worker` (loop) | When the API runs several instances, or the worker should be separate. Set `WORKERS_IN_API=false` in the API. |
| cPanel cron | `npm run worker:once` every minute (one pass, then exit) | Backup for when Passenger puts the idle API to sleep, so nothing waits until the next visitor. |

All of these can run at the same time without doing the same work twice:
- **Outbox**: `SELECT … FOR UPDATE SKIP LOCKED` means a row is taken by one worker only.
- **Scheduled jobs**: a slot is claimed by moving `next_run_at` (conditional UPDATE). The unique `run_key` (code + tenant + slot time) in `scheduled_job_runs` blocks a second run of the same slot.

## Outbox → email
1. A business transaction (e.g. a task is assigned) writes, **in the same DB transaction**, one `notifications` row per recipient (the bell) and one `outbox_jobs` row of type `notification.deliver`. If the transaction rolls back, nothing is sent. If the mail server is down, nothing is lost.
2. The worker takes due rows (`PENDING` / `FAILED` with `available_at <= now`), marks them `PROCESSING`, and runs the handler.
3. The handler decides about the email:

| Result | When | `notifications.status` | Event |
|---|---|---|---|
| Sent | SMTP accepted | `SENT` | `NOTIFICATION.SENT` |
| Skipped | user inactive / deleted | `SKIPPED` `inactive_user` | `NOTIFICATION.SKIPPED` |
| Skipped | user turned this email off (`notification_preferences`) | `opted_out` | 〃 |
| Skipped | `MAIL_DELIVERY_ENABLED=false` | `mail_disabled` | 〃 |
| Skipped | `MAIL_ALLOWED_RECIPIENTS` set and address not in it (UAT safety) | `not_in_allow_list` | 〃 |
| Skipped | template switched off (`notification_templates.is_active = 0`) | `template_inactive` | 〃 |
| Failed | SMTP error | `FAILED`, retried | `NOTIFICATION.FAILED`, `JOB.FAILED` |
| Dead | still failing after `max_attempts` (5) | `FAILED` | `NOTIFICATION.DEAD`, `JOB.DEAD` |

4. Retry back-off: 1, 2, 4, 8 … minutes (max 60). An unknown job type goes to DEAD at once.
5. Logs:
   - each attempt writes one `job_runs` row (SUCCEEDED / RETRY_SCHEDULED / DEAD);
   - each SMTP attempt writes one `notification_deliveries` row, with the address masked (`ha***@alembic.co.in`);
   - item 213: a notification whose payload has `attach` (screenshots of a reported issue) sends those stored files with the mail (only keys inside UPLOAD_DIR, at most 3);
   - errors also go to `error_logs` (source `worker`).
6. A row left in `PROCESSING` by a crashed worker is released after 10 minutes by the `outbox_dispatch_sweep` job.

### The email
- Subject: from `notification_templates`, where the code is the event code in lowercase (e.g. `task.assigned`). A tenant row overrides the platform row. `{{request_no}}`, `{{task_no}}`, `{{change_no}}` and `{{title}}` are filled in.
- Body: `backend/src/email-templates/` (base.html + notification.html / link.html, all text escaped; logo + banner as inline cid images): heading per event, project card, next step, button = `FRONTEND_URL` (+ `APP_BASE_PATH` if missing) + the notification's link. Link emails (sign-up, invite, password) use the URL the app was opened on when the host is trusted (`utils/appUrl.js`, `APP_HOSTS`).
- The HTML template files of the legacy app (`template_file`) are not used yet. They can be added later without API changes.

### Settings (`.env`)
```
SMTP_HOST=  SMTP_PORT=587  SMTP_SECURE=false  SMTP_USER=  SMTP_PASSWORD=
MAIL_FROM="D-Map <noreply@...>"
MAIL_DELIVERY_ENABLED=false        # true only where mail should really go out
MAIL_ALLOWED_RECIPIENTS=           # UAT: comma list; only these get mail
FRONTEND_URL=https://<host>/digilabs/dmap
WORKERS_IN_API=true  WORKER_POLL_MS=5000  WORKER_BATCH=20
```
Before `MAIL_DELIVERY_ENABLED=true` on UAT, set `MAIL_ALLOWED_RECIPIENTS` to the testers' addresses, so real users get no test mails.

## Scheduled jobs
Rows come from `scheduled_jobs` (seeded). Each has a cron expression and a time zone. `next_run_at` is stored in UTC.

| Code | When | What | Tenant-aware |
|---|---|---|---|
| `task_auto_start` | 00:01 IST daily | **Off since 0.148.0 (item 212):** runs and is logged, but starts no task (summary `skipped: auto start is off`). The artist presses "Start work". Before: `ARTIST_ACCEPTED` tasks with `start_date <= today (IST)` → `IN_PROGRESS` (system transition `auto_start`). Switch back: `AUTO_START_ON` in `worker/jobs/index.js` | yes |
| `pmt_review_reminder` | 09:00 + 17:00 IST Mon–Fri; cron Mon–Sat, but the job skips Saturday, Sunday and regional holidays (summary `skipped_weekend` / `skipped_holiday`, items 33, 88, 182) | PMT (+ their leave backup): "You have not approved N items: ..." with the list (task, round, project). Stops when nothing waits in PMT_REVIEW | yes |
| `deadline_alerts` | 09:30 IST Mon–Sat (item 34) | Task due today / tomorrow / overdue (every day until done) → artist (while the artist holds it) + managers; project due / overdue → PMT + managers. Saturday also covers Monday | yes |
| `hold_check` | 09:15 IST Mon–Sat (item 45) | Task / project on hold 30+ days → managers: resume, cancel or keep on hold (max 3, then resume or cancel). A task stopped by its project's hold is covered by the project alert | yes |
| `pending_reminders` | 10:00 IST Mon–Sat (item 35) | Waiting longer than 24 h: task not accepted (artist + managers), submission not reviewed / PMT changes not accepted (managers), new request not accepted (team managers). After 3 days the team's Creative Lead too | yes |
| `sla_alerts` | 11:00 IST Mon–Sat (item 82) | A step waits longer than its limit by "How planned" (working days, holidays skipped): Delayed / Rushed 1, Well-timed 2, Visionary 3. New request not accepted, review not done, PMT changes not taken -> the team's Creative Leads; artist has not accepted -> the task's manager(s). Twice the limit -> the Super Admin(s) too. Event SLA.BREACHED; never to the PMT | yes |
| `file_expiry` | 02:20 IST daily (item 60) | Files of a project ended 60+ days ago (or re-uploaded 60+ days ago): bytes deleted, `attachments.expired_at` set, `ATTACHMENT.EXPIRED` per file. 7 days before: PMT + managers warned once (`WORK_REQUEST.FILES_EXPIRING`). `files.expire_mode = dry_run` (default) only lists them in the run summary; `on` deletes. By hand: `npm run files:expiry [-- --apply] [-- --project <id>]` | yes |
| `outbox_dispatch_sweep` | every minute | Release rows of crashed workers + drain the outbox | no |
| `role_grant_expiry` | every 15 min | Grants past `valid_to` → closed (`revoked_at = valid_to`) + `ACCESS.GRANT_EXPIRED` | no |
| `session_cleanup` | 03:00 UTC | Expired sessions → `revoke_reason = expired` | no |
| `idempotency_cleanup` | 03:15 UTC | Delete expired idempotency keys | no |
| `upload_cleanup` | every hour at :45 UTC | Item 191: parts of uploads nobody finished are deleted after 24 hours (status EXPIRED); rows of closed uploads forgotten after 30 days | no |
| `log_retention_purge` | 02:30 UTC | `CALL sp_purge_logs` for each retention policy | yes |

Alerts (items 33-35, `worker/jobs/alerts.js`):
- In-app + email. Event codes `PMT.REVIEW_PENDING_REMINDER`, `TASK.DEADLINE_NEAR`, `TASK.OVERDUE`, `WORK_REQUEST.DEADLINE_NEAR`, `WORK_REQUEST.OVERDUE`, `TASK.ACCEPT_REMINDER`, `TASK.REVIEW_REMINDER`, `CHANGE_REQUEST.ACCEPT_REMINDER`, `WORK_REQUEST.ACCEPT_REMINDER` (a user can switch the email off per code in `notification_preferences`).
- No duplicates: one alert per item per person per day (PMT reminder: per half day). Every alert is a `notifications` row; every run a `scheduled_job_runs` row with counts per kind.
- Tenant settings: `notify.pmt_review_reminder_enabled`, `notify.deadline_alerts_enabled`, `notify.deadline_alert_days_before` (1), `notify.pending_reminders_enabled`, `notify.reminder_after_hours` (24), `notify.escalate_after_days` (3), `sla.enabled` (true), `sla.limit_days` (JSON, e.g. `{"critical":1,"high":1,"medium":2,"low":3}`), `sla.escalate_admin` (true). Times = the job cron.
- `notify.skip_old_items` (true): old tasks and projects from the migration get no reminder until somebody works on them in the new D-Map (B-44).
- PMT alerts never name an artist.

Rules:
- A new row (`next_run_at` empty) is only scheduled on the first tick, not run at once.
- A slot missed while the process was down runs **once** on the next tick, not once per missed slot.
- Each run writes one `scheduled_job_runs` row: status, items processed / failed, summary, error, host, duration. A failure also writes `JOB.FAILED` and `error_logs` (source `scheduler`).
- `log_retention_purge` connects as `DB_PURGE_USER` when it is set (`grants.TEMPLATE.sql`: only that user has EXECUTE on the procedure). With one cPanel DB user it uses the app connection.
- To turn a job on or off, or change its time, update `scheduled_jobs` in phpMyAdmin for now (`is_enabled`, `cron_expression`; set `next_run_at = NULL` after changing the time). An admin screen comes later.

- Item 218: every task job leaves out tasks of a Cancelled / Rejected project (`LIVE_WR` in `worker/jobs/alerts.js`): no reminder, alert, weekly overdue mail or digest count for them.

## Admin API
Permissions `job.view` / `job.retry` with tenant scope (TENANT_ADMIN). A tenant sees only its own rows.

| Method | Path | Notes | Event |
|---|---|---|---|
| GET | `/admin/jobs/scheduled` | All jobs + last run (status, counts, error, duration), `tenantAware` | - |
| GET | `/admin/jobs/scheduled/:id/runs` | `?limit&offset`; summary includes `manual` | - |
| POST | `/admin/jobs/scheduled/:id/run` | `reason`. Runs now. A tenant admin may run tenant-aware jobs only, and only for their own tenant; the others need platform scope (`403`). | `JOB.RETRIED_MANUALLY` (action `run_now`) |
| GET | `/admin/jobs/outbox` | `?status=FAILED,DEAD&jobType=&limit&offset`; also `counts` per status | - |
| GET | `/admin/jobs/outbox/:id` | Row + every attempt (`job_runs`) + email deliveries | - |
| POST | `/admin/jobs/outbox/:id/retry` | `reason`. Only FAILED / DEAD (else `409 NOT_RETRYABLE`). Attempts reset, due now. | `JOB.RETRIED_MANUALLY` (before / after) |
| GET | `/admin/jobs/deliveries` | `?status=SENT|FAILED&notificationId=`; masked addresses | - |

## Tests
`npm run test:api`: 240 checks in total, 53 of them for workers. A fake mail transport is used, so no real mail is sent.

What is checked:
- the whole backlog is drained, one mail per SENT notification, masked delivery rows, template subject + link, audit per mail;
- all 5 skip reasons;
- SMTP failure → back-off → second attempt succeeds;
- DEAD after max attempts, with JOB.DEAD / NOTIFICATION.DEAD / error_logs;
- admin list / detail / retry, PMT and division manager refused, 409 on a DONE job;
- unknown job type → DEAD;
- **two parallel workers never send twice**;
- crashed worker released;
- first tick only schedules; 00:01 IST = 18:31 UTC;
- auto start is off: the due run starts nothing, the artist starts the task by hand (item 212);
- same slot not run twice;
- grant expiry, session cleanup;
- reminder at most once per day;
- failing job logged;
- purge through the admin "run now"; tenant admin refused for platform-wide jobs.

Postman: folder `09 Jobs + Emails`.
