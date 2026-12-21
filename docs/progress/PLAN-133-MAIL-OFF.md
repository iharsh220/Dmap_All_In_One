# Item 133: Mail OFF means no email at all

Date: 2026-12-21. Version 0.96.0. No database change, no patch.

## Problem
With `MAIL_DELIVERY_ENABLED=false` the app still put every email in the queue (`outbox_jobs`, PENDING). Only the worker checked the switch.
- With no worker running, the API printed "21 email(s) are waiting ... the WORKER is not running" again and again.
- Risk: those waiting emails could be sent later, when the worker starts with mail switched on.

## Rule (user)
Mail OFF = no email goes out, whether the worker runs or not. The worker is only started on production.

## Change
- `backend/src/services/notify.service.js` `toUsers`: when mail is OFF, the bell row is saved as before, but no `notification.deliver` job is queued. The row is set to SKIPPED `mail_disabled` at once, with an audit `NOTIFICATION.SKIPPED` (metadata `at: queue`).
- `backend/src/utils/startupStatus.js`: the "emails waiting / worker not running" warning is not shown while mail is OFF. The start-up line "MAIL IS OFF" stays.
- The worker check stays as a second guard: an older job that is still waiting is skipped as `mail_disabled` if mail is OFF when it runs.

## Old waiting jobs
Jobs queued before this version stay PENDING in the test database. They are only sent if a worker runs with mail ON. A fresh `migrate:legacy --apply` (full reset) clears them. Production starts from a fresh migration.

## Tests
API test added: mail OFF, so no outbox job and the notification is SKIPPED (bell row kept). API 1330/0.
