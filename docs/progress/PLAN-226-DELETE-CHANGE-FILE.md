# PLAN-226: Delete or change a wrong file (with a reason)

Written for: the D-Map team (developers and the admin).

## Request (user, 2026-12-31)
- "pmt ya artist jab file upload karte hai to some time ... galat file upload kar dete hai. Access dena hai ke vo file delete kar sake ya fir change file option bhi de sake but reason dena padega."

## Decisions (user answers)
- Who: the requester their own files, the artist their own files; **the manager can also do the artist's files**.
- When: **always** (also after review, approval or completion).
- Change file: the old file is **hidden from the screens**; its record and reason stay in the logs.
- Bell: **the people working on it**.

## What was built (0.156.0)
1. **Rule** (`editRight()` in `attachment.service.js`):
   - own file (uploaded_by = me);
   - an artist's file on a task: the manager / lead / head who manages that task;
   - admin (`attachment.delete`): any file.
   - Others (other artists of the project, the requester on a team file, a team "peek"): refused, logged as a permission denial.
2. **Delete** `DELETE /attachments/:publicId { reason }`: soft delete with the reason. Before, files of a delivery could not be deleted at all; now they can.
   - Safety: the only file of a delivery that has no link cannot be deleted (409 `LAST_FILE`), because the delivery would be empty. "Change file" is used instead.
3. **Change file** `POST /attachments/:publicId/replace` (file + reason):
   - The right is checked before any byte is received. The file goes through the usual upload checks.
   - The new file is a new row in the same place: project, task, version, delivery, change, comment, purpose and sharing with the requester.
   - The old row is soft-deleted (`Changed: <reason>`). A row's stored file can never change (DB trigger), so a new row is used.
4. **Screens**: every file line shows **Change** and **Delete** buttons when the server says `can_edit`. A window asks for the reason (and the new file).
5. **Bell** (`tellChange()`):
   - requester's file -> managers (+ the task's artists);
   - artist's file -> managers (+ the artist when the manager changed it);
   - a manager's file -> the task's artists and managers;
   - a file the requester sees -> the requester too.
   - Nobody is told for a draft project or a file still in the "Submit work" window.
6. **Logs**:
   - delete: `ATTACHMENT.DELETED` with the reason;
   - change: `ATTACHMENT.DELETED` (old file, `replaced_by`) + `ATTACHMENT.UPLOADED` (new file, `replaces`).

## Not changed
- No database change, no patch, no migration step. Old migrated files follow the same rule (their uploader, or the task's manager for an artist's file).
- Pins on an old image stay with the old (hidden) file.
- Expired files and old files that were not brought over keep their own buttons (Request file / Upload again).

## Tests
- API 1892 passed, 0 failed (16 checks for item 226). DB 52 passed.
- The screens are checked by the user (no E2E by me).
