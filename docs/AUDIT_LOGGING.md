# Audit & logging: every event is logged

The requirement is: **log every event**. This document lists where each kind of event goes, what is stored, what is never stored, and how long it is kept.

## 1. Where each event goes

| # | Table | What is logged | Written by | Example events |
|---|---|---|---|---|
| 1 | `audit_logs` | Every meaningful business action: create, edit, delete, assign, accept, submit, approve, reject, change request, role grant/revoke, handover, config change, import, migration, purge | API services, workers, scheduler, DB procedure | `TASK.ASSIGNED`, `REVIEW.PMT_APPROVED`, `ACCESS.GRANTED`, `CONFIG.SETTING_CHANGED` |
| 2 | `status_history` | Every workflow state change (work request, task, change request, assignment, revision, handover, master-data request, leave, user) | Workflow service in the same transaction | `task: MANAGER_REVIEW -> PMT_REVIEW (manager_approve)` |
| 3 | `auth_events` | Login success/failure (with reason), logout, refresh, token reuse, lockout/unlock, password change/reset/expiry, email verification | Auth service | `AUTH.LOGIN_FAILED (bad_password)` |
| 4 | `api_request_logs` | Every HTTP call: method, route template, path without query values, status, duration, sizes, user, IP | Express middleware | `GET /api/tasks/:id 200 12ms` |
| 5 | `data_access_logs` | Reads of sensitive records, file downloads, exports, searches, audit-log views | Controllers | `DATA.ATTACHMENT_DOWNLOADED`, `DATA.LIST_EXPORTED` |
| 6 | `security_events` | Permission denied, out-of-scope access, rate limit, CSRF failure, blocked upload, path traversal, invalid transition, concurrency conflict, idempotent replay, suspicious login | Middleware / services | `SECURITY.PERMISSION_DENIED` |
| 7 | `error_logs` | Server exceptions (redacted stack, fingerprint for grouping) | Error handler, workers | `SequelizeDatabaseError` |
| 8 | `client_events` | Browser page views, UI errors, export clicks, viewport | Frontend beacon `/api/client-events` | `page_view /digilabs/dmap/tasks` |
| 9 | `job_runs` | Every background job attempt (start/success/failure/retry/dead) | BullMQ workers | `send_notification attempt 3 FAILED` |
| 10 | `notification_deliveries` | Every email attempt with SMTP result (masked recipient) | Mail worker | `SENT 250 / FAILED 421` |
| 11 | `scheduled_job_runs` | Every cron run with counts (one row per slot; unique `run_key` stops double runs on 2 servers) | Scheduler | `task_auto_start: 14 moved` |
| 12 | `log_purge_runs` | Every retention purge (never deletable) | `sp_purge_logs` | `api_request_logs: 1 520 rows < 2026-09-05` |
| 13 | `migration_runs`, `migration_steps`, `migration_issues` | Legacy import runs, counts per table, orphans/duplicates/unmappable rows | Migration tool | `orphan task_documents.id=88` |

`audit_event_types` is the **catalog** of all 183 event codes (seeder 003). The API must refuse to log a code that is not in the catalog. Adding a feature therefore starts with adding its event codes. Each code says which table it goes to (`log_table`), its severity, whether it is sensitive (auditors only), and whether it sends notifications.

## 2. What every audit row contains

| Field group | Columns |
|---|---|
| When | `occurred_at` (UTC, milliseconds) |
| What | `event_code`, `category`, `action`, `outcome` (success / failure / denied / error), `severity`, `reason`, `error_code` |
| Who | `actor_type` (user / system / scheduler / worker / migration / anonymous), `actor_user_id`, `actor_name` snapshot, `actor_role_code` + `actor_scope_type/id` (the effective role used), `impersonator_user_id` |
| On what | `entity_type`, `entity_id`, `entity_public_id`, `entity_label` |
| Scope anchors | `division_id`, `project_id`, `work_request_id`, `task_id`: a new manager of the division can see this history immediately |
| Change | `changed_fields`, `before_data`, `after_data` (redacted JSON), `metadata` |
| Request context | `correlation_id`, `request_id`, `session_id`, `ip_address`, `user_agent`, `http_method`, `http_route` |

`correlation_id` is created once per HTTP request (or job) and written to every log row, outbox job and notification it causes. One query shows everything a click did:

```sql
SELECT 'audit' src, occurred_at, event_code, outcome FROM audit_logs WHERE correlation_id = ?
UNION ALL SELECT 'status', occurred_at, CONCAT(entity_type,'.',transition_code), to_status FROM status_history WHERE correlation_id = ?
UNION ALL SELECT 'api', occurred_at, CONCAT(http_method,' ',http_route), status_code FROM api_request_logs WHERE correlation_id = ?
ORDER BY occurred_at;
```

## 3. Never logged (redaction rules for the API)

- Passwords, password hashes, tokens (access, refresh, reset, verification), cookies, `Authorization` headers, API keys, SMTP or DB credentials, encryption keys.
- File contents. Only name, size, type and checksum are stored.
- Query-string values in `api_request_logs` (only parameter **names** in `query_keys`).
- Full email addresses in delivery logs (`recipient_masked`, e.g. `ha***@alembic.co.in`).
- In `before_data` / `after_data`, keys matching `/pass|token|secret|hash|cookie|authorization|otp/i` are replaced by `"[REDACTED]"`.

`auth_events.email_attempted` stores the login name typed (needed to detect attacks on an account), never the password.

## 4. Protection

1. **Triggers** (migration 011): `UPDATE` on any log table raises `... is append-only`. `DELETE` raises unless it runs inside `sp_purge_logs`. `status_history`, `review_decisions`, `submissions`, `comment_versions` can never be changed or deleted, and neither can `log_purge_runs`.
2. **DB users** (`grants.TEMPLATE.sql`): the app user `dmap_app` has no `DELETE` on log tables at all. Only `dmap_purge` may `EXECUTE sp_purge_logs`.
3. **Purge leaves proof**: every purge writes `log_purge_runs` and an `AUDIT.LOGS_PURGED` audit row.
4. **Read access is logged**: searching or exporting audit logs writes `DATA.AUDIT_LOG_VIEWED` / `DATA.AUDIT_LOG_EXPORTED`.

Limitation: a database superuser can still drop triggers. Full tamper evidence against a DBA would need an external log sink (e.g. shipping `audit_logs` to write-once storage). This is noted in [DECISIONS.md](DECISIONS.md) as optional.

## 5. Retention (configurable per tenant)

Default policy (`log_retention_policies`, seeder 006). The minimum is 30 days (CHECK constraint). `legal_hold = 1` stops all purging for that table.

| Table | Days |
|---|---|
| `audit_logs` | 2555 (7 years) |
| `auth_events`, `data_access_logs`, `security_events` | 730 |
| `notification_deliveries`, `scheduled_job_runs` | 365 |
| `error_logs`, `job_runs` | 180 |
| `api_request_logs`, `client_events` | 90 |

`status_history`, `review_decisions`, `submissions` are business history and are never purged.

```sql
-- run by cron job log_retention_purge as DB user dmap_purge
CALL sp_purge_logs(1, 'api_request_logs', NULL);
-- change policy (admin screen writes AUDIT.RETENTION_CHANGED)
UPDATE log_retention_policies SET retain_days = 180 WHERE tenant_id = 1 AND log_table = 'api_request_logs';
```

## 6. Useful queries for the admin "Audit log" screen

```sql
-- everything that happened to one task (business + transitions)
SELECT * FROM v_work_request_activity WHERE task_id = ? ORDER BY occurred_at;

-- who approved what this week in division 1
SELECT occurred_at, actor_name, event_code, entity_label, reason
  FROM audit_logs
 WHERE tenant_id = 1 AND division_id = 1 AND category = 'REVIEW'
   AND occurred_at >= UTC_TIMESTAMP() - INTERVAL 7 DAY
 ORDER BY occurred_at DESC;

-- failed logins per account in the last 24 h
SELECT email_attempted, failure_reason, COUNT(*) n, MAX(occurred_at) last_try
  FROM auth_events
 WHERE event_code = 'AUTH.LOGIN_FAILED' AND occurred_at > UTC_TIMESTAMP() - INTERVAL 1 DAY
 GROUP BY email_attempted, failure_reason ORDER BY n DESC;

-- all role grants / revokes (who gave whom what)
SELECT occurred_at, actor_name, event_code, entity_id AS user_id, after_data
  FROM audit_logs WHERE category = 'ACCESS' ORDER BY occurred_at DESC;

-- emails that finally failed
SELECT n.id, n.event_code, n.recipient_user_id, d.attempt_no, d.smtp_code, d.error_message
  FROM notifications n JOIN notification_deliveries d ON d.notification_id = n.id
 WHERE n.status = 'FAILED' ORDER BY d.attempted_at DESC;
```

## 7. Event categories in the catalog

AUTH (16), USER (11), ACCESS (12), ORG (8), CATALOG (7), RATE_CARD (3), PROJECT (3), WORK_REQUEST (15), TASK (14), REVIEW (6), CHANGE_REQUEST (6), COMMENT (3), ATTACHMENT (8: incl. UPLOAD_STARTED + UPLOAD_CANCELLED of uploads in parts, item 191), FEEDBACK (3), DATA (11), SECURITY (10), NOTIFICATION (7), JOB (3), SCHEDULER (3), LEAVE (4), WORK_REPORT (3), WEEKLY_REPORT (1), FIELD (5), MASTER_DATA (2), IMPORT (3), CONFIG (2), AUDIT (3), TENANT (3), SYSTEM (5), MIGRATION (6). The full list with descriptions is in `database/seeders/003_audit_event_catalog.sql`.

## Item 146 events (2026-12-22)
| Event | When | Notes |
|---|---|---|
| `ACCESS.AWAY_SET` | a manager sets or changes "Away" | leads, until, note; the leads get a bell message |
| `ACCESS.AWAY_ENDED` | "I am back" before the end time | |
| `FEEDBACK.ASKED` | admin / Creative Head / manager asks a requester for feedback by hand (old work) | project and / or revision ids, note |

Actions of a covering Creative Lead store `on_behalf_of` `{ type: 'manager_leave', division_id, user_ids, name }` in `audit_logs.metadata` and `status_history.metadata`.

## Item 152 event (2026-12-22)
| Event | When | Notes |
|---|---|---|
| `WORK_REQUEST.DETAILS_CORRECTED` | a manager corrects project details the requester gave wrong | reason, before / after of each field; status_history `details_corrected`; the requester is told (bell + email) |

## Item 153 (2026-12-22): task / change edits
| Event | When | Notes |
|---|---|---|
| `CONFIG.SETTING_CHANGED` (action `help_contacts`) | item 166: an admin saves the "Help required" message / picked people | before / after (message + people ids and names); nothing when nothing changed |
| `HOLIDAY.IMPORTED` | item 168: the Super Admin saves the yearly holiday Excel (Regional + Optional) | before / after (every holiday of the year: date, name, kind), file name, counts added / changed / removed; the preview writes nothing |
| `HOLIDAY.ADDED` / `HOLIDAY.REMOVED` | item 168: now with `kind` (regional / optional) | |
| `LEAVE.CREATED` / `LEAVE.UPDATED` | item 168: `backup_user_id` in after / changed fields, metadata `backup` (name); the backup gets a bell + email | |
| `TASK.UPDATED` | a manager edits a task ("Edit task": name, type, how many, difficulty, instructions, internal) or a change ("Edit change", action `update_change`) | reason required from the app; before / after + changed fields; status_history `task_edited` with one line per field (not shown to the requester); bell to artist + managers. Item 164: unticking internal on a "Closed in old D-Map" task sends it to the requester with metadata `was_closed_in_old_dmap: true` |

## Item 158 (2026-12-23): email log
| Event | When | Notes |
|---|---|---|
| `DATA.REPORT_VIEWED` | admin searches (access `search`) or opens one email (access `view`) on Manage > Emails | resource `email_log`, filters |
| `DATA.LIST_EXPORTED` | Excel of the email log | format xlsx, filters, rows |
| `JOB.RETRIED_MANUALLY` | "Send again" on a failed email | reason "Email <id> sent again: ..." |

## Item 159 (2026-12-23): difficulty of each change
No new event. `TASK.ASSIGNED` / reassign / `assign_change` / `accept_change` carry the change's difficulty in `after.change_complexity`; the status_history row has `metadata.change_complexity { from, to }`. "Edit change" logs `TASK.UPDATED` (action `update_change`) with before / after `complexity` and a timeline line "Difficulty: x → y".

## Item 160 (2026-12-23): changes raised by the manager
| Event | When | Notes |
|---|---|---|
| `CHANGE_REQUEST.RAISED_BY_MANAGER` | step `manager_raise_change` | requester gets bell + email; metadata `raised_from`, `requester_check` |
| `CHANGE_REQUEST.REQUESTER_CONFIRMED` | requester: "Yes, it is needed" | timeline `requester_confirmed`; managers get a bell |
| `CHANGE_REQUEST.REQUESTER_DISPUTED` | requester: "No, not needed" (reason) | timeline `requester_disputed`; `auto_cancelled` true = cancelled at once (+ `CHANGE_REQUEST.CANCELLED`), false = managers + Creative Heads told to decide |
| `CHANGE_REQUEST.DISPUTE_DECIDED` | manager: Continue / Cancel (reason) | timeline `dispute_decided`; cancel also writes `CHANGE_REQUEST.CANCELLED` (`withdraw_change` or `stop_change`); continue tells the requester |

## Item 161 (2026-12-23): answer shared work within 7 working days
| Event | When | Notes |
|---|---|---|
| `REVIEW.EXTRA_DAYS_GIVEN` | manager / admin "Give extra days" (reason) | before / after extra days + allowed; timeline `review_extra_days`; requester bell + email |
| `REVIEW.ACCESS_PAUSED` | reminder job, the first time a share is past its working days | system, once per share (`review_waits.paused_at`); managers bell + email |

## Item 162 (2026-12-23): help tips
| Event | When | Notes |
|---|---|---|
| `PUSH.SUBSCRIBED` / `PUSH.UNSUBSCRIBED` | item 163: alerts turned on / off for a device (turned_off, signed_out, removed, moved_to_other_user) | after: device name, push host (never the push address) |
| `PUSH.SENT` / `PUSH.FAILED` / `PUSH.EXPIRED` | item 163: worker sent a bell row as push alert / a device failed / the push service says the device is gone (removed) | metadata: event_code, devices, sent / failed list; every attempt also in `notification_deliveries` (channel `push`) |
| `PUSH.TEST_SENT` | item 163: Profile "Send a test alert" | after: devices, sent, failed |
| `HELP.TIPS_SEEN` | the tips of a page open (how `shown`, item 196), or the person finishes or skips them; action `reset` for "Show all tips again" | after: page, how (shown / finished / skipped); no bell, no email |

## Item 170 (2026-12-24): keep me signed in
| Event | When | Notes |
|---|---|---|
| `AUTH.LOGIN_SUCCEEDED` | sign in | metadata `remember` (true / false), `remember_days` |
| `AUTH.TOKEN_REFRESHED` | `POST /auth/refresh` gave a new access token | auth_method `refresh_token`; metadata `remember_days`, `repeat_within_grace` (the previous token again within 60 s) |
| `AUTH.REFRESH_REUSE_DETECTED` | an old refresh token used again after 60 s (copy = theft) | outcome denied, failure_reason `token_reused`; session closed (`refresh_reuse`); metadata family |
| `AUTH.SESSION_EXPIRED` | refresh after 90 days without use | metadata reason `remember_days_passed`; session closed (`expired`) |
| `AUTH.SESSION_REVOKED` | refresh by an inactive user | metadata reason `user_disabled` |
| `AUTH.TOKEN_INVALID` | refresh with an unknown / signed-out token | auth_method `refresh_token`. No cookie at all = not logged (every app start without a session asks once) |
| `AUTH.LOGOUT` | sign out with only the cookie (access token had ended) | metadata by `refresh_cookie` |
The refresh token itself is never logged or stored (only its sha256 in `user_sessions.refresh_token_hash`).

## Item 169 (2026-12-24): working days only, "On leave" tags
No new event. A refused weekend / holiday date is a 400 (api_request_logs); the saved changes log as before. `GET /leaves/today` is a read (api_request_logs only, like the other lists).

## Item 172 (2026-12-24): Users list
| Event | When | Notes |
|---|---|---|
| `DATA.LIST_EXPORTED` | Dashboard > Users > Download Excel | resource_type `user`, record_count, filters |
| `USER.UPDATED` / `USER.DELETED` | Edit (now also department, designation, job role, location) / Delete (reason) | as before (before / after, reason) |

## Item 176 (2026-12-24): brand report
| Event | When | Notes |
|---|---|---|
| `DATA.REPORT_VIEWED` | Dashboard > Reports > Brand report is opened / filtered | data_access_logs: resource `brand_report`, access view / search, record_count = rows, filters (page, search, column filters) |
| `DATA.REPORT_EXPORTED` | "Download Excel" of the brand report (By brand + Work sheets) | resource `brand_report`, format xlsx, rows, filters (search, column filters, brands) |

## Item 177 (2026-12-24): change reasons report
| Event | When | Notes |
|---|---|---|
| `DATA.REPORT_VIEWED` | Dashboard > Reports > Change reasons is opened / filtered | data_access_logs: resource `change_reasons`, access view / search, record_count = rows, filters |
| `DATA.REPORT_EXPORTED` | "Download Excel" of the change reasons | resource `change_reasons`, format xlsx, rows, filters |

## Item 178 (2026-12-24): My Team > Next 2 weeks
| Event | When | Notes |
|---|---|---|
| `DATA.REPORT_VIEWED` | a manager / Creative Lead / admin opens the "Next 2 weeks" tab | data_access_logs: resource `team_forecast`, record_count = people, filters (days, from, to) |

## Item 179 (2026-12-24): monthly summary email
| Event | When | Notes |
|---|---|---|
| `DIGEST.MONTHLY` | job `monthly_summary`, 1st of the month 09:00 IST | one bell + email per Super Admin (whole company + one line per division) and per Manager (their divisions); dedupe `monthly-YYYY-MM` per person; deliveries in notification_deliveries; the run in scheduled_job_runs (counts admin / manager) |

## Item 180 (2026-12-24): My Team > Team calendar
| Event | When | Notes |
|---|---|---|
| `DATA.REPORT_VIEWED` | the Team calendar is opened / a month or filter is changed | data_access_logs: resource `team_calendar`, record_count = people shown, filters (month, division, user) |

## Item 213 (2026-12-29): Report an issue (support)
| Event | When | Notes |
|---|---|---|
| `SUPPORT.TICKET_CREATED` | someone reports an issue | after: ticket no, urgency, page, short text, screenshots (name, size, sha256), context (app version, browser, screen, roles, last error id); bell to the Help required people (nobody picked: the admins) + ONE email (0.150.0: To = the one with the Manager role, CC = the others; their own email rows SKIPPED `in_cc`) with the screenshots attached (mail total up to 15 MB, else a link). Replies / reopen by the person: the same one email |
| `SUPPORT.TICKET_RECEIVED` | the same moment, to the person | bell + email "Our support team will help you out" with the ticket number |
| `SUPPORT.REPLIED` | a reply (support team -> the person, the person -> the support team) | after: reply id, by (support / reporter), short text, status; replies are append-only rows in `support_replies` |
| `SUPPORT.STATUS_CHANGED` | In progress / Resolved (support team) or opened again (the person, within 7 days) | before / after status, note, reopened; the other side is told |
| `WHATS_NEW.SHOWN` | item 223: the What's new window was shown (at most once a day) | day, version |
| `ATTACHMENT.DELETED` + `ATTACHMENT.UPLOADED` | item 226: a wrong file deleted or changed ("Change file") by its uploader, the task's manager or admin | reason; before = old name, size, sha256, purpose, delivery, uploader; after = `as` (own / manager / admin), `replaced_by` + `new_name` (old file), `replaces` + `replaces_name` (new file) |
| `DATA.REPORT_VIEWED` | the support team lists every issue or opens someone's issue | data_access_logs: resource `support_tickets` / `support_ticket` |
| `DATA.ATTACHMENT_DOWNLOADED` | a screenshot is opened / downloaded | data_access_logs: resource `support_file` |
| `SECURITY.SCOPE_VIOLATION` | someone opens another person's issue (404) | resource `support_ticket` |
| `SECURITY.RATE_LIMITED` | a 6th report within one hour (429) | resource `support_ticket` |

## Item 214 (2026-12-29): the D-Map helper (chat bot)
| Event | When | Notes |
|---|---|---|
| `DATA.REPORT_VIEWED` | the helper opens (hello) or answers a question / quick button | data_access_logs: resource `assistant`, record_count = cards shown, filters `{ intent, question }` (first 200 characters). The helper only reads, so no other event. |
| `ATTACHMENT.UPLOAD_FAILED` + `SECURITY.UPLOAD_BLOCKED` | a screenshot that is not a picture, too big or fake | as for every upload |
