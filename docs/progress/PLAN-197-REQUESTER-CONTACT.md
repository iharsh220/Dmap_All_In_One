# PLAN-197: Requester email and phone in the project details

Written for: the D-Map team.

## Ask
The user (2026-12-28): "project details me pmt ka email and phone number dikhna chahiye baju me copy icon hona chahiye jisse copy ho jay".
Decision: everyone who may open the project sees it (PMT, manager, creative lead, artist, admin).

## Change
- `backend/src/services/workRequest.service.js` `get()`: adds `requester_email` and `requester_phone` from the requester's user record.
- `frontend/pages/requestDetail.js`: under "Requested by", the email and the phone, each with:
  - a link (mail / call),
  - a copy button with a "copied" message. When the browser blocks clipboard access (for example plain http), a fallback copy is used.
- Empty email or phone: the line is not shown.
- `frontend/assets/css/app.css`: `.req-*` (phone: bigger copy buttons, long emails wrap).

## Data and logs
- Phone: `users.phone`, filled from the old D-Map by the migration (`01_setup_and_users.sql`), updated on every migration run.
- No DB change, no patch.
- Opening the project is logged as before (`DATA.WORK_REQUEST_VIEWED`). Copying is only in the browser and is not sent to the server.

## Tests
- API test "197": PMT, manager and artist get the requester's email and phone.
