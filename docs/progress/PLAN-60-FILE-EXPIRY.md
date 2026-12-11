# Item 60: Project files expire after the project is finished

The user asked for this on 2026-12-10 (in Hinglish): "project khatam ho gaye to projects ke related jo bhi files hogi delete ho jayegi and ui par dikhega ke files expire ho gaya hai download nai kar sakte means download button disabled ho jayega if chahiye to mail karna padega aapko respective manager ko".

**State: ✅ DONE v0.55.0 (2026-12-11).** Patch `database/patches/2026-12-11_file_expiry.sql` to run on live. Starts in dry run; switch on after checking the list.

## Goal
- **60 days** after a project is finished, its files (project and task files) are **deleted from storage**.
- The app still lists the files, but shows **"File expired"** and a **disabled download button**.
- Next to the expired file there is a **"Request file"** button: the manager of that project / task gets an email and an in-app notification, and can upload the file again.

## Decisions (user, 2026-12-10)
1. **When: 60 days after the project ends.** The same rule applies to COMPLETED, CANCELLED and REJECTED projects.
2. **Which files: all of them:** briefs, deliveries, comment files and raw files. Only the name, size and uploader stay visible.
3. **Reopened project:** the timer resets. Files stay, and the 60 days count again from when the project ends again.
4. **Asking for a file: a "Request file" button in the app.**
   - The manager of the project / task gets an email and an in-app notification.
   - The request is logged.
5. **Restore: the manager can upload the file again.** A new 60-day count starts for that file.
6. **Warning: 7 days before deletion**, in two places:
   - the project page shows "Files of this project expire in 7 days";
   - one email goes to the PMT and the manager.

## How it would work (first idea)
- A **daily job** (the workers already exist, docs/WORKERS.md) finds finished projects past the limit and deletes their file bytes from storage.
- The DB row stays: `attachments.expired_at` is set (soft: name, size and uploader are still shown), and each deletion is logged (new event, e.g. `ATTACHMENT.EXPIRED`).
- **Download / preview of an expired file:** the API answers `410 Gone` "File expired, ask the manager"; the UI turns the button grey.
- Search (item 55) and the comments list keep showing the file name, marked as expired.
- Old legacy files (LATER L4) follow the same rule.

## Must have (house rules)
- Every deletion is logged (which file, which project, when, by the job).
- A DB change needs a patch file (a new column + event code) for phpMyAdmin: fully qualified names, safe to run more than once, with a check query at the end.
- A dry-run first: list what would be deleted, without deleting it.
- Tests + docs (COLLABORATION.md, WORKERS.md).

## Log (2026-12-11, v0.55.0)
- Migration `019_file_expiry.sql`: `attachments.expired_at` (+ index), `work_requests.files_warned_at`.
- `backend/src/services/fileExpiry.service.js`: project end = last status change to COMPLETED / CANCELLED / REJECTED (old rows: completed_at / cancelled_at); file expiry = later of (end, upload) + 60 days; `run()` (job), `forProject()` (GET /work-requests/:id -> `files_expiry`), `decorate()` (file lists: `expired`, `expires_at`), `requestFile()`.
- Job `file_expiry` 02:20 IST (`worker/jobs/index.js`); `files.expire_mode` = `dry_run` (default, lists only) or `on`.
- `attachment.service.js`: download / preview of an expired file -> 410 `FILE_EXPIRED`.
- Route `POST /attachments/:publicId/request-file` {note?} -> managers told (in-app + email), `ATTACHMENT.FILE_REQUESTED`; 422 if the file is not expired.
- Email: `WORK_REQUEST.FILES_EXPIRING` added to the PMT email list (item 62 rule).
- Frontend: `files.js` expired row ("File expired", download disabled, "Request file"; managers do not see the button, they upload again); "expires <date>" on each file; `requestDetail.js` banners (7 days before / expired); `rawFile.js` expired raw files.
- Script `npm run files:expiry` (dry run list) / `-- --apply` / `-- --project <id>`.
- Patch tested twice on MySQL 8.4 (real ALTER path), same result. Tests: 10 new API tests (929/929), DB 52/52. Chrome: `files60.js` + `ui53.js` at 1366 + 390, no errors.
- Not done (no need found): search and comment lists still show the file name; opening it goes through the same download (410 + message).
