# PLAN-213: Report an issue (under Help required)

Written for: the D-Map team (developers and the support people).

## Request (user, 2026-12-29)
- "Help required ke niche ek feature dena hai: facing issue. Logo ko issue face ho raha, kidhr ho raha, vo details hame bhej sakte hai, mail kar sakte hai."
- "Screenshot leke jidhr issue face ho raha udhr ka send kare, to usko response jayega ke support team will help you out."
- Decisions: the mail goes to the 3 people already picked in Help required; screenshots by paste / upload + "Take screenshot"; ticket + support page + My issues; everyone signed in can report.

## What the person sees
- Side menu > Support: **Help required**, **Report an issue**, **My issues** (support team: **Support issues**). Also in the account menu and in the Help required window ("Facing an issue?" + buttons).
- Report an issue window:
  - What goes wrong (required, 10+ characters), How urgent (I can still work / My work has stopped).
  - Up to 3 screenshots: paste (Ctrl+V), drop, choose a picture, or "Take screenshot" (computer browsers; the window hides while the picture is taken; the browser asks which screen / tab). PNG, JPG, WEBP, 10 MB each.
  - Note: D-Map adds the page, browser and screen, app version and the last error id by itself. Never the password.
- After Send: "Thank you. Issue SUP-2026-000001 sent. Our support team will help you out." + bell + email.
- My issues: list with status; an issue page with the conversation, screenshots, reply box, and "Still not working? Open again" (7 days after it was resolved).

## Support team
- Who: the people picked in Help required (active users) + the Super Admin. Nobody picked yet: the admins get the mails.
- New issue: bell + email "An issue was reported" (urgent ones say "Urgent issue") with the screenshots attached (up to 15 MB in total, else open them in D-Map).
- D-Map page Support issues (`/support?scope=all`) and Dashboard > Support > Support issues: every issue, filters (status, urgency, search), counts.
- Issue page: the person's text, screenshots, "Details D-Map added" (page, link, app version, roles, browser, screen, last error + ids), reply, Mark in progress, Mark resolved (note required, the person reads it), Open again.
- The first support reply on an Open issue makes it In progress.

## Rules
- The person sees only their own issues; another person's issue = 404 (logged).
- At most 5 reports an hour per person (429, logged).
- Screenshots: pictures only, real content check, stored under `UPLOAD_DIR/t{tenant}/support/yyyy/mm/` with sha256. They do not expire with project files.
- Replies and status steps are never edited or deleted (append-only table).
- No email reaches anyone while `MAIL_DELIVERY_ENABLED=false` (the bell message is still made).

## Logs
`SUPPORT.TICKET_CREATED`, `SUPPORT.TICKET_RECEIVED`, `SUPPORT.REPLIED`, `SUPPORT.STATUS_CHANGED`; list / issue views `DATA.REPORT_VIEWED`; screenshot opens `DATA.ATTACHMENT_DOWNLOADED` (resource `support_file`); refused access `SECURITY.SCOPE_VIOLATION`; too many reports `SECURITY.RATE_LIMITED`; refused screenshots `ATTACHMENT.UPLOAD_FAILED` + `SECURITY.UPLOAD_BLOCKED`. Details: `docs/AUDIT_LOGGING.md`.

## Database
- Migration `042_support_tickets.sql`: `support_tickets`, `support_replies`, `support_ticket_files`. Seeder 003: 4 event codes.
- Live: run `database/patches/2026-12-29_support_tickets.sql` before the new version starts (tested twice on a build without it = same as the new build).
- Migration data: not touched (new empty tables). A fresh legacy migration keeps working.

## Files
- Backend: `services/support.service.js`, `routes/support.routes.js`, `/auth/me` `isSupport`, worker mail attachments (`worker/notifications.js`, `mail.service.js`), email texts (`email-templates/index.js`).
- Frontend: `components/reportIssue.js`, `pages/support.js`, menus (`shell.js`), Help required window (`helpContacts.js`), last API error id (`core/api.js`), Dashboard `admin/support.html`.

## Tests
- API: refused reports (short text, not a picture, fake picture, 4 screenshots), the saved ticket + context (secret in a link hidden, unknown keys dropped), files with sha256, logs, bell + email to the Help required people with 2 attachments, the person's "support team will help you out", lists (mine / all 403), 404 for others (logged), screenshot download rights, reply -> In progress, resolve needs a note, reopen (note, 7 days), hourly limit (429).
- E2E: not run (the user tests in the browser).

## Change in 0.150.0 (user 2026-12-29): one email to the support team
- "Individual mail ja raha jo 3 log they unko; manager To me hoga aur CC me baaki 2no, mails bach jayenge."
- New issue, a reply of the person, and the person opening it again each send **one email**:
  - **To:** the Help required person with the Manager role. If several have it, the first in the Help required order; if none has it, the first person.
  - **CC:** the other Help required people.
- Every support person still gets the bell. Their own email row is closed as SKIPPED `in_cc` (the same mechanism as item 91).
- `notify.toUsers(..., { oneMail: true })`: To = the first of the list after the actor is left out; the caller orders the list (`support.service` `mailOrder`).
- The Help required order is now kept as the admin saved it (before: database order).
