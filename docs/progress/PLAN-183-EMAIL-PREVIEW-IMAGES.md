# Item 183: Dashboard > Emails, the opened email shows its images

Written for: the D-Map team (developer). Status: BUILT 2026-12-24 (0.130.4), backend only, no database change, no patch.

## Request (user, 2026-12-24)
"Dashboard ke emails tab me ek open kiya to email ka template dikha raha hai but usme images nai dikha rahe."

## Cause
The email template (`backend/src/email-templates/base.html`) puts the logo and the banner as `cid:` images. A mail app reads them from the
attachments of the mail, but a browser cannot, so the preview frame showed empty boxes.

## What changed
- `email-templates/index.js` `inlineImages(html)`: swaps each `cid:` image for the same picture as a `data:image/jpeg;base64,...` (made once, kept in memory).
- `services/admin/emailLog.service.js` (`GET /admin/email-log/:id`): `content.html` goes through `inlineImages`.
- The mail that is really sent is unchanged (`cid:` + inline attachments).
- The admin page CSP already allows `data:` images; the preview frame stays sandboxed (no script).

## Logging
Unchanged: opening an email is still logged (DATA.REPORT_VIEWED, resource email_log).

## Migration / patch
None.

## Tests
New API test "183": the preview html has `data:` images and no `cid:`; the real mail still gets the attachments.
