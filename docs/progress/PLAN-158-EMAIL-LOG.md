# Item 158: email log for the admin (Dashboard > Manage > Emails)

Built in 0.109.0 (2026-12-23). No database change, no patch (reads `notifications`, `notification_deliveries`, `outbox_jobs`).

User request (2026-12-23, point 5 of the suggestion list): "Email logs to be visible for admin, that is, which mail was sent to whom, also it should be sortable and filtered based on project or task or change or requester or Digilabs user so that admin can identify the status of emails being sent to a specific level."
Answers: name + full email for the admin; every mail, also the ones not sent (mail off, bell only ...); Excel download; see the content of a mail; send a failed mail again.

## Page
- New admin page **Emails** (Manage > Emails, Super Admin only). The old "Emails" tab of Logs (SMTP attempts with masked addresses) is removed; an old `logs#mail` link opens the new page.
- One row = one person for one step: when (made / sent), to (name + full email), mail (title + event), project (number + name), task / change, requester (name + email), status, tries + last SMTP error.
- Status: Sent, Failed, Waiting, Not sent: mail is off (`MAIL_DELIVERY_ENABLED=false`), Bell only (no email for this step / the requester gets no email for this step), In CC of the team email, Not sent: user inactive / turned it off / not in the test allow list / template switched off.
- Filters: to (person: name or email, any Digilabs user or requester), requester, project (number or name), task (number or name), change (number), mail (event or title), status, from / to date (India days; default last 7 days).
- Sort: click a column head (When, To, Mail, Project, Task / change, Requester, Status); again = other direction.
- Excel: the same filters and sort, max 20 000 rows; text that starts with = + - @ is kept as text.
- A row opens the email: all its details, CC, every SMTP try, and the content (subject + the email as written, shown in a closed frame where nothing can run). The content is drawn with today's template.
- **Send again** (failed emails only): reason required. A failed email waiting for its next automatic try, or with no tries left, gets a fresh set of tries now. Refused while the worker is sending it at that moment (409 `STILL_TRYING`), when mail is off (422 `MAIL_OFF`), or for an email that is not failed (422 `NOT_FAILED`). The permission is checked first (403 for everyone but the admin).

## Logs
- Searching: `DATA.REPORT_VIEWED` (search, resource `email_log`, filters). Opening one: `DATA.REPORT_VIEWED` (view). Excel: `DATA.LIST_EXPORTED` (export, xlsx, filters, rows).
- Send again: `JOB.RETRIED_MANUALLY` with the reason ("Email <id> sent again: <reason>"), before / after of its job.

## API (permission `job.view`; send again `job.retry`)
- `GET /admin/email-log?from&to&status&person&requester&project&task&change&event&sort&dir&limit&offset`
- `GET /admin/email-log/export` (same filters) -> .xlsx
- `GET /admin/email-log/:id` -> row + `cc`, `attempts`, `content { subject, html, text }`
- `POST /admin/email-log/:id/resend { reason }`

## Migration
Old notifications copied by the migration (`source = 'migration'`) are listed too, with the status they have.
