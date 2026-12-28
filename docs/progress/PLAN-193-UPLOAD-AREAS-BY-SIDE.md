# Item 193: Each side uploads only in its own places; change page order by role

Written for: the D-Map team (developer). Status: BUILT 2026-12-28 (0.137.0). No patch (no database change).

## Request (user, 2026-12-28)
"pmt ko mainly output dikhega and artist ko pmt ka pehle dikhega. pmt artist me file upload nai kar sakte and artist pmt me file
upload nai kar sakte. jidhr bhi pmt file upload hai udhr sirf pmt kar sakta hai, manager and artist nai. same artist me pmt file
upload nai kar sakte, sirf artist and manager."

## Decisions (user, 2026-12-28)
- Areas:
  - Requester (PMT) only: the new request's brief, the project page "Files", the reference files when asking a change.
  - Creative only (artist + manager / lead): delivery (submit work), raw files, task / change page "Files of the task".
  - Comments: everyone adds files to their own comment (unchanged).
- A manager who raises a change himself (item 160) adds that change's reference files (only he, for that change).
- The manager who started the project for the requester (item 105 T1) still adds its brief files.
- Change page order: PMT = Deliveries first; artist = reference files first; manager = reference files first until the creative
  team sent work for the change, then Deliveries first.

## Rules in the API (`attachment.service.upload`)
- PMT on a task: only `change_reference` (with a change they asked) or `comment` -> else 403 `UPLOAD_BLOCKED` (reason wrong_side_area).
- Artist / manager on the project (no task): only `comment`, or `request_brief` by the manager who started the project for / as the
  requester -> else 403 (wrong_side_area).
- `change_reference` needs `changeRequestId` (400), a change of that task (400), and the uploader must be the person who asked the
  change (`change_requests.requested_by`) -> else 403 (not_change_requester).
- Admin: everywhere (corrections).
- Not changed: "Upload again" of an old missing file (item 188) restores a lost file, it is not a new upload.
- Every refusal: ATTACHMENT.UPLOAD_FAILED + SECURITY.UPLOAD_BLOCKED (reason), file deleted.

## Screens
- Project page "Files": drop zone only for the PMT (own project), the manager who started / owns it (brief), admin.
- Task page and change page "Files of the task": no drop zone for the PMT.
- Change page "Reference files for this change": a drop zone "Add more reference files" for the person who asked the change,
  while it is the current round.
- Change page order as above.

## Tests
API: PMT task file refused, artist / manager project file refused, manager brief on own project kept, reference file only by
the change's requester, every refusal logged. Lint OK.
