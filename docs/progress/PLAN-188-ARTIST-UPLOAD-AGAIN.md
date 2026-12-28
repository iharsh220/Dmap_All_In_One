# Item 188: "Upload again" for artists too

Written for: the D-Map team (developer). Status: BUILT 2026-12-28 (0.134.1). No patch.

## Request (user, 2026-12-28)
"upload again feature jo hai artist ko kyo nai hai? artist ko hi main dena tha, upload again feature sab ko dena hai."

## Before
Item 0.74.1 (2026-12-15): an old file from the old D-Map whose bytes were not brought over shows "File not available".
Only the PMT and the manager / lead / admin had "Upload again"; the artist got 403 and the text "ask the manager to upload it again".

## Now
- Everyone who sees the missing file and may upload files there gets "Upload again": PMT, manager, lead, admin and the artist.
- The artist: files of their own tasks and the project's own files (the same files they already see).
- Same rules as before: same file type, same upload checks (size, extension, real content), only while the file is missing,
  never overwrites (409), same file record (name, version, links stay).

## How
- `backend/src/services/attachment.service.js`:
  - `list()`: `canReupload` = not artist, or the artist has `attachment.upload` on the task / project.
  - `reupload()`: the artist block (403) is removed; `load(user, id, 'attachment.upload')` still checks the right.
- `frontend/components/files.js`: no code change; the button follows `canReupload` (comment updated).

## Logs
Unchanged: `ATTACHMENT.UPLOADED` with `reupload: true`, sha256, size, and now `actor_role_code = ARTIST` when an artist does it.
A refused attempt is still logged by the permission check.

## Tests
API: the artist sees `canReupload: true`; a wrong file type gives 400 (not 403); the artist uploads a missing old file
again: 200, no longer missing, logged as ARTIST.
