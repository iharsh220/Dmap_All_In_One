# Item 192: Change page: reference files in their own card

Written for: the D-Map team (developer). Status: BUILT 2026-12-28 (0.136.1). No patch (frontend only).

## Request (user, 2026-12-28)
"change request par pmt jo file upload karte hai vo artist ko kidhr dikhega?" ... "change wale me artist ka and pmt ka alag se
files wala kyoke confusion hoga."

## Before
The files sent with a change (purpose change_reference, linked to the change) were only in "Files of the task", mixed with every
file of the task (brief, first delivery, other changes, comments, raw files), oldest first. The artist's work for the change was in
"Deliveries of this change".

## Now (change page, everyone who opens it)
- New card **Reference files for this change**, right under "Deliveries of this change": only the files linked to THIS change
  (not deliveries), with preview / download. Hint = how many, or "none"; empty = "No files were sent with this change."
- Deliveries = the work sent back for the change (artist / creative team). Reference files = what was sent when it was asked.
- "Files of the task" still lists every file.
- What each person sees is unchanged (same file list API; the requester sees their own files + shared deliveries).

## How
`frontend/pages/changeDetail.js`: `GET /tasks/:id/attachments`, filter `change_request_id = this change` and purpose not submission.

## Logs
View only; downloads are logged as before (DATA.ATTACHMENT_DOWNLOADED).

## Tests
Lint OK. Frontend only; the user tests in the browser.
