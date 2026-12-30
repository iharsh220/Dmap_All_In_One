# PLAN-221: Artists of one project see each other's files

Written for: the D-Map team (developers and the product owner).

Version 0.153.2 (main), 2026-12-31. No database change, no patch.

## Why (reported on live, 2026-12-31)
On WR-2026-000036, an artist (Vinisha Chadala, task TK-2026-000054, division 4) delivered "Azithral Detailer.docx" (submitted,
submission 8338). The artist of another task of the same project, from a sister vertical, could not see it. The manager could.
Linked tasks often depend on another artist's output, so the artists of one project must see each other's work.

## Rule (user, 2026-12-31)
- Every artist who has (or had) a task in the project, also from a sister vertical, sees the **files and delivered links of all
  tasks** of that project on the project page (Output / files), and can **preview and download** them.
- The uploader's **name is shown highlighted** next to every file and link.
- **Read only:** the other tasks and changes still do not open; no pins, comments, sharing or uploads on them.
- Files still in the "Submit work" window stay with their uploader until they are submitted (item 105, U12).
- An artist with no task in the project gets nothing (as before). A team "peek" from My Team stays name-only (item 207).
- Every download / preview is logged as before (`data_access_logs`).

## Code
- `backend/src/services/attachment.service.js`
  - `list()`: the project-level filter "artist = only files of my own tasks" is removed (resolve() already requires a task in the project).
  - `submittedLinks()`: same for delivered links.
  - `load()` + new `peerFile()`: when the task-level check refuses an artist, a **read-only** permission (`attachment.view` /
    `attachment.download`, never inside a write transaction) is checked on the project instead; the artist must have a task there.
- `frontend/components/files.js`: `byName()` pill with the uploader / deliverer name on file and link rows; style `.by-name` in `app.css`.

## Tests
`tests/integration/api.test.js`, block "item 221": file + link visible to the other artist with the name, download works and is
logged, a not-submitted file stays hidden and cannot be downloaded, the task still does not open, no upload on the other task,
an artist outside the project gets nothing.
