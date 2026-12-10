# Item 60: Project files expire after the project is finished

The user asked for this on 2026-12-10 (in Hinglish): "project khatam ho gaye to projects ke related jo bhi files hogi delete ho jayegi and ui par dikhega ke files expire ho gaya hai download nai kar sakte means download button disabled ho jayega if chahiye to mail karna padega aapko respective manager ko".

**State: ⏳ TO DO, not started. All questions answered (see Decisions); ready to build when the user says so.**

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
