# Item 191: Big files in parts (upload + download) with the same progress window

Written for: the D-Map team (developer). Status: BUILT 2026-12-28 (0.136.0). PATCH NEEDED `database/patches/2026-12-28_chunk_upload.sql`.

## Request (user, 2026-12-28)
"jab koi download par click karta, low internet ki wajah se download nai hota, na kuch dikhta hai na kuch samajh aata hai."
"file upload and download me chunks kar sakte hai?" ... "jo upload me progress bar hai same download ka bhi chahiye."
Decision: option B = chunk download + chunk upload, and the upload progress window for downloads too.

## Why downloads looked dead
`download()` loaded the whole file into memory with fetch (the token stays in a header, never in the URL), and only then
handed it to the browser. Nothing showed until the end; a broken line meant starting again; every click started another download.

## Download (no database change)
- Server (`attachment.service.sendFile`, also the brand library): `Range: bytes=a-b` -> 206 + Content-Range; 416 outside the file.
  Logged once per download (whole file, or the part from byte 0). `Accept-Ranges: bytes`.
- Browser (`core/api.js download`): project files and brand files come in parts of 5 MB.
  - The same window as uploads: name, size, "4.5 MB of 10 MB · 45%", Cancel, "Please keep this page open".
  - A line that breaks keeps what arrived and goes on from that byte; up to 5 tries per part (1, 2, 4, 8 s), the count starts again
    whenever bytes arrive. The window says "Slow connection: trying again (2 of 5)…".
  - At the end the size and the sha256 (header X-Checksum-SHA256) are checked; a damaged file is not saved.
  - A second click on the same file while it loads does nothing. Cancel shows "Cancelled", no error.
  - Other downloads (Excel / CSV exports, templates) come in one piece but show the same window with progress.

## Upload (new table)
- Files up to 5 MB: one request, as before (with progress). Bigger files: in parts of 5 MB.
- `POST /uploads` (name, size, fingerprint) -> upload id. Wrong type / too big is refused before any byte is sent.
- `PUT /uploads/:id/chunk?offset=N` raw bytes, in order. A failed part is sent again (5 tries), not the whole file.
- Choosing the same file again within 24 hours goes on from the last part the server has.
- The last step is the NORMAL upload route with header `X-Upload-Id`: the permission is checked first, then the joined file goes
  through every check (size, extension, real content, sha256, scope, purpose) and logs exactly like a multipart upload.
  Works for project / task files, delivery files, comment files, change files, request brief, brand library and "Upload again".
- Only the person who started an upload can add to it or save it; at most 20 unfinished uploads per person.
- Table `upload_sessions` (migration 041). Parts in `UPLOAD_DIR/.tmp/<id>.chunks`.
- Job `upload_cleanup` (every hour at :45 UTC): unfinished parts deleted after 24 hours, closed rows forgotten after 30 days.

## Logs
- ATTACHMENT.UPLOAD_STARTED (new, or picked up again: `resumed`), ATTACHMENT.UPLOAD_CANCELLED (new event codes).
- ATTACHMENT.UPLOADED / BRAND_ASSET.UPLOADED with `in_parts: true` and `upload_session_id`.
- Refusals as before: ATTACHMENT.UPLOAD_FAILED + SECURITY.UPLOAD_BLOCKED; someone else's upload id: SECURITY.SCOPE_VIOLATION.
- DATA.ATTACHMENT_DOWNLOADED once per download. Every part is in the API request log. The job in job_runs.

## Files
Backend: `services/chunkUpload.service.js` (new), `services/attachment.service.js` (Range, log), `services/brandAsset.service.js` (log),
`routes/collab.routes.js` (routes + X-Upload-Id), `worker/jobs/index.js` (job).
Frontend: `assets/js/core/transferPanel.js` (new, the window, moved from files.js), `assets/js/core/api.js` (uploadInParts, download),
`components/files.js` (big files in parts, "Upload again" with the window), `components/rawFile.js` (a cancelled download is not "seen").
Database: `migrations/041_upload_sessions.sql`, seeders 003 (events) + 006 (job), patch `2026-12-28_chunk_upload.sql`.

## Not changed
The admin panel (`frontend/admin`, its own upload / export code) and the Field CSV import keep their old way.

## Tests
API 1749 passed (12 new: start, refusals, parts, duplicate / wrong offset, other user, resume, incomplete, save once, fake content,
cancel, cleanup job, Range download + one log). DB 52 passed. Patch tested twice (build without item 191 + patch = full build).
Browser: the user tests (slow line: DevTools > Network > Slow 3G / Offline for a few seconds).
