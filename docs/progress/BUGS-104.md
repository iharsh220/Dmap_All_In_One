# Item 104: bugs and gaps found by the E2E tests (2026-12-16)

**Result: 282 tests, 223 passed, 59 failed.** Of the 111 document cases, 88 passed, 19 failed and 4 need a check by hand (real inbox, real phone, comparison with the old D-Map).

**After D-Map V03 (item 105, version 0.77.0):**
- Fixed: B-03, B-04, B-05, B-12, B-14, B-15, B-16, B-21, B-23, B-24, B-42.
- Partly fixed: B-11. A file or a link is needed now; work count 0 is still accepted.
- Decided: B-19. Approving your own work is allowed and marked "Self-approved".
- Still open: all other numbers. The texts below describe version 0.76.0.
- Tests with V03: 283 tests, 248 passed, 34 failed, 1 skipped (the control test). Every failed test belongs to an open number below.

**After item 106 (version 0.78.0, 2026-12-17): all numbers are fixed or decided**, except B-27 (six old tasks need a person, the user chooses). B-40 stays as decided (D-036). Details per number: `PLAN-106-BUGFIXES.md`.

Choose the numbers to fix; only those will be changed.
The tests ran on a local copy of the new database (MySQL 8.4; production is MariaDB), with existing users and projects.

**Type:** **Bug** = it does not do what it should. **Gap** = a rule is missing, your decision. **Not tracked** = the action works, but the admin cannot see it or cannot see all of it.
**Test** = the name to look for in the HTML report.

## 1. Fix before go-live

| No. | Type | What happens | What should happen | Test |
|---|---|---|---|---|
| B-01 | Not tracked | The admin has no page for the activity log, security log, sign-in log, users, roles, scheduled jobs or mail queue. All of it is saved and the API can read it, but there is no screen. The admin sees only the "Updates" of one project. | One "Logs" page and one "Users" page in the Dashboard, with filters for person, date and project. | ADM-05, ADM-06, ADM-10 |
| B-02 | Bug | After the migration, 123 PMTs get locked feedback forms for 1,292 old completed projects. The forms open one after another and block every button. One PMT has 81. | Old (migrated) projects do not ask for feedback. | OLD-01 |
| B-03 | Bug | An artist cannot accept a task whose deadline has passed. The form asks for a date "from today to" a day in the past, so no date is right. Old assigned tasks and late changes get stuck. | Accept with today as the start date; the task is shown as late. | LATE-01, OLD-04, OLD-07 |
| B-04 | Gap | A manager has no button to move a wrong or missed deadline. With B-03 the task cannot go on at all. | "Change deadline" with a required reason, kept in the log. | LATE-09 |
| B-05 | Bug | The artist is not told when their task or project is cancelled, when the task is deleted, or when it goes to another team. The person is taken off the task before the notice is sent. | Bell and mail to the artist. | ASG-09, ASG-11, SIS-01, SIS-09, SIS-15, BTN-04 |
| B-06 | Bug | Main report: for a task with a change, the first version (V1) shows the deadline of the change. About 765 of 1,020 such tasks. The Tasks table shows the right date. Example: `TSK-LEG-3923` shows 15 Dec, right is 14 Dec. | V1 shows its own deadline. | ADM-02c |
| B-07 | Bug | Old tasks with a change: the task page shows the dates of the change as the dates of the task; the Dashboard shows those of the first version. Example: `TSK-LEG-3923` shows 14 Dec on the task page and 11 Dec in the Dashboard. | The same dates in both places. | OLD-15 |
| B-08 | Gap | A user with open tasks can be deactivated. The task stays with that person and the manager is not told. | Refuse, or free the task and tell the manager. | BTN-25 |

## 2. Wrong values that are accepted

| No. | Type | What happens | Test |
|---|---|---|---|
| B-09 | Bug | Work count of a new task: −5 gives a server error (500). 2.7 is saved as 3. "abc" is saved as 0. 99,999,999 is accepted. | CHEAT-08 |
| B-10 | Bug | Work count of a change: −3 gives a server error (500). | CHEAT-10 |
| B-11 | Gap | Work can be submitted with count 0, and with no file, no link and no note. | CHEAT-09, CHEAT-11 |
| B-12 | Bug | A deadline of 31 February gives a server error (500). | CHEAT-13 |
| B-13 | Gap | A manager can create a task that started 30 days ago or ended 10 days ago. | CHEAT-13 |
| B-14 | Gap | A task or a change without a deadline is accepted; it can never be late. | LATE-07, CHEAT-30 |
| B-15 | Gap | A task deadline after the project's needed-by date is accepted without a warning. | LATE-08 |
| B-16 | Gap | A Sunday or a holiday is accepted as needed-by date. | PMT-04, ADM-08 |
| B-17 | Gap | A daily work report for a future date is accepted. | LEV-04 |
| B-18 | Bug | The same new request sent twice at the same moment (double click) is saved as two projects. Found with direct calls. | CHEAT-18 |

## 3. Workflow

| No. | Type | What happens | Test |
|---|---|---|---|
| B-19 | Gap | **Your decision:** a manager can give a task to themselves, do it and approve it alone. The PMT still has to approve after that. | CHEAT-06 |
| B-20 | Bug | Giving a task again to the same person is accepted and sets the task back from "In progress" to "Assigned". | ASG-05 |
| B-21 | Bug | When a change is cancelled, the approved work of the version before is no longer linked to the task (`current_submission_id` stays empty). | ASG-10 |
| B-22 | Bug | A sister manager sees "Put project on hold" and "Delete project", but both are refused. | SIS-05 |
| B-23 | Bug | The sister manager is not told when the project manager approves their task. The Video manager is not told when the task moves on to Shoot. | SIS-03, SIS-12 |
| B-24 | Bug | The PMT gets no mail when a manager reopens a completed project. | MGR-14 |
| B-25 | Bug | "Where is my project" shows "Review: first work sent for review" while the task is still in work. | PMT-08 |
| B-26 | Bug | An open project page does not change by itself. A pop-up tells the person, but the page shows the old status until it is reloaded. | COM-09 |
| B-27 | Gap | Six old tasks belong to the manager of the Content team, who has no role in the team of the task and so cannot accept or submit them: `TSK-LEG-2139`, `2140`, `2437`, `3928`, `3950`, `3969`. Give them to someone else. | OLD-04, OLD-05 |

## 4. Tracking that is not complete

| No. | Type | What happens | Test |
|---|---|---|---|
| B-28 | Not tracked | A project can be deleted from the Dashboard without a reason. The project page asks for one. | ADM-11 |
| B-29 | Not tracked | The role of the person is empty in the log for: request changed, template saved, tasks linked, change asked. The name is there. | PMT-05, MGR-07, MGR-12, REV-05 |
| B-30 | Not tracked | When the PMT edits a request, "Updates" does not show it. For the description, the log keeps only the number of letters, not the old text. | PMT-05 |
| B-31 | Not tracked | When a project moves to another team, "Updates" does not say to which team. | ASG-21 |
| B-32 | Not tracked | A PMT who tries to download a file that is not shared is refused, but the try is not in the security log. | CHEAT-23 |
| B-33 | Not tracked | Weekly report: there is no activity-log row when someone uploads a highlight picture. | BTN-34 |

## 5. Buttons and screens

| No. | Type | What happens | Test |
|---|---|---|---|
| B-34 | Bug | Dashboard: "Edit task" and "Edit change" only show a message that editing is not available. Remove the buttons or make them work. | CLK-07, BTN-32 |
| B-35 | Bug | Dashboard: the admin can open "Edit request", but saving is refused (403). | CLK-06 |
| B-36 | Bug | Leaves: the "Upload" button answers "not available yet". | BTN-30 |
| B-37 | Gap | These exist in the API but have no button: edit or hide a comment, share or unshare a file with the PMT, comment on a change. | COM-10, FIL-11, BTN-23 |
| B-38 | Gap | In the test document, but not in D-Map: "Save as draft" for a request, and a file in a comment. | PMT-02, COM-01 |
| B-39 | Gap | An expired password link has no "ask for a new link" button. | LOG-07 |
| B-40 | Gap | The forced password change at the first sign-in is switched off in the settings (your earlier decision, D-036). The test document expects it. | LOG-04 |
| B-41 | Gap | One active user has no role and cannot work (known). | MIG-02 |
| B-42 | Gap | A late change shows no number of late days in the data of the task page. | LATE-04 |
| B-43 | Bug | Every page waits for fonts and icons from the internet (Google Fonts, jsDelivr). On a slow line the same test took 9.7 seconds instead of 2.9. Keep these files on the D-Map server. | seen during the run |
| B-44 | Gap | The old overdue tasks cause a flood of reminders. The first run of the daily jobs on the migrated data made about 800 notices in one morning; most went to the few managers. Decide whether reminders should skip old tasks at go-live. | LATE-11 |

## What works well
- The full way of a project (request, accept, assign, work, review, change, complete) on a laptop and on a phone.
- For each main step, the database holds the person, time, old and new status, and the reason.
- The status history is locked in the database: even a direct database command cannot change it.
- Cheating: skipping steps, doing another person's task, opening another team's project, giving yourself a role, changing logs, script text and old sessions were all refused, and nothing was saved. Every "no permission" try in the tests was in the security log except B-32.
- All old projects and tasks open without an error.
- Daily jobs: a second run on the same day tells nobody twice. Inactive users get no mail.

## Not logged on purpose
"Notice read", "all notices read" and "what's new seen" leave no activity-log row.
