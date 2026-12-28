# Item 189: "My requests" is now "Request status" (requester)

Written for: the D-Map team (developer). Status: BUILT 2026-12-28 (0.134.2). No patch.

## Request (user, 2026-12-28)
"logo ko lag raha my request means mera requests ... proper naming chahiye." Decision: "request status kardo name change".

## Why
For the PMT, "My requests" and the Projects tab show the same project requests (both from `/work-requests`).
The page is really about the status of a request: is it still waiting for a manager, or has the team taken it on.

## What changed (PMT only)
- Side menu, page title and heading: "My requests" -> "Request status". Same page `/work-requests`, same tabs, same data.
- Page text: "Where your requests are: Acceptance pending = a manager still has to take it on; Accepted = the team has it."
- Request form (send later): "You find it in Request status under "Scheduled"."
- Managers / admin: still "Requests". The admin master-data "My requests" (requests for master data) is a different page: not changed.
- Release note for the PMT; the old 0.134.0 note text now says "Request status".

## Files
`frontend/components/shell.js`, `frontend/pages/requests.js`, `frontend/pages/requestNew.js`, `backend/src/config/releaseNotes.js`.

## Logs
No new events (label only).

## Tests
Lint OK on the changed files; label only, no backend logic (API 1737 passed on 0.134.1).
