# Item 139: The output first, and submitted links with the files

Date: 2026-12-21. Version 0.99.0. No database change, no patch. The migration part takes effect with the next `npm run migrate:legacy -- --apply`.

## Request (user)
1. An artist submits a file, a link, or both. The Files box showed only files: show the link too.
2. Managers and the PMT mainly need the output. Show it first and highlighted, then the rest; approve or ask for changes from there.
3. A long link ran out of the screen.

## What changed
- **Output box** (`frontend/components/output.js`) at the top of the task page and the change page: the latest delivery of the round (link with "Open link" and copy, files with "View" and download, note, numbers, who and when, and the reason if it was sent back). The buttons are right under it, then everything else. Orange when it is this person's turn, green when approved.
- Change page: once delivered, order = output, buttons, what was asked. While the team still works on it, what was asked stays on top.
- "Deliveries" (all versions) is a closed line when the output box is shown.
- **Files** box of task, change and project: links are listed with version and delivery number, and counted.
- **Project page, Output tab**: links are listed too (a link-only delivery used to say "No work delivered yet"). The project opens on this tab when work waits for this person's check. "Approve & send" is also there for managers.
- **Long links** stay on one line inside their box; the full link shows on hover. Long words in comments, notes and reasons wrap.
- API: `GET /tasks/:id/attachments` and `GET /work-requests/:id/attachments` also return `links`. The PMT gets a link only if the manager forwarded that delivery and shared its link. An artist gets links of their own tasks only.

## Migration
The old D-Map kept the output link on the task / change ("Output Link"), not on the delivery. `05_reviews.sql` now also writes it into the newest delivery of that version.

Tested on the 2 Dec dump (local MySQL): 472 task links + 166 change links in the old data = 638 deliveries with a link; none missing.

## Tests
API: 1335 passed, 0 failed (2 new). Screens were not opened in a browser: the user checks them.
