# Item 106: clear notifications and fix the open bugs (user, 2026-12-17)

User: "kaam karo na jitne errors hai thik karo sare properlly" and "notification par clear button dena please taki clear ho jay udhr kuch na dikhe".

**Status: built, version 0.78.0. Not deployed: run `database/patches/2026-12-17_notification_clear.sql` on the live database BEFORE the new version starts. Tests: section 4.**

## 1. Clear notifications (item 103.8)
- The bell has "Clear all" and an x on every notification. After "Clear all" the bell is empty and the number is gone.
- "Clear all" removes only what the person has seen: a notification that arrives in the same moment stays.
- Nothing is deleted. The row gets a time in `notifications.cleared_at`; the admin still finds it. Event: `NOTIFICATION.CLEARED`.

## 2. Bugs of `BUGS-104.md`
| No. | What works now |
|---|---|
| B-01, B-41 | Dashboard, Manage: new pages "Users and roles" and "Logs" (filters for person, date, project). |
| B-02 | Projects finished in the old D-Map never ask for feedback. A project finished in the new D-Map asks as always, also an old one that is finished here. |
| B-06, B-07 | Every version shows its own deadline and dates; task page, Dashboard and Main report agree. |
| B-08 | When a person is switched off, every manager with open tasks of that person gets one message with the list. The admin sees the numbers. |
| B-09, B-10, B-11 | Work count: whole number from 1 to 99,999, for tasks, changes, sent work and corrected numbers. |
| B-13 | A new task cannot start or end in the past. |
| B-17 | A daily report for completed or ongoing work cannot be in the future. "Upcoming" can. |
| B-18 | The same request sent twice within 15 seconds becomes one project. |
| B-20 | Giving a task again to the same person is refused; the task keeps its step. |
| B-22 | A sister manager no longer sees "hold" and "delete" for the project. |
| B-25 | "Where is my project" says "Review" only after work was sent. |
| B-26 | An open project, task or change page shows new steps without a reload. While the person is typing, a bar "Something changed on this project" appears instead. |
| B-28 | Deleting from the Dashboard asks for a reason; the reason is in the log. |
| B-29 | The log always has the role of the person. |
| B-30, B-31 | "Updates" shows edits with old and new text, and to which team a project moved. |
| B-32 | A refused download is in the security log. |
| B-33 | The highlight picture of the weekly report is in the activity log. |
| B-34, B-35 | Dashboard: edit a task (name, text, difficulty, deadline), a change (text, deadline) and a request. A new deadline needs a reason. |
| B-36 | Leaves: upload from an Excel or CSV file. Rows that are wrong are listed with the reason. |
| B-37 | Buttons for: edit and hide a comment, share a file with the requester and stop sharing, comment on a change. |
| B-38 | Files in a comment. "Save as draft" was built and then removed in 0.79.0 (the user: not needed now). |
| B-39 | "Ask for a new link" on an expired password link. |
| B-43 | Fonts and icons come from the D-Map server, not from the internet. |
| B-44 | Daily reminders skip old tasks until somebody works on them in the new D-Map. Setting: `notify.skip_old_items`. |

**Not changed**
- **B-27:** six old tasks need a person. Data only; the user chooses: `TSK-LEG-2139`, `2140`, `2437`, `3928`, `3950`, `3969`.
- **B-40:** the forced password change stays off (D-036).
- B-03, B-04, B-05, B-12, B-14, B-15, B-16, B-19, B-21, B-23, B-24, B-42 were done in version 0.77.0.

## 3. Choices made while building (the user can change them)
See D-043 in `../DECISIONS.md`.

## 4. Tests
- API tests: 1247 passed, 0 failed. Database tests: 52 passed, 0 failed.
- The patch ran twice on a temporary MySQL 8.4: same result both times, and the database equals a new build.
- E2E tests (run by the user, 2026-12-17, local copy): 273 of 283 passed (version 0.77.0: 248). Seven of the 10 failures were fixed the same day and pass now:
  - LOG-07: the expired link page says "expired" now. COM-01: the file button of a comment is inside the comment box.
  - Tests updated to the new rules: ADM-11, CLK-06, CLK-07 (a delete needs a reason, B-28); OLD-15 (the task page shows version 1 with its own dates); LOG-04 (no forced password change, D-036).
  - Still failing, on purpose: OLD-04 (B-27, six old tasks need a person), MIG-02 (one active user has no role), CONTROL (proves that the checks catch a wrong value).
- The new screens of 0.78.0 have no browser test of their own: check them by hand.
- To check by hand, on a laptop and a phone: bell "Clear all" and x; "Save as draft"; a comment with a file, edit, hide; "Share with requester"; Dashboard "Users and roles", "Logs", edit of a task, a change and a request, leave upload; icons and fonts on every page.
