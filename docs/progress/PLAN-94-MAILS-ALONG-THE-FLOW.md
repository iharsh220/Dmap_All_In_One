# PLAN-94: Mails at every step of the flow (many mails are not going)

Status: **DONE v0.58.0 (2026-12-14)**.

## What the user asked
Many mails are not going out. Mail is important: without it the PMT, the manager and the artist do not know that something came to them.
Every step below must send a mail:

| Step | Mail to |
|---|---|
| New project (work request) | manager(s) of the division (+ CC, item 91) |
| Task assigned | artist |
| Artist submits the task | manager (to review) |
| Manager approves | PMT (to review) |
| Manager asks for changes (rework) | artist |
| PMT asks for changes | manager |
| Change assigned | artist |
| Change submitted | manager, then PMT after the manager approves |

## What the code does today (checked 2026-12-11, v0.57.0)
- Every step above **creates** a notification (bell + mail row in the outbox): `database/seeders/004_workflow_definitions.sql` `notify_target` (submit → manager, manager_approve → pmt, manager_reject → artist, pmt_request_changes → manager, assign → artist, ...).
- The mail worker `backend/src/worker/notifications.js` can still **skip** the mail. The reasons are saved in `notifications.skip_reason`:
  1. `mail_disabled`: `MAIL_DELIVERY_ENABLED` is not `true` in `.env` (the default is false, so NO mail goes). Most likely cause.
  2. `not_in_allow_list`: `MAIL_ALLOWED_RECIPIENTS` in `.env` is set, so only those addresses get mail.
  3. `pmt_in_app_only`: item 62 (user decision 2026-12-10). The PMT gets a mail only for WORK_REQUEST.ACCEPTED, REVIEW.MANAGER_APPROVED, WORK_REQUEST.TRANSFERRED and FILES_EXPIRING; every other PMT step is bell only. **The new request needs the PMT to get more mails, so this rule changes.**
  4. `opted_out`: the user switched that mail off in their preferences.
  5. `inactive_user`.
- Also check that the worker process (`npm run worker` / pm2) is running on the server, otherwise the outbox is never sent.

## Step 1 Monday: find the real reason (read-only query, the user runs it in phpMyAdmin)
```sql
SELECT n.event_code, n.status, n.skip_reason, COUNT(*) AS n
FROM alembicdigilabs_Digi_dmap_revamp.notifications n
WHERE n.created_at >= UTC_TIMESTAMP() - INTERVAL 3 DAY
GROUP BY n.event_code, n.status, n.skip_reason
ORDER BY n.event_code, n.status;
```
- Many rows with status `PENDING` = the worker is not running.
- `SKIPPED` + `mail_disabled` = set `MAIL_DELIVERY_ENABLED=true` (the user edits `.env`, never Claude).
- `SKIPPED` + `pmt_in_app_only` = the item 62 rule; change it (below).
- `FAILED` / `DEAD` = SMTP problem; look at `notification_deliveries`.
- An event of the table above missing completely = a code gap; fix it.

## Step 2: changes (draft)
- Widen `PMT_EMAIL_EVENTS` (or remove the item 62 rule): the PMT also gets a mail when work is sent to them for review, on changes done, and on the project completed. Ask which ones.
- Check each row of the table with an API test: one outbox mail per step, to the right person (manager / artist / PMT), the change steps included (change assigned, change submitted, change approved).
- Check the "change assigned" step sends to the artist (`assign_change`), and "change submitted" to the manager.
- Mail text says clearly what to do: "New task for you", "Review this work", "Changes asked: ...", with the button to open it.
- Chrome + mail log check in the demo (mail log only, no real sending).

## Open questions (ask Monday)
1. PMT: a mail for every step, or a list (e.g. work ready for your review, project completed, change done)?
2. Keep the bell-only rule for small steps (task started, accepted by artist)?

## Log
- 2026-12-11: listed from the user's request; code checked: the steps create notifications, the mail can be skipped by the 5 reasons above.
- 2026-12-11: the user ran the query. SENT: TASK.SUBMITTED, REVIEW.MANAGER_APPROVED, REVIEW.PMT_CHANGES_REQUESTED, TASK.ACCEPTED, WORK_REQUEST.CREATED/COMPLETED, QC.ASKED. Most misses = SKIPPED mail_disabled (mail was OFF when they were made, e.g. TASK.ASSIGNED 4/4); CHANGE_REQUEST.ACCEPTED 3 + WORK_REQUEST.CANCELLED 1 = pmt_in_app_only (item 62 rule). No PENDING rows, so the worker was running (it runs inside the API by default). Asked for the time query (first/last per status) to confirm no new mail_disabled after the restart.
- 2026-12-11: item 95 done (v0.57.1): the terminal now warns when mail or the worker is off.
- 2026-12-14: the user said "Yes lets go" to the proposal: PMT gets only the important mails, small steps bell only. Built v0.58.0: PMT_EMAIL_EVENTS widened (REJECTED, DEFERRED, CHANGE_REQUEST.REJECTED, ATTACHMENT.SHARED_WITH_PMT, COMPLETED, CANCELLED added), BELL_ONLY_EVENTS = TASK.ACCEPTED (skip reason bell_only), both overridable by tenant_settings mail.pmt_email_events / mail.bell_only_events; headings for change mails; 4 tests.
