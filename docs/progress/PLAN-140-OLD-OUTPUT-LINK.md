# Item 140: Old output links show without a new migration

Date: 2026-12-21. Version 0.99.1. No database change, no patch.

## Problem (user)
A migrated task had its output link in Details, but the output box said "No file or link in this delivery."

## Cause
The old D-Map kept the output link on the task / change. Item 139 made the migration copy it to the delivery, but data migrated before that still has it only on the task / change.

## Fix
`backend/src/utils/submissionLink.js`: when a migrated delivery has no link, the newest migrated delivery of that version takes the link of its task (version 1) or change (later versions). Used by the task / change page, Files, the Output tab and the manager's approval.
- Deliveries made in the new app only use their own link.
- The PMT still sees it only after the manager forwarded that delivery.
- After the next `--apply` the link is on the delivery itself; the result is the same.

## Tests
API: 1336 passed, 0 failed (1 new).
