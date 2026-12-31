# Changelog

## 0.156.0 (2026-12-31): Delete or change a wrong file, with a reason (item 226)
No database change, no patch.
- User: "pmt ya artist galat file upload kar dete hai ... delete kar sake ya change file ... reason dena padega".
- Every file line has **Change** (put the right file in its place) and **Delete**; both ask for a reason. At any step (also after approval / completion).
- Who: the uploader (requester, artist, manager) for their own files; **the task's manager / lead / head for an artist's file**; admin for any file. Others are refused and logged. File lists have `can_edit` per file.
- `POST /attachments/:publicId/replace` (file + reason): the new file takes the same task, version, delivery, change, comment, purpose and sharing; the old row is soft-deleted (`Changed: <reason>`). Logged `ATTACHMENT.DELETED` (old) + `ATTACHMENT.UPLOADED` (new) with links both ways.
- `DELETE /attachments/:publicId`: files of a delivery can now be deleted too (before: never). The only file of a delivery without a link gives 409 `LAST_FILE` (use Change).
- Bell to the people working on it (managers / artists of the task; the requester for a file they see). Not for drafts or files still in the "Submit work" window.
- Item 225 (pastel look) was tried locally and dropped by the user; nothing of it is in this release.
- Tests: API 1892 passed, 0 failed (16 checks for item 226; the old "delivered files cannot be deleted" check follows the new rule); DB tests 52 passed.

## 0.155.0 (2026-12-31): What's new at most once a day (item 223)
**Run patch `database/patches/2026-12-31_whats_new_daily.sql` on the live DB before the new version starts** (safe to run twice; also removes the Showcase test tables if the earlier showcase patch was run).
- The **What's new window is back** (item 200 had switched it off), now **at most once a day**: when D-Map opens, or at 09:00 (India) when it is already open. Once seen ("Got it" or close) it comes again only with a new release. The day is kept on the server (`users.whats_new_shown_on`), so a restart or another device does not show it again.
- `POST /me/whats-new/shown`, `GET /me/whats-new` has `shownToday`, `/me/summary` has `whatsNewDue`. Logged `WHATS_NEW.SHOWN`.
- **Showcase** (team news page + 11:00 / 16:00 popup) was built and then **removed the same day** at the user's request ("showcase nai acha lag raha, nikal do, database se bhi"): no code, no tables. The patch drops the 5 Showcase tables, its event codes and migration line, and clears its bells; Showcase audit log lines stay (the log is never deleted).
- Migration `043_whats_new_daily.sql` (one column). Old migrated data is not touched.
- Tests: API 1877 passed, 0 failed (3 new for item 223); DB tests 52 passed.

## 0.154.2 (2026-12-31): "Acceptance pending" count = its rows (item 222)
No database change, no patch.
- Reported for manager Prashant Khade: the Requests tab "Acceptance pending" showed 2, the table showed 1.
- Cause: the tab used the "your turn" number, which also counts an accepted project that still needs its tasks (that project is in the Accepted tab).
- Now the tab count is the number of its own rows (requests to accept + sent back for details).
- The sidebar "Requests" badge of a manager shows the same number (new `pendingRequests` in `GET /me/summary`). Home "waiting for you" is unchanged: it still counts "add tasks" work. PMT, admin and viewer badges are unchanged.
- Tests: API 1874 passed, 0 failed (3 new for item 222).

## 0.154.1 (2026-12-31): Artists of one project see each other's files (item 221)
Same fix as 0.153.2 on main. No database change, no patch. Details: `docs/progress/PLAN-221-ARTISTS-SEE-PROJECT-FILES.md`.
- Reported on WR-2026-000036: an artist from a sister vertical could not see the file another artist delivered on the same project (the manager could).
- Every artist with a task in the project (also from a sister vertical) now sees, previews and downloads the files and delivered links of all its tasks, with the uploader's name highlighted. Read only: the other tasks stay locked; no pins, comments, sharing or uploads on them. Files not submitted yet stay with their uploader. Downloads are logged as before.
- Tests: API 1867 passed, 0 failed (8 new for item 221).

## 0.154.0 (2026-12-30): Project name rule: only open projects count (item 220)
No database change, no patch. Manager's answers to the PLAN-215 questions (2026-12-30): whole company, **only open projects**, block with suggestions, capitals / spaces ignored.
- A name is blocked only while another project with it is **open**: draft, requested, sent back for details, accepted, in progress, on hold (migrated ones too). Completed, cancelled and rejected projects no longer block a name (0.151.0 counted every project).
- The message now says the other project is still open and that two open projects with the same name cause confusion in search; the person picks a suggested name or writes their own unique name. Suggestions are free among open projects.
- `docs/progress/PLAN-215-UNIQUE-PROJECT-NAME-DUE-DATE.md` and its read-only duplicate query updated.
- Tests: API 1863 passed, 0 failed (4 new for item 220).

## 0.153.1 (2026-12-30): One QC form for a manager who also did the task (item 219)
No database change, no patch.
- User question 2026-12-30: "manager and artist same hai to 2 baar puchega?" Decision: **one form with all 7 questions**.
- When the same person has the manager form (3 questions) and the artist form (4 questions) of a task, they now get **one bell / mail**, **one line** in "questions waiting", **one pop-up / task card form** with two parts ("As the manager", "As the person who did the work") and **one Send**.
- The answers are still saved per form (manager / artist), so reports do not change. Every question is checked before anything is saved. One `QC.ANSWERED` log row per form (`one_form: true`). An old open page that sends one form at a time still works (item 217).
- API: `GET /tasks/:id/qc` `mine.role = "both"`; `POST /tasks/:id/qc` `{ role: "both", answers: { cm, cu } }`; `GET /qc/pending` one line per task.
- Tests: API 1859 passed, 0 failed (5 new for item 219).

## 0.153.0 (2026-12-30): Cancel the change, not the project; no reminders for cancelled projects (item 218)
No new table or column. **2 live patches** (run after deploy, safe to run again). Details: `docs/progress/PLAN-218-CHANGE-CANCEL-CANCELLED-PROJECTS.md`.
- **Project open again only for a change.** When every live task is Completed or has an open change asked after completion, the requester no longer sees "Cancel request": the server refuses it (422 `CHANGE_ONLY_REOPEN`). The requester card of the work has a new **Cancel this change** button (before the artist starts). Managers keep "Cancel request". Reported on WR-LEG-2999 (project cancelled only to drop Change 4).
- **Cancelled / rejected projects are closed work.** Their tasks are never "your turn" (Home count, lists), not in the 7-day answer window, and get no job mail or digest count (review reminder, deadline alerts, accept / review reminders, hold alerts, weekly overdue, digest, escalations). Reported on WR-LEG-1536 / WR-LEG-1817.
- **Migration:** new step P09 in `09_data_fixes.sql` (last): open task of a cancelled / rejected old project -> Cancelled (artist released, open change cancelled, logged).
- **Patches:** `database/patches/2026-12-30_cancelled_project_tasks.sql` (the same fix on live: TSK-LEG-1972, TSK-LEG-2151) and `database/patches/2026-12-30_restore_WR-LEG-2999.sql` (TSK-LEG-3747 + WR-LEG-2999 back to Completed, Change 4 stays Cancelled). Each ends with a CHECK row.
- Tests: API 1855 passed, 0 failed (12 for item 218, both patches run twice).

## 0.152.1 (2026-12-30): QC questions for a manager who also did the task (item 217)
No database change, no patch.
- A manager who is also the artist of a task gets two QC forms (manager questions and artist questions). After the manager form was answered, the artist form never opened: the server always took the manager form ("You already answered these questions") and the link only opened the task.
- Now the open form comes first (manager, then artist). The form sends which questions it answers; the pop-up "Later" stays on the manager form.
- Reported on TSK-LEG-3900 (Change 4). Fixed in `qc.service` (`forTask`, `answer`, `later`) and `components/qc.js`.
- Tests: API 1843 passed, 0 failed (5 for item 217).

## 0.151.0 (2026-12-30): One name per project, and the deadline date always shown (item 215)
No database change, no patch. Details: `docs/progress/PLAN-215-UNIQUE-PROJECT-NAME-DUE-DATE.md`.
- **No two projects with the same name.** Checked in the whole company against every project (open, completed, cancelled, drafts and migrated; deleted ones do not count). Capital/small letters and extra spaces do not count ("diwali  Campaign" = "Diwali campaign").
  - The request form checks the name while it is typed: "This name is already used by WR-… Please give this project a different name." Up to 3 free names to pick with one click: "<name> – <brand>", "<name> – Dec 2026", "<name> 2". The button stays off until the name is free.
  - The server refuses a used name on a new request, a project a manager starts for a requester, and a rename (requester, manager, Super Admin): 409 NAME_TAKEN with the free names.
  - "Repeat" copies the old name, so the form shows the free names at once.
  - Older projects that already share a name stay as they are; they are checked only when their name is changed. A project may change the capitals of its own name.
- **Deadline date always shown** (Home, Projects, Tasks, Changes, My Team): the date on top and the reminder under it. "Due tomorrow" is amber now; red stays for late and due today. Task and project pages: "30 Dec 2026 · Due tomorrow".
- Tests: API 1838 passed, 0 failed (9 for item 215). Lint: no new problems in the changed files.

## 0.150.0 (2026-12-29): The D-Map helper, a chat bot for everyone (item 214)
No database change, no patch. Details: `docs/progress/PLAN-214-DMAP-HELPER-CHATBOT.md`.
- A purple bot button in the bottom right corner on every D-Map page (phone: above the bottom menu). Its own drawn face: blinking eyes, glowing antenna, a soft float; a red number = overdue + due today.
- First sign-in of the day: the bot waves and says hello by name with today's work ("3 items are waiting for you: 1 overdue, 2 due today").
- The panel speaks English and fits the person:
  - Creative team: Overdue, Due today, To start, Sent back to fix; own work only.
  - Manager / Creative Lead: New requests, To review, Not assigned, Team overdue; plus my team, who is on leave, best projects.
  - Requester: To approve, Open projects, Overdue projects, Need details; never artist names.
- **Permission based:** a button, number, step ("how do I …") or answer shows only when the person has that permission (for example no "Start a new request" without the right to raise a request).
- Ask anything: today's work, overdue, due today / soon, to start, sent back, approvals, requests, not assigned, my tasks, my projects, done this month, team, leave, holidays, best projects, my manager, my profile, who to contact, notifications, pinned, what's new, a WR- / TK- / TSK- / CR- number, "how do I …", "report an issue", or a project / task name. Small typing mistakes are understood.
- Rule-based (no AI, nothing leaves D-Map). Answers only read, with the same visibility rules as the lists (a requester never sees artist names).
- Best projects: last 90 days, 25% on time + 25% few changes + 25% most work + 25% fast requester approval; top 5 with the reasons.
- **Report an issue (item 213 change):** the support team gets ONE email instead of one each.
  - To = the Help required person with the Manager role (several: the first in the Help required order; none: the first person); CC = the others.
  - Everybody still gets the bell; the others' email part is closed as "in CC".
  - Same for the person's replies and when they open the issue again. Help required order is now kept as the admin set it.
- Every hello / question logged (DATA.REPORT_VIEWED, resource assistant, intent + question). Tests: API 1829 passed, 0 failed (28 for item 214, 1 for the one support email).

## 0.149.0 (2026-12-29): Report an issue, with screenshots (item 213)
**Run `database/patches/2026-12-29_support_tickets.sql` (after the 0.136.0 patch), before the new version starts.** Details: `docs/progress/PLAN-213-REPORT-AN-ISSUE.md`.
- Support menu (side menu, account menu, Help required window): **Report an issue**. What goes wrong, how urgent, up to 3 screenshots (paste Ctrl+V, drop, choose, or "Take screenshot" on a computer). D-Map adds the page, browser, screen, app version and the last error id.
- The person gets "Our support team will help you out" with a ticket number (SUP-2026-000001), on screen, in the bell and by email. The Help required people get a bell + email with the screenshots attached.
- **My issues** for everyone; **Support issues** (D-Map page + Dashboard > Support) for the Help required people + Super Admin: reply, In progress, Resolved (note for the person); the person can add details and open it again within 7 days.
- Every step logged (SUPPORT.*, views, screenshot opens, refused access, at most 5 reports an hour).
- New tables support_tickets, support_replies, support_ticket_files (migration 042). Migration data not touched. Tests: API 1800 passed, 0 failed; DB 52 passed; patch tested twice.

## 0.148.0 (2026-12-29): Tasks no longer start by themselves (item 212)
- Before: after the artist accepted with a start date, the 00:01 IST job `task_auto_start` moved the task to In progress on that date.
- Now: auto start is off. The task stays "Accepted" until the artist presses "Start work", also after the start date. The real start day (the day of "Start work") is saved, as before (item 68).
- The job still runs every night and is logged in `scheduled_job_runs` (0 tasks, summary "auto start is off"), so Admin > Jobs shows it. Switch: `AUTO_START_ON` in `backend/src/worker/jobs/index.js`.
- Old history rows "Started automatically" stay as they are. No DB change, no patch. Tests: API 1771 passed, 0 failed.

## 0.147.3 (2026-12-29): A task with two people at once is listed once (item 211)
- Problem (live, TSK-LEG-4029, Video team): the same task showed twice in the task lists, once per person (Prashant Khade, Mohan Patil). The old D-Map let several people have one task; the migration kept one assignment per person, and the list joined every active assignment.
- Fix: `/tasks` lists one row per task (the latest active assignment); the Artist column shows every person who has it now ("Mohan Patil, Prashant Khade"). The requester side still sees "Creative team" / the manager's name as before. Totals and rows now match.
- The project page already showed one row. No DB change, no patch (the data is not touched). Tests: API 1771 passed, 0 failed.

## 0.147.2 (2026-12-29): Phone lists: space between the cards (item 210)
- On phones (up to 768 px) every list (Home, Projects, Tasks, Changes, Pinned, My work, a team member's work …) showed its cards stuck together in one box. Now each row is its own rounded card with a 10 px gap; the task / change / your-turn stripes, pinned and locked colours stay. Empty / loading boxes keep their white card.
- CSS only (`app.css`). Desktop tables and My Team cards (already 12 px apart) unchanged. No DB change. Tests: no API change.

## 0.147.1 (2026-12-29): Member page filter chip looks like a proper filter (item 209 fix)
- "Showing: Overdue ✕" was a plain text cross. Now a filter pill: icon, "Showing", the filter name in bold, and a round close button (hover / keyboard focus ring, label "Remove the filter …").
- Frontend only (`teamMember.js`, `app.css`). No DB change. Tests: no API change (1770 passed on 0.147.0).

## 0.147.0 (2026-12-29): My Team numbers open the matching list (item 209)
- My Team table: each member's number (Tasks, Changes, In review, Due today, Due in 7 days, Overdue; Open projects / Waiting for a requester) is a link to the member page showing exactly that work.
- Member page: the numbers on top are buttons. A click filters the list below to that work (the right tab opens), with a "Showing: … ✕" chip to show everything again. A second click on the same number also clears it.
- The list follows the same rule as the number: the person has the task now (pending / accepted assignment) and the work is running / in review / due / overdue; projects: open or waiting projects they asked for. So the number and the list match (tasks + changes tabs together for In review / Due / Overdue).
- API: `GET /tasks` (`show` = tasks_running | changes_running | in_review | due_today | due_week | overdue) and `GET /work-requests` (`show` = open_projects | waiting_projects), both with `personId`. Same visibility as the lists.
- No DB change, no patch. Tests: API 1770 passed, 0 failed.

## 0.146.1 (2026-12-29): Artist on a teammate's page: all their tasks, changes and projects (item 208)
- Problem: an artist opened a teammate in My Team; the numbers said "Tasks running 18" but the Tasks tab said 0. The tabs (0.145.0) used the viewer's own list rights, and an artist's lists hold only their own tasks.
- Fix: on a creative teammate's page (shared team), an artist's Projects / Tasks / Changes lists show all the teammate's work. Projects open read only (item 207). Tasks / changes are listed locked ("Not your task", no click), unless they are the artist's own.
- Lists everywhere: a row with `can_open: false` is shown locked and does not open.
- Projects page lists / search for artists: no change (only with `personId` of a teammate).
- No DB change, no patch. Tests: API 1769 passed, 0 failed.

## 0.146.0 (2026-12-29): Artists open their team's projects from My Team, read only (item 207)
- My Team -> Team projects: an artist now opens every project listed there (the project's team is theirs, or a member of their team is / was on one of its tasks), also without a task of their own. Was: locked "No task of yours".
- Read only: project details, the task list with who works on what (tasks do not open: "Not your task"), assets (open / download), output (file names only: no preview, no download), comments (read, no writing), updates / timeline. No action, no upload, no share.
- Not in the Projects page lists or search (only from My Team).
- Every open is logged as before (`DATA.WORK_REQUEST_VIEWED`, grant via `team_peek`); blocked actions (task, output download, comment) answer 403 and are logged.
- API: `GET /work-requests/:id` adds `team_peek`; attachment rows of such a page have `name_only` + no `downloadPath` for task output.
- No DB change, no patch. Works with the migration data. Tests: API 1768 passed, 0 failed (artist-no-task and item 135 tests updated to the new rule).

## 0.145.0 (2026-12-29): My Team member page: all their projects, tasks and changes with search + filters; copy email / phone (item 206)
- My Team -> a member: below the numbers, the same tabs as the Projects page (Projects / Tasks / Changes; the requester with the simple screens: Projects), every status, with search and the status / vertical / manager filters. Was: only tasks and changes running + open projects.
- "Their" work = projects they asked for (PMT) or work / worked on (any assignment), and the tasks / changes of those. Only what the viewer may see (same lists, same rights, same logs).
- Email and phone of the member with a copy button (as in the project details).
- API: `GET /work-requests` and `GET /tasks` take `personId`.
- No DB change, no patch. Works with the migration data. Tests: API 1767 passed, 0 failed.

## 0.144.1 (2026-12-29): Old projects: a manager who has the task manages and approves it, as in the new flow (item 205)
- Problem (old D-Map projects): a sister vertical manager given a task could not manage it (e.g. give it to her artist); a manager doing her own task could not approve it. New projects worked.
- Cause: 0.143.0 gave no manager rights to a manager from her own assignment, and gave none when the person with the task is in more than one team.
- Fix: the team(s) of the person who has the old task now (latest assignment) are the task's team, also when that person is the manager herself. Her manager rights on her team work there (assign, hold, check, approve, edit), as in the new flow. A person in several teams: every team counts; for the artist list the acting manager's own team is used. Self approval is logged as before (`self_approved`).
- No DB change, no patch. Built for the migration data. Tests: API 1766 passed, 0 failed.

## 0.144.0 (2026-12-29): All assets on every page, manager card order, Home keeps its tab, creative user filter, PMT name search (item 204)
- Assets: the project, task and change pages show EVERY asset of the project: the change assets first (newest change on top), then the project's. Each is tagged Project or Change N (+ the task, when it is another task's change). Change assets open / download for anyone who sees the project (checked on the project, logged as before).
- Manager: work waiting for their check -> Output card on top; otherwise (new request / change, work going on) Assets on top. Project, task and change pages.
- Change page: the project's details card (as on the task page).
- Home: back on Home after opening something, the same tab (Requests / Tasks / Changes) is open again (kept for the browser tab).
- Projects / Tasks / Changes / Pinned: "Creative user" filter for managers / leads / heads (their team's creative users; work they do or did). Search also finds the PMT (requester) name and the project number.
- No DB change, no patch. Works with the migration data. Tests: API 1765 passed, 0 failed.

## 0.143.0 (2026-12-28): Old D-Map tasks: the right task manager can manage them (item 203)
- Problem (live, TSK-LEG-3719): an old D-Map task kept the project's team (Video), but the work was done in another team (Content). The Content manager got "You do not have permission: review.manager_decide".
- RBAC (old `TSK-LEG-` tasks whose team is still the project's team, never given away / back): the manager saved as the task's manager (`responsible_manager_id`) manages the task and opens it from the project. Otherwise the manager of the team of the latest artist (one active creative team) manages it: assign, hold, check, approve, edit. A manager gets no manager rights from their own assignment. If the team is not clear, the old rules stay.
- Assign / task types / edit use that team for artists and task types.
- New tasks: no change. Project manager: no change.
- No DB change, no patch. Built for the migration data (`responsible_manager_id`, `task_assignments`). Tests: API 1762 passed, 0 failed.

## 0.142.0 (2026-12-28): Managers see their team members' work in other teams (item 202)
- Problem (live, WR 3198): TSK-LEG-3998 was done by a creative user of a manager whose own task TSK-LEG-4001 is in the same project of another team; the manager saw 3998 as "Not your task". My Team did not list projects of other teams where the team worked (sister vertical).
- RBAC: a MANAGER / CREATIVE_LEAD / CREATIVE_HEAD sees (view + comment only) a task a member of their team is / was assigned to, in any division, and its project. On that project they open their team's tasks + their own. The task page says "View only · your team member's work"; hold / assign / review / approve: 403 (the task's own manager decides). Checked after "my own assignment" (item 194), so own tasks keep the work buttons.
- Lists: Projects / Tasks include that work. My Team: team projects include other teams' projects where a team member is / was assigned; a member's page lists all their open tasks (any division).
- Every access is logged as before (the grant used is named; via `team_member`).
- No DB change, no patch. Works with the migration data (old assignments in `task_assignments`). Tests: API 1758 passed, 0 failed (item 57 and pin tests updated: othermgr now sees its artist's work).

## 0.141.0 (2026-12-28): Assets on project / task / change pages, project details on the task page, Output by version (item 201)
- **Assets** = a PROJECT asset (no task: pmt_upload, request_brief, or `other` from the creative team) or a CHANGE asset (change_reference). Shown with a tag "Project" or "Change N".
  - Project page: project + every change's assets. Task page: the project's assets (`GET /tasks/:id/attachments?with=project_assets`). Change page: project + this change's assets.
  - The requester, the creative manager and the creative team add assets any time: project page (project asset), task page (`assetOf: 'project'` = project asset), change page (change asset). Replaces the item 193 limits "artist / manager not on the project" and "only the change's requester adds its files". The PMT still adds no output on a task.
  - A creative-side asset reaches the requester only when the manager shares it (same rule as every team file).
- **Project details on the task page**: a "Project details" card (project link, requester with email / phone copy, type of work, project type, brand, creative team, urgency, go live date, final / tentative date, about, where used, who it is for, remarks). Loading it is logged as a project view.
- **Output** (below Assets) on the project, task and change pages: per task, the latest version open (version, sent date, by, files / links, status), earlier versions in a list that opens on click. The requester's simple project page keeps its Output tab (no second Output card).
- Change page: one Assets card (was "Assets for this change" + "Assets of the task") and the Output card; the deliveries stay first on the left.
- Upload log: `after.asset_of = 'project'` + `from_task_id` for a project asset added on a task page; `change_request_id` for a change asset.
- No DB change, no patch (the migration data fits: old briefs = project assets, old PMT change files = change assets). Tests: API 1756 passed, 0 failed.

## 0.140.2 (2026-12-28): "What's new" window switched off for now (item 200)
- New switch `WHATS_NEW_POPUP = false` in `frontend/assets/js/core/features.js`: the window no longer opens by itself after an update. The What's new page in the account menu still lists every release. true = back to once per release.
- Frontend only. No DB change, no patch. Release notes are still written for each version.

## 0.140.1 (2026-12-28): Add task: the task name starts as the project name (item 199)
- "New task for my team" and "New task for a sister vertical": the Task name box is filled with the project name; the manager can change it. Templates keep their own task names.
- Frontend only. No DB change, no patch. Tests not changed (last run: API 1754 passed).

## 0.140.0 (2026-12-28): Assets (requester files) and Output (creative team files); requester contact block (item 198, item 197 fix)
- Naming: requester files = **Assets**, creative team files = **Output**. File tags: Asset, Asset (brief), Change asset, Output, Raw file, Comment.
- Project, task and change pages: the one "Files" card is now two cards, **Assets** and **Output** (same list call, same visibility rules). Upload goes to Assets on the project (requester / manager brief / admin) and to Output on a task or change (creative team).
- Change page: "Reference files for this change" is now "Assets for this change". Ask-for-changes dialog: "Assets (optional)". New request form: "Assets (optional)". Send-work dialog: "Output files". Help tip text updated. Server message for a wrong change asset upload says "assets".
- Item 197 fix: the requester row in the project details is one full-width block (initials, name, division, email + phone pills with copy). Fixes "Started by", "Requester division" and "Creative team" that 0.139.0 hid by mistake (the division now sits in the requester block).
- No DB change, no patch. Tests: API 1754 passed, 0 failed.

## 0.139.0 (2026-12-28): Requester email + phone with copy button in the project details (item 197)
- `GET /work-requests/:id` returns `requester_email` and `requester_phone` (from the user record, always current; the phone comes from the old D-Map through the migration).
- Project page, Details card, "Requested by": the name, then the email and the phone, each with a copy button (works also without browser clipboard access) and a mail / call link. Empty values are not shown.
- Everyone who may open the project sees them (user decision): PMT, manager, creative lead, artist, admin. Opening the project is logged as before (DATA.WORK_REQUEST_VIEWED); copying happens only in the browser.
- No DB change, no patch. Tests: API 1754 passed, 0 failed.

## 0.138.1 (2026-12-28): Help tips open only once per page (item 196)
- The tips of a page are saved as seen the moment they open (`how: 'shown'`), not only on Skip / Got it. A reload, a server restart, browser Back or closing the tab in the middle no longer brings them back.
- A copy of the seen pages is also kept in the browser (per user), so a failed save does not repeat them on that browser. "Show the tips again" (Profile) clears both.
- `POST /me/help/seen` accepts `how: shown | finished | skipped`. The end (finished / skipped) is still logged (HELP.TIPS_SEEN) when the page was already saved; `shown` again is not logged twice.
- PMT project tip points at the new output cards (item 195).
- No DB change, no patch. Tests: API 1753 passed, 0 failed.

## 0.138.0 (2026-12-28): Simple requester (PMT) screens, demo behind a switch (item 195)
- New switch `PMT_SIMPLE` in `frontend/assets/js/core/features.js` (true now). false = the screens as before.
- PMT Projects page: only Projects + Pinned tabs (no Tasks / Changes).
- PMT project page: only Output + Updates. Output = one card per task: simple status (Ready for your check, Being made, Approved, On hold, Cancelled), latest version files, earlier versions folded, Approve + Ask for changes on the card, "Full history" link. The project "Ask for changes" bar and the Timeline card are hidden (Updates tab has the steps).
- PMT Home: "Waiting for your check" lists projects (grouped from the same my-turn task list) instead of Tasks / Changes tabs.
- Phone view: the output cards stay inside the screen (long file names no longer push the card wider); file buttons, Approve and Ask for changes are big and full width on a phone.
- Frontend only: same transitions (pmt_approve, pmt_request_changes, post_completion_change), same logs. No DB change, no patch. Tests not changed: API 1752 passed (0.137.1).

## 0.137.1 (2026-12-28): Whoever works on a task sees it, whatever their role (item 194)
No patch. A manager (or lead) assigned to a task of another team, e.g. a sister-vertical task from the old D-Map (WR 3134: a Content manager doing a Graphic task), now sees that task and its project (pages + lists) with the artist rights there (accept, start, submit, comment, files), never the manager decisions on another team's task. Details: `docs/progress/PLAN-194-ASSIGNEE-OF-ANY-ROLE.md`. Tests: API 1752 passed, 0 failed; lint OK.

## 0.137.0 (2026-12-28): Each side uploads only in its own places; change page order by role (item 193)
No patch. Project files (brief, Files, change reference files) only by the requester (the manager who started the project for / as the requester adds its brief; a manager who raised a change adds its reference files); task files (work, raw files, deliveries, "Files of the task") only by the creative team; comments: everyone in their own. Enforced in the API (403 UPLOAD_BLOCKED, logged) and the drop zones hidden. Change page: PMT sees Deliveries first, artist the reference files first, manager the reference files until work arrives. "Add more reference files" for the person who asked the change. Details: `docs/progress/PLAN-193-UPLOAD-AREAS-BY-SIDE.md`. Tests: API 1751 passed, 0 failed; lint OK.

## 0.136.1 (2026-12-28): Change page: reference files in their own card (item 192)
No patch. On a change page, the files sent when the change was asked (e.g. by the requester) are in a new card "Reference files for this change" under "Deliveries of this change" (the work sent back), so they are no longer mixed with every file of the task. "Files of the task" is unchanged. Details: `docs/progress/PLAN-192-CHANGE-REFERENCE-FILES.md`. Tests: lint OK, frontend only.

## 0.136.0 (2026-12-28): Big files in parts, progress window for downloads (item 191)
PATCH `database/patches/2026-12-28_chunk_upload.sql` (new table upload_sessions, 2 event codes, job upload_cleanup). Downloads show the same window as uploads (MB, %, Cancel); project and brand files come in parts of 5 MB (Range), a broken line goes on from where it stopped (5 tries), the file is checked (size + sha256), a second click does nothing. Files over 5 MB go up in parts: a failed part is sent again, the same file chosen again within 24 hours goes on; the last step is the normal upload route (`X-Upload-Id`) with every check and log. New `POST/GET/DELETE /uploads`, `PUT /uploads/:id/chunk`. Details: `docs/progress/PLAN-191-CHUNKED-UPLOAD-DOWNLOAD.md`. Tests: API 1749 passed, DB 52 passed; patch tested twice.

## 0.135.0 (2026-12-28): Output is the first tab of a project for PMT + manager (item 190)
No patch. Project page tabs for PMT and manager: Output, Tasks, Changes, Updates; it opens on Output when there is output, otherwise on Tasks (or Changes when a change waits). Artists and admin unchanged. Details: `docs/progress/PLAN-190-OUTPUT-TAB-FIRST.md`. Tests: lint OK, frontend only.

## 0.134.2 (2026-12-28): "My requests" renamed "Request status" (item 189)
No patch. For the PMT the menu, title and heading of `/work-requests` say "Request status" (same page, tabs and data); page text explains Acceptance pending / Accepted. Managers keep "Requests"; the admin master-data "My requests" is not changed. Details: `docs/progress/PLAN-189-REQUEST-STATUS-NAME.md`. Tests: lint OK, label only (API 1737 passed on 0.134.1).

## 0.134.1 (2026-12-28): "Upload again" for artists too (item 188)
No patch. Old files from the old D-Map that were not brought over ("File not available"): the artist now gets "Upload again" too (files of their own tasks + the project's files), same rules as the PMT / manager (same file type, upload checks, only while missing, logged ATTACHMENT.UPLOADED reupload with role ARTIST). Details: `docs/progress/PLAN-188-ARTIST-UPLOAD-AGAIN.md`. Tests: API 1737 passed, 0 failed.

## 0.134.0 (2026-12-28): PMT sees only their own projects first (item 187)
No patch. For a PMT, My requests and Projects (Projects, Tasks, Changes tabs) open on "Only my projects"; a dropdown switches to "Everyone's projects" (the whole division, as before; kept in the URL as ?owner=all). Pinned is not filtered. Other roles unchanged. Details: `docs/progress/PLAN-187-ONLY-MY-PROJECTS-DEFAULT.md`. Tests: lint OK, frontend only (backend filter from item 144).

## 0.133.0 (2026-12-24): Turnaround times on the request form (item 186)
PATCH `database/patches/2026-12-24_turnaround_times.sql` (new table turnaround_times + 18 rows from `docs/Digilabs Turnaround Times.xlsx`). After a project type is chosen, an open box (Hide / Show) with the turnaround times of the type of work (table on a computer, cards on a phone). New `GET /reference/turnaround-times`, generator `scripts/generate-turnaround-seed.js`. Also (item 185): under the go live date only the picked urgency shows. Details: `docs/progress/PLAN-186-TURNAROUND-TIMES.md`. Tests: API 1736 passed, DB 52 passed; patch tested twice.

## 0.132.0 (2026-12-24): Request form, urgency picked from the go live date (item 185)
No patch. "How urgent is your request?" is not asked: the go live date (from the next working day, weekends + holidays not counted) picks the urgency (7+ working days Visionary, 5-6 Well-timed, 3-4 Rushed, 1-2 Delayed), shown read only under the date. Details: `docs/progress/PLAN-185-URGENCY-FROM-GO-LIVE.md`. Tests: lint OK, frontend only.

## 0.131.0 (2026-12-24): Migration updates users already in the new D-Map (item 184)
No patch, run the migration again. Part 01: a user already in the new DB gets name, phone, department, job role, designation, location and status from the old D-Map on every run (logged in migration_issues `profile_updated`); missing divisions + roles added as before. Details: `docs/progress/PLAN-184-MIGRATE-USER-DETAILS.md`. Tests: local migration test (2 Dec dump, parts 01-09 + part 01 twice more) all PASS; API not affected (SQL only).

## 0.130.4 (2026-12-24): Dashboard > Emails preview shows the images (item 183)
No patch. The opened email shows the logo + banner (the `cid:` images are sent inline as `data:` for the preview only; the real mail is unchanged). Details: `docs/progress/PLAN-183-EMAIL-PREVIEW-IMAGES.md`. Tests: API 1734 passed.

## 0.130.3 (2026-12-24): No requester review reminder on Saturday, Sunday or a holiday (item 182)
No patch. `pmt_review_reminder` skips Saturday, Sunday and regional holidays (Sunday + holidays were already skipped; Saturday was sent). Run summary `skipped_weekend` / `skipped_holiday`. Details: `docs/progress/PLAN-182-NO-REMINDER-WEEKEND.md`. Tests: API 1733 passed.

## 0.130.2 (2026-12-24): Web project types show their description (item 181)
No patch. Request form: under Web & Digital Solutions the project types show their Master data description instead of the task types; other types unchanged. Details: `docs/progress/PLAN-181-WEB-PROJECT-DESCRIPTION.md`. Tests: lint OK, API 1732 (not rerun, frontend only).

## 0.130.1 (2026-12-24): Team calendar: pick any month and year (item 180)
No patch. Month and Year boxes next to the previous / next buttons (years: 5 back to next year).

## 0.130.0 (2026-12-24): My Team "Team calendar" (item 180)
No patch. Details: `docs/progress/PLAN-180-TEAM-CALENDAR.md`.
- My Team: "Next 2 weeks" is now "Team calendar": a month (Mon-Sun) with previous / next month, division + person filters; per day each person's overdue (red), due (blue), done (green ✓) work and leaves; weekends + holidays grey; click a day for the full list. Phone: one day per row.
- New `GET /team/calendar`, logged DATA.REPORT_VIEWED (resource team_calendar).
- Tests: API 1732 passed.

## 0.129.1 (2026-12-24): Brand report table fixed (item 176)
No patch. "By brand" table in the Overview look, sortable headings, Total row; a click on a brand filters the list below (click again = all). See `docs/progress/PLAN-176-BRAND-REPORT.md`.

## 0.129.0 (2026-12-24): Monthly summary email (item 179)
**Run `database/patches/2026-12-24_monthly_summary.sql` (after the 0.124.0 patch), before the new version starts.** Details: `docs/progress/PLAN-179-MONTHLY-SUMMARY.md`.
- 1st of every month, 09:00 IST: last month's summary (projects asked / completed, tasks + changes done, on time %, top 5 brands, client feedback stars). Super Admin: whole company + one line per division; each Manager: their division(s). Bell + email; once per person per month; nothing to say = no mail.
- New job `monthly_summary`, event `DIGEST.MONTHLY`; switch off with `notify.monthly_summary_enabled` = false or in Jobs.
- Tests: API 1723 passed; patch tested twice on an old build = same as the new build.

## 0.128.0 (2026-12-24): My Team "Next 2 weeks" (item 178)
No patch. Details: `docs/progress/PLAN-178-TEAM-NEXT-2-WEEKS.md`.
- My Team (managers, Creative Leads, admin): new tab "Next 2 weeks": per person the tasks / changes due on each of the next 14 days, overdue, leaves (Full day / Optional / Half day / Short hours / WFH), weekends + regional holidays in grey, red when work is due on a day off or while away; click a number for the list.
- New `GET /team/forecast`, logged DATA.REPORT_VIEWED (resource team_forecast).
- Brand report and Change reasons: the "opened" log now keeps the report name, rows and filters (data_access_logs resource brand_report / change_reasons).
- Tests: API 1718 passed.

## 0.127.0 (2026-12-24): Change reasons report (item 177)
No patch. Details: `docs/progress/PLAN-177-CHANGE-REASONS.md`.
- Dashboard > Reports > Change reasons (Super Admin all, managers / leads their team): done changes by change type, brand, artist whose work was changed, division; cards + filter "Asked by" (Requester review / Requester after completion / Manager); filter End Date = completed date; list of done changes with the reason; Excel with every breakdown.
- New `GET /datatable/admin/change-reasons/data` and `/export`; logged DATA.REPORT_VIEWED / DATA.REPORT_EXPORTED.
- Tests: API 1711 passed.

## 0.126.0 (2026-12-24): Brand report on the Dashboard (item 176)
No patch. Details: `docs/progress/PLAN-176-BRAND-REPORT.md`.
- Dashboard > Reports > Brand report (Super Admin all, managers / leads their team): per brand the projects, done tasks, done changes, on time, late, on time %, average days late and changes asked per task; list of every done task / change below; filter by End Date (= completed date), brand, on time, division, type, FY; Excel with "By brand" + "Work".
- New `GET /datatable/admin/brand-report/data` and `/export`; logged DATA.REPORT_VIEWED / DATA.REPORT_EXPORTED.
- Tests: API 1705 passed.

## 0.125.0 (2026-12-24): Brand suggestions on the request form (item 175)
No patch. Details: `docs/progress/PLAN-175-BRAND-SUGGESTIONS.md`.
- "Which brand is this for?": a list under the box with "Most used by you" (5) and "Your recent brands" (10 other brands), each with its number of requests; only the person's own requests; typing filters; a new brand can still be typed.
- New `GET /work-requests/my-brands`.
- Tests: API 1697 passed.

## 0.124.1 (2026-12-24): No word count bar on the request form (item 174)
No patch. "Tell us about your project": the small coloured progress bar under the description is removed; the message ("N words more needed" / "Looks good · N words left") and "N words written" stay. See `docs/progress/PLAN-174-NO-WORDCOUNT-BAR.md`.

## 0.124.0 (2026-12-24): Order of "What type of work do you need?" (item 173)
**Run `database/patches/2026-12-24_request_type_order.sql` (any time after the 0.120.0 patch).** Details: `docs/progress/PLAN-173-REQUEST-TYPE-ORDER.md`.
- Request types now come as Design & Graphics, Video & Animation, Web & Digital Solutions, Photo, Video & Audio Shoot, Content Writing, Consulting & Advisory (names unchanged; only `request_types.sort_order`). Admin can still change it in Dashboard > Master data > Request types > Sort order.
- Migration: the master-data seed generator sets the same order, so a fresh build / migration gets it too.
- Tests: API 1693 passed; patch tested twice on an old build = same as the new build.

## 0.123.0 (2026-12-24): Task types under each project type; Users page full list, Excel, edit everything, delete (item 172)
No patch. Details: `docs/progress/PLAN-172-PROJECT-TASK-TYPES-USERS.md`.
- Request form "What type of project do you need": each project type shows its task types (from `project_type_task_types`) instead of the description.
- Dashboard → Users: more columns (Phone, Department, Designation, Job role), "Download Excel" (`GET /admin/users/export`, logged DATA.LIST_EXPORTED), Edit can change Division, Department, Designation, Job role, Location and the rest, Delete button with a reason, Activate for any non-active user.
- Tests: API 1692 passed.

## 0.122.0 (2026-12-24): "Is content the final output?" on the request form (item 171)
No patch. Choosing a "Content ..." type of work asks if content is the final output; if it is a video / art / web link the requester picks that type instead and the vertical manager routes the content part internally. "No" clears the type of work. See `docs/progress/PLAN-171-CONTENT-FINAL-OUTPUT.md`.

## 0.121.1 (2026-12-24): "Remember me" on the sign-in page (item 170)
No patch. The "Keep me signed in on this device" tick is now a short "Remember me" (hover = what it does), ticked by default for everyone (app and browser). Untick = signed out as before (12 h / 60 min idle).

## 0.121.0 (2026-12-24): Working days only in every work date; "On leave" shown everywhere (item 169)
No patch. Details: `docs/progress/PLAN-169-APP-HOLIDAYS-ON-LEAVE.md`.
- A NEW or CHANGED work date can never be a Saturday, Sunday or regional holiday, for everyone (managers, PMT, Super Admin): task / change deadline, sister vertical wished date, go live date, manager's tentative date, Correct data dates. 400 names the next working day. Dates already saved stay. Old rule C13 (weekend allowed with a warning) replaced.
- Calendar: `data-work` boxes grey out weekends + regional holidays (`DMapDate.setWorkHolidays`, loaded after sign-in in the app and the Dashboard). Request form go live date is strict now.
- New `GET /leaves/today`; tags "On leave (Full day / Half day / Optional)", "WFH", "Short hours" next to names: With column, task / change / project pages, My Team, team member, manager lists, assign list (leave within the task dates with its type).
- Optional Leave counts as on leave (also for the Creative Lead cover rule).
- Tests: API 1686 passed, DB 52 passed (old tests moved off weekend dates).

## 0.120.0 (2026-12-24): Keep me signed in on phone and PC (item 170)
**Run `database/patches/2026-12-24_keep_signed_in.sql` (after the 0.119.0 patch).** Details: `docs/progress/PLAN-170-KEEP-SIGNED-IN.md`.
- Sign-in page: tick "Keep me signed in on this device" (ON in the installed app, OFF in a browser tab).
- Kept sessions: refresh token only in an HttpOnly cookie `dmap_rt` (SameSite=Strict, Secure on https), rotated at every use; signed out after 90 days without opening D-Map (`auth.refresh_token_days`, was 7 and unused, now 90).
- The access token still ends after 12 h / 60 min idle; the app renews it by itself (`POST /auth/refresh`) and repeats the request. Admin panel pages too.
- An old refresh token used again after 60 s = session closed + `AUTH.REFRESH_REUSE_DETECTED`. Sign out, password change, inactive user, "Sign out device" end it at once.
- Sign out works with an ended access token (cookie). "My devices" shows "Kept signed in".
- New columns `user_sessions.refresh_prev_hash`, `refresh_rotated_at`, `refresh_expires_at` (migration 039).
- Tests: API 1675 passed, DB 52 passed.

## 0.119.0 (2026-12-24): Leaves: backup, yearly holiday list (regional + optional), 3 optional leaves a year (item 168)
**Run `database/patches/2026-12-24_holiday_kind_leave_backup.sql` (after the 0.117.0 patch).** Details: `docs/progress/PLAN-168-HOLIDAYS-OPTIONAL-BACKUP.md`.
- Holidays have a kind: regional (no work, as before) or optional (any 3 a year per person). Only regional ones are days off.
- Dashboard > Setup > Holidays: two lists per year, "Upload Excel" (sheets Regional + Optional, preview then save, replaces the year) and "Download Excel format". Demo file: `docs/Holiday_List_2027_Upload_Format.xlsx`. Logged as HOLIDAY.IMPORTED.
- Leaves: a backup of the same division is required except for Short Hours and WFH; the leave mail names the backup; the backup gets a bell + email. People on leave those days cannot be picked.
- Leaves cannot start / end on a Saturday, Sunday or regional holiday (calendar greys them out); regional holidays are not counted in the days.
- Optional Leave only on an optional holiday of the year, at most 3 a year (Jan - Dec).
- New API: `GET /leaves/backups`, `GET /leaves/optional-days`, `POST /holidays/import`, `GET /holidays/template`; `kind` on `/holidays`; `backupUserId` on leaves.
- Calendar (`datePick.js`): date boxes can block weekends + holidays or allow only listed days.
- Item 169 listed (holidays / weekends blocked in the whole app, "On leave" shown everywhere): `PLAN-169-APP-HOLIDAYS-ON-LEAVE.md`.
- API tests: 1645 passed, 0 failed. DB tests: 52 passed.

## 0.118.0 (2026-12-23): Old projects with every task / change completed come over as Completed (item 167)
No database change, no patch. Details: `docs/progress/PLAN-167-REVIEW-PENDING-DONE.md`.
- Legacy migration part 09, new fix P08: an open old project whose every live task has the old status "completed" and every live change is completed / cancelled has its tasks still in review (manager or requester review) set to COMPLETED; P02 then completes the project with the date of its last task (example WR-LEG-1770).
- Each fixed task: one migration_issues row ("Data fix P08") and one timeline row (legacy_data_fix, source migration). Summary key `p08_review_pending_tasks_completed`.
- 2 Dec dump: P08 418 tasks, P02 347 projects completed; WR-LEG-1770 completed on 2026-07-03; all count diffs 0, 7/7 checks OK.
- API tests: 1616 passed, 0 failed (no app code changed).

## 0.117.0 (2026-12-23): "Help required" in the side menu (item 166)
**Run `database/patches/2026-12-23_help_contacts.sql` (after the 0.115.0 patch).** Details: `docs/progress/PLAN-166-HELP-REQUIRED.md`.
- Side menu > Support > Help required (phone: account menu), for everyone: a popup with a message and the people to contact for a D-Map issue (role, email, phone, WhatsApp; click to mail / call / chat).
- The admin picks the people in the same popup (Pick people): a dropdown of the registered Digilabs users; designation, email and phone come from the user record (nothing typed). Logged as CONFIG.SETTING_CHANGED with before / after.
- New API: `GET /help/contacts`, `GET /help/contacts/people`, `PUT /help/contacts` (settings.manage). New setting `help.contacts` (message + picked user ids).
- API tests: 1616 passed, 0 failed. DB tests: 52 passed.

## 0.116.0 (2026-12-23): Migrate only this financial year's work (item 165)
No database change, no patch. Details: `docs/progress/PLAN-165-MIGRATE-THIS-FY.md`.
- Legacy migration (part 02): a project comes over only when one of its tasks / changes ended on or after the year start (1 Apr), has no end date but had activity after it, or is still open. Then the whole project comes, with all its tasks and changes.
- A project without any task comes over only when it was requested on or after 1 Apr.
- Left-out projects are listed once in the issues ("financial_year"); their tasks, changes, files and history are not reported as orphans.
- `npm run migrate:legacy -- --apply --from YYYY-MM-DD` sets another year start. Part 02 summary shows the skipped counts; 99 validate counts only the in-scope rows.
- Test on the 2 Dec dump: 34 projects left out (33 without a task), all differences 0, all checks OK.

## 0.115.0 (2026-12-23): Old D-Map work never shared with the requester (item 164)
**Run `database/patches/2026-12-23_legacy_closed.sql` (after the 0.114.0 patch) before the new version starts.** Details: `docs/progress/PLAN-164-LEGACY-NOT-SHARED.md`.
- Legacy migration part 09, new block P07: approved by the manager but never shared (old `intimate_client = 0`, no date) = Completed + internal (P07a); last change not shared = change closed (P07b); completed and never shared = "Closed in old D-Map" (P07c). Each fix in migration_issues + the timeline.
- Projects whose work is all done (internal too) become Completed (P02). Open / in progress / shared and waiting / change work keep their status.
- New column `tasks.legacy_closed` (migration 036). Tag, task page, search and Dashboard work sheet show "Closed in old D-Map".
- Also on projects and changes (migration 037, user point 5): P07d changes completed without sharing, P07e projects where nothing was shared. Tag on project list / page and change rows; Dashboard Projects + Changes column "Closed in old D-Map". Reopen or send to requester removes the mark (logged).
- A migrated manager approval no longer locks the internal tick; only an old share does. Send to requester clears the mark (logged `was_closed_in_old_dmap`).
- Migrated manager approval text now says "never shared with the requester" when nothing was shared.
- Local test on the 2 Dec dump: P07a 84, P07b 5, P07c 115, P07d 24, P07e 29, P02 8; 0 never-shared tasks left in requester review.
- API tests: 1607 passed, 0 failed. DB tests: 52 passed.

## 0.114.3 (2026-12-23): Bell and alerts in the same layout
No database change, no patch. Email unchanged.
- Bell and phone / computer alert now look the same: **task name** / project name - task ID (· Change N) · project ID / what happened / Due · priority · by who / extra text.
- `GET /notifications`: each item has `card` (heading, sub, what, meta, extra); old rows without a project or task keep their title.
- The requester never sees an artist's name (D-016): "by the creative team".
- API tests: 1600 passed, 0 failed.

## 0.114.2 (2026-12-23): Push alerts show the work first, with details
No database change, no patch. The bell and the emails stay as they were.
- Alert title = the task name (or the project name). Text: what happened; task ID (+ change) and project ID + name; due date, High / Critical priority, who did it.
- The requester never sees an artist's name in an alert (D-016): "by the creative team".
- API tests: 1599 passed, 0 failed.

## 0.114.1 (2026-12-23): Push alerts not lost to a copy without push keys
No database change, no patch.
- A worker without push keys (for example a local copy on the same database) no longer takes push jobs and closes them as "push off"; it leaves them to the server that can send them. Found by the user: the test alert came, real alerts did not.
- API tests: 1597 passed, 0 failed.

## 0.114.0 (2026-12-23): D-Map as an app (PWA) + push alerts on phone and computer (item 163)
**Run `database/patches/2026-12-23_push_alerts.sql` (after the 0.113.0 patch) before the new version starts. New package `web-push`: run `npm install`.** Details: `docs/progress/PLAN-163-PWA-PUSH.md`.
- Installable app (manifest, service worker, icons, offline page; no data is cached).
- Every bell notification also comes as a push alert on the devices where the person turned alerts on; a click opens the page and marks it read.
- Turn on: banner under the top bar (Not now = 14 days) or Profile > Alerts & app (turn on / off, test alert, my devices + Remove). Sign out = no more alerts on that device.
- Off unless `PUSH_DELIVERY_ENABLED=true` + VAPID keys in `.env`; tenant setting `push.enabled`. Only browser push services are accepted.
- Logged: `PUSH.*` events, every device attempt in `notification_deliveries` (channel `push`), outbox job `push.deliver`.
- API tests: 1596 passed, 0 failed. Database tests: 52 passed. Patch tested twice on the old build = new build.

## 0.113.0 (2026-12-23): Help tips on every page (item 162)
**Run `database/patches/2026-12-23_help_tips.sql` (after the 0.112.0 patch) before the new version starts.** Details: `docs/progress/PLAN-162-HELP-TIPS.md`.
- First visit of a page: short tips with the part of the page highlighted (per role); Back / Next / Got it / Skip tips.
- "?" button in the top bar shows the page's tips again; Profile > Help tips > "Show all tips again".
- Pages: Home (general tour), My work, Projects, New request, Project, Task, Change, My Team. Phone: the card at the bottom.
- Logged: `HELP.TIPS_SEEN` (page, finished / skipped, reset).
- API tests: 1575 passed, 0 failed. Database tests: 52 passed. Patch tested twice on the old build = new build.

## 0.112.2 (2026-12-23): "Cancel task" and "Cancel this change" point to each other
No database change, no patch.
- "Cancel task" pressed by mistake while a change is open: a button "Cancel only Change N" opens the change window instead (when the change can still be cancelled).
- Cancel task buttons shortened ("Keep task" / "Cancel only Change N" / "Cancel whole task"); every window's buttons now wrap inside the window instead of running out of it.
- "Cancel this change" window: an orange note on top "This cancels only Change N (VN), not the task", with "Go to Cancel task" for the whole task.
- Lint clean (frontend only).

## 0.112.1 (2026-12-23): Clear warning on "Cancel task"
No database change, no patch.
- The "Cancel task" window now says in a red box that the whole task is cancelled, including its open change (named, e.g. "Change 1 (V2)"), that the people are told and that it cannot be undone. If a change is open it points to "Cancel this change" to drop only the change. Buttons: "Keep task" / "Cancel only Change N" / "Cancel whole task" (wrap inside the window); reason required as before.
- Lint clean (frontend only).

## 0.112.0 (2026-12-23): Answer shared work within 7 working days (item 161)
**Run `database/patches/2026-12-23_review_waits.sql` (after the 0.111.0 patch) before the new version starts.** Details: `docs/progress/PLAN-161-ANSWER-IN-7-DAYS.md`.
- Work shared with the requester must be approved, sent back for changes or put on hold within 7 working days (Mon-Fri, holidays skipped).
- The requester reminder (09:00 + 17:00) shows "working day X of 7" and the warning that D-Map is paused after that.
- After the 7th working day a window blocks every page for the requester until they answer (not on the page of that work).
- Only work shared after the patch ran counts; old and migrated work is never blocked suddenly.
- Manager / Creative Head / admin: "Give extra days" (1-30, reason). Logged: `REVIEW.EXTRA_DAYS_GIVEN`, `REVIEW.ACCESS_PAUSED` (once per share) + timeline.
- API tests: 1568 passed, 0 failed. Database tests: 52 passed. Patch tested twice on the old build = new build.

## 0.111.0 (2026-12-23): Manager raises a change; the requester confirms it (item 160)
**Run `database/patches/2026-12-23_change_requester_check.sql` (after the 0.110.0 patch) before the new version starts.** Details: `docs/progress/PLAN-160-MANAGER-CHANGE-CONFIRM.md`.
- Task / change page > "Raise a change" for the manager on work that went to the requester (in review or completed): same form as the requester, a new version opens, the team can start at once.
- The requester gets a window on every page until they answer "Yes, it is needed" or "No, not needed" (reason).
- No + not started: the change is cancelled at once. No + started: the manager chooses "Continue" or "Cancel the change" (also after the start), with a reason.
- Logged: `CHANGE_REQUEST.RAISED_BY_MANAGER`, `REQUESTER_CONFIRMED`, `REQUESTER_DISPUTED`, `DISPUTE_DECIDED` + timeline steps.
- API tests: 1555 passed, 0 failed. Database tests: 52 passed. Patch tested twice on the old build = new build.

## 0.110.0 (2026-12-23): Difficulty required for tasks and every change (item 159)
**Run `database/patches/2026-12-23_change_complexity.sql` before the new version starts.** Details: `docs/progress/PLAN-159-COMPLEXITY-REQUIRED.md`.
- Each change (V2, V3 ...) has its own difficulty (low / medium / high / ultra), required on Accept change and Assign change; on reassign only when the change has none yet.
- A task without a difficulty cannot be assigned until the manager picks one. Old (migrated) work too.
- "Edit change" can change the difficulty (reason, timeline line). Change page + project page show it.
- Logged: audit `after.change_complexity` and step metadata `change_complexity {from, to}`.
- API tests: 1533 passed, 0 failed. Database tests: 52 passed. Patch tested twice on the old build = new build.

## 0.109.0 (2026-12-23): Email log for the admin (item 158)
No database change, no patch. Details: `docs/progress/PLAN-158-EMAIL-LOG.md`.
- Dashboard > Manage > Emails: every email with the person (name + full email), project, task / change, requester and status (sent, failed, waiting, or why it was not sent).
- Filters, sort by column, Excel download, open an email to see its content and tries, "Send again" for a failed one (reason, logged).
- The old Emails tab of Logs is replaced by this page.
- API tests: 1526 passed, 0 failed.

## 0.108.1 (2026-12-23): Sections open by default (item 157)
No database change, no patch. Details: `docs/progress/PLAN-157-SECTIONS-OPEN.md`.
- Project, task and change pages open with every section expanded; each can be closed with its arrow (not remembered).
- Lint clean (frontend only).

## 0.108.0 (2026-12-22): Edit a task or a change; internal work at approval or in Edit task (items 153 to 156)
No database change, no patch. Details: `docs/progress/PLAN-153-EDIT-TASK-CHANGE.md`.
- Task page > "Edit task" for managers: internal work, name, task type, how many, difficulty, instructions. Reason required. Unticking internal on a "Done internally" task sends it to the requester.
- Change page > "Edit change": what has to change, instructions. Reason required.
- Logged: audit `TASK.UPDATED` (before / after, reason) + task timeline step "Details changed by the manager" (not shown to the requester). The artist gets a bell.
- Internal work (item 154): no box on create any more. The requester sees every task. At review the manager opens "Approve & send to requester" and ticks "Internal work" in that panel when the requester need not check it; then the requester sees "Done internally" (bell, no files, nothing to check).
- "Done internally" tag on the project page rows, lists, pins, Home, team member page, search, task and change pages.
- API tests: 1511 passed, 0 failed. Database tests: 52 passed.

## 0.107.0 (2026-12-22): Managers correct project details, with a reason (item 152 B)
**Run `database/patches/2026-12-22_project_details_corrected.sql` before the new version starts.** Details: `docs/progress/PLAN-152-REQUEST-FORM-TYPES.md`.
- Project page > "Edit details" for the project's manager (Creative Head, admin, covering Creative Lead): name, description, brand, urgency, type of work / project (same vertical), go live date, where used, who for.
- A reason is required. The requester gets a bell + email with each change ("Brand: old → new") and the reason.
- Logged: audit `WORK_REQUEST.DETAILS_CORRECTED` (before / after, reason, who) and a step on the project Updates.
- Internal work (item 151): the requester's Updates no longer show steps of internal tasks; "Send to requester" says it undoes an internal approval pressed by mistake.
- API tests: 1488 passed, 0 failed. Database tests: 52 passed.

## 0.106.1 (2026-12-22): Request form: types with what they include, live word count (item 152 A)
No database change, no patch. Details: `docs/progress/PLAN-152-REQUEST-FORM-TYPES.md`.
- "What type of work" and "What type of project" are lists with a search box, one below the other. Each choice shows its description from the master data as a grey line.
- The project description counts live: words written, words still needed, words left.
- Screen change only: lint is clean, the API tests were not run again (1476 passed in 0.106.0).

## 0.106.0 (2026-12-22): Internal work, approved without the requester (item 151)
**Run `database/patches/2026-12-22_internal_tasks.sql` before the new version starts.** Details: `docs/progress/PLAN-151-INTERNAL-TASKS.md`.
- Add task: "Internal work" tick. Manager review: "Approve only (internal)" completes the task without the requester (only for work that never went to them).
- The requester does not see internal work anywhere and gets no message, feedback or QC question about it. The final task goes to them as before.
- "Send to requester" on a completed internal task starts the requester's review after all.
- Dashboard: Internal Work column; the requester columns of internal tasks say "Not needed".
- API tests: 1476 passed, 0 failed. Database tests: 52 passed.

## 0.105.1 (2026-12-22): Sign-in pages on phones look like the PC (item 150)
No database change, no patch. CSS only. Details: `docs/progress/PLAN-150-LOGIN-MOBILE.md`.
- Phones: one purple scene with moving aurora lights; the brand, headline and the 3 features on top, the form as a white card in the same scene. Nothing goes wider than the screen.
- Same on Sign up, Forgot password, Set password and Change password. The PC layout is unchanged.

## 0.105.0 (2026-12-22): Pinned work on My work and Projects (item 149)
No database change, no patch. Details: `docs/progress/PLAN-149-PINNED-EVERYWHERE.md`.
- My work and Projects: a "Pinned" tab with its count next to the other tabs. Projects shows pinned projects, then pinned tasks and changes.
- The pin counts are right after pin and unpin, and the same everywhere (the menu summary counted pins of deleted or hidden work).
- Home keeps all pins in its box. A pinned change opens its own change page.
- API tests: 1457 passed, 0 failed (3 new: pin counts match after pin / unpin).

## 0.104.1 (2026-12-22): The page refreshes after pin / unpin and after feedback (item 148)
No database change, no patch. Details: `docs/progress/PLAN-148-REFRESH-AFTER-ACTION.md`.
- Pin / Unpin: the list and Home's "Pinned" update at once.
- Manager's QC questions window and the requester's feedback window: after Send or Later the page behind shows the new state.
- After any action the page reloads where it was scrolled, not at the top.
- Screen change only: lint is clean, the API tests were not run again (1454 passed in 0.103.0).

## 0.104.0 (2026-12-22): One calendar for every date (item 147)
No database change, no patch. Details: `docs/progress/PLAN-147-ONE-CALENDAR.md`.
- Every date in the app and the Dashboard now opens the calendar of "When do you want to go live?" (35 date fields, also filters and windows, and every new one by itself).
- Month and year lists, Today, and Clear for dates that are not required. Rules on which days can be chosen are unchanged.
- Screen change only: lint is clean, the API tests were not run again (1454 passed in 0.103.0).

## 0.103.0 (2026-12-22): Comment required below 3 stars, ask old work for feedback, old step times, manager Away (item 146)
**Run `database/patches/2026-12-22_feedback_ask_manager_away.sql` (after `2026-12-21_output_feedback.sql`) before the new version starts.** Details: `docs/progress/PLAN-146-FEEDBACK-ASK-AWAY-OLD-TIMES.md`.
- Feedback: with 1 or 2 stars the comment is required (screen and server). From 3 stars it stays optional.
- The 0 to 10 answer and the NPS are hidden everywhere. Old answers stay in the database.
- Admin, Creative Head and managers can ask the requester for feedback on old D-Map work: on the project page (project and approved tasks / changes) or on Dashboard > Client feedback (up to 50 projects at once). Logged as FEEDBACK.ASKED.
- Migration: old work before July 2026 gets step times from other old columns (first task = accepted, first file = submitted, review table = approvals, change user row = given, change file = submitted). 4,093 steps on the 2 Dec dump. Steps without any old time show "Not found" in the Dashboard tables and Excel.
- Manager "Away" on Home: choose Creative Lead(s) and until when (at most 7 days). A manager on leave in D-Map turns cover on by itself. While covering the Creative Lead can accept, send to another vertical, make / assign tasks, approve and accept changes, but never delete, cancel or reject. Banners for both, "by X for Y (away)" on every step, "Done for you" list, "I am back".
- A Creative Lead no longer has manager decisions while the manager is there (verticals without a manager: as before).
- API tests: 1454 passed, 0 failed. Database tests: 52 passed. The old data migrates without errors; admin tables and Excel still match cell by cell.

## 0.102.0 (2026-12-21): Feedback on every approved output, own items on Home (item 145)
**Run `database/patches/2026-12-21_output_feedback.sql` before the new version starts.** Details: `docs/progress/PLAN-145-FEEDBACK-AND-OLD-DATES.md`.
- After approving a task or change the requester gives 1 to 5 stars ("How happy are you with the output?") and a comment. The completed project asks quality, on time and communication. The 0 to 10 question is gone.
- Below 3 stars the comment box of that question opens by itself.
- "Later" works 3 times per feedback and comes back the next day. After that the feedback must be given. The form and the message say how many are left.
- Requester's Home: only tasks and changes of their own projects (and of a colleague they cover). Before, it had those of the whole division.
- Request form: the tentative date below the urgency cards is gone.
- Dashboard > Client feedback has the feedback of tasks and changes too.
- API tests: 1420 passed, 0 failed. Database tests: 52 passed. The old data migrates without errors on the new database.

## 0.101.1 (2026-12-21): Orange delivery date notice, cleaner urgency cards (item 145)
No database change, no patch. Details: `docs/progress/PLAN-145-FEEDBACK-AND-OLD-DATES.md`.
- "Ask for changes": the notice that the delivery date will move is orange.
- Request form: the urgency cards no longer show working days or a date.
- Screen changes only: lint is clean, the API tests were not run again (1399 passed in 0.101.0).

## 0.101.0 (2026-12-21): Clear dates, scheduled requests, brief received (item 144)
**Run `database/patches/2026-12-21_execution_schedule_brief.sql` before the new version starts.** Details: `docs/progress/PLAN-144-SCHEDULE-BRIEF-EXECUTION.md`.
- Projects page: requesters can choose "Only my projects" for projects, tasks and changes.
- Request form: "How urgent is your request?" (tentative timeline) and "When do you want to go live?" (required) replace the two old date questions. A note says that files can be added later.
- A request can be sent on a later working day. Until then only the requester, their cover and the admin see it.
- The final deadline of a project is the latest deadline of its tasks and changes. Overdue and the deadline alerts follow it, so the counts of old projects can change.
- "Did you receive the brief?" is asked when a project or task is accepted, or ticked later. Every answer is logged.
- Complexity is in the details of tasks and changes. Video output: number of scenes and voice overs.
- Links stay when files expire; the page and the warning mail say so.
- Dashboard: six new columns. Fixed: the raw data had lost its project deadline.
- API tests: 1399 passed, 0 failed.

## 0.100.1 (2026-12-21): TATs and all columns in the Excel downloads (item 143)
No database change, no patch. Details: `docs/progress/PLAN-143-EXCEL-TAT.md`.
- The Projects, Tasks and Changes sheets of the Overview report had no TAT columns. They now have every column of the three tables.
- The Export of the Projects, Tasks and Changes pages was checked cell by cell: it already had the same values as the table. Not changed.
- API tests: 1366 passed, 0 failed.

## 0.100.0 (2026-12-21): Breakdown tables, Feedback section, Weekly report on one page (item 142)
No database change, no patch, no `--apply` needed. Details: `docs/progress/PLAN-142-OVERVIEW-BREAKDOWN.md`.
- Overview: 4 tables below Status at a glance (Digilabs vertical, creative user, requester, client division) with projects, tasks, changes, pages and shares. One master filter and sorting for all 4, plus own filters and sorting per table.
- Each table, or the full report, downloads as Excel with the projects, tasks and changes behind the numbers.
- New menu section Feedback: client, manager and CU feedback, each with a Digilabs vertical filter.
- Weekly report is one menu item; its four parts are tabs in the page.
- Removed: Power BI page, Main report page and its API. Old links open the Overview.
- "Show me" in What's new now also opens Dashboard pages.
- API tests: 1360 passed, 0 failed.

## 0.99.2 (2026-12-21): Output tab error fixed (item 141)
No database change, no patch. Details: `docs/progress/PLAN-141-OUTPUT-TAB-ERROR.md`.
- The Output tab of a project said "Could not load. checks is not defined" (since 0.99.0). Any project where a delivery of the current round is listed could show it, old or new.
- Checked every frontend and backend file for other undefined names. No API change, so the API tests were not run again (1336 passed in 0.99.1).

## 0.99.1 (2026-12-21): Old output links show without a new migration (item 140)
No database change, no patch, no `--apply` needed. Details: `docs/progress/PLAN-140-OLD-OUTPUT-LINK.md`.
- A migrated task with an output link said "No file or link in this delivery": the old D-Map kept the link on the task / change. The newest migrated delivery now takes it from there (output box, Files, Output tab, Approve window).
- API tests: 1336 passed, 0 failed.

## 0.99.0 (2026-12-21): The output first, submitted links with the files (item 139)
No database change, no patch; the migration part takes effect with the next `migrate:legacy -- --apply`. Details: `docs/progress/PLAN-139-OUTPUT-FIRST.md`.
- Task and change pages start with a highlighted output box (link, files, note), with Approve / Ask for changes right under it.
- Files (task, change, project) and the project's Output tab also list the submitted links. The PMT sees only links the manager shared.
- A project opens on its Output tab when work waits for this person's check.
- Long links and long words stay inside their box, also on phones.
- Migration: the old output link (task / change) goes into the newest delivery of that version. 2 Dec dump: 638 of 638 links.
- API tests: 1335 passed, 0 failed.

## 0.98.0 (2026-12-21): Migration leaves out pending users (item 138)
No database change, no patch; takes effect with the next `migrate:legacy -- --apply`. Details: `docs/progress/PLAN-138-PENDING-USERS.md`.
- Old D-Map users with `account_status = 'pending'` are not migrated (15 on the 2 Dec dump). Each one is listed in the migration report.
- Copies brought over by an earlier trial run are soft-deleted and their email is freed.
- A pending user who has work in the old D-Map still comes over, so no project or task is lost (none on the 2 Dec dump).
- Tested on the 2 Dec dump: new database and over an earlier trial run: SUCCEEDED, users 222 -> 207, skipped + reported 15. API tests: 1333 passed, 0 failed.

## 0.97.1 (2026-12-21): My Team: rows that cannot be opened (item 135)
No database change, no patch. Details: `docs/progress/PLAN-135-TEAM-OPEN.md`.
- Team projects (and the member page) listed the whole team's work, but an artist may open only work with a task of theirs: a click gave a "no permission" error. Such rows now show "No task of yours" / "Not your task" with a lock and are not clickable. The lock text has its own "Access" column (member page: right end of the card). The access rule itself is unchanged.
- "With" (item 136): first person + "+N" instead of every name; hover shows all names, a click opens a window with names and roles. Used in Team projects, the Projects page, cards and the project page. See `docs/progress/PLAN-136-WITH-COLUMN.md`.
- Phones and tablets (item 137): My Team tables are clean cards with a "Sort by" list; the tabs of Projects / My work fit on the screen; filters two per row; smaller number boxes. "Show finished too" has a visible tick box and shows only on Team projects. See `docs/progress/PLAN-137-RESPONSIVE.md`.
- API: `can_open` on `/team/projects` items and on the tasks / projects of `/team/members/:id`.
- API tests: 1333 passed, 0 failed.

## 0.97.0 (2026-12-21): Tab counts on My work and Projects (item 134)
No database change, no patch. Details: `docs/progress/PLAN-134-TAB-COUNTS.md`.
- My work: tabs All / Tasks / Changes with counts, like the Projects page; Open / Done is a small switch next to the search. The separate "18 tasks, 1 change" text is gone.
- Projects: fixed, the Tasks and Changes counts were empty until one of those tabs was opened.
- API tests: 1331 passed, 0 failed.

## 0.96.0 (2026-12-21): Mail OFF = no email queued (item 133)
No database change, no patch. Details: `docs/progress/PLAN-133-MAIL-OFF.md`.
- `MAIL_DELIVERY_ENABLED=false`: a new notification keeps its bell row, but no `notification.deliver` job is queued; the row is closed at once as SKIPPED `mail_disabled` (+ audit `NOTIFICATION.SKIPPED`, `at: queue`). So nothing can be sent later, whether or not the worker runs.
- The API no longer warns "N email(s) are waiting ... the WORKER is not running" while mail is OFF.
- API tests: 1330 passed, 0 failed.

## 0.95.0 (2026-12-18): Manager counts the tasks of their vertical, cancelled too (item 132)
No database change, no patch. Details: `docs/progress/PLAN-132-MANAGER-TASK-SCOPE.md`.
- Dashboard for a manager or lead: a task belongs to them by its Task manager vertical (the vertical of its creative user). Cancelled tasks (artist released) are no longer missed in "Status at a glance", the Tasks page and the Excel.
- Works on MariaDB (live): the task list of the manager's verticals is worked out in simple queries, the scope SQL only uses `t.id IN (list)`. Fixes the INTERNAL error on the overview.
- Checked on the 2 Dec dump: every manager's tasks = the tasks of their vertical (missing 0, extra 0). API tests: 1329 passed, 0 failed.

## 0.94.1 (2026-12-18): Task manager fix (item 131)
No database change, no patch.
- Dashboard "Task manager" = the top manager of the creative user's vertical, also when that is the creative user themself. Before, a vertical's only manager who did the work showed another vertical's manager (for example "Kiran Thekootu, Web Application" for "Bhagwan Parab, Graphic").
- Checked on the 2 Dec dump: Tasks 2750 of 2750 and Changes 1809 of 1809 have the manager vertical = the CU vertical. API tests: 1316 passed, 0 failed.

## 0.94.0 (2026-12-18): Task manager = the creative user's manager (item 131)
No database change, no patch. Details: `docs/progress/PLAN-131-TASK-MANAGER.md`.
- Dashboard Tasks and Changes (and their Excel): "Task manager" is the Manager of the creative user's vertical, and "Task manager vertical" is that vertical.
- Several managers: the top one (a current manager, then the most senior designation, then the earliest). This can be the creative user themself, so the two verticals always match.
- Works the same for migrated data (checked on the 2 Dec dump).
- API tests: 1316 passed, 0 failed.

## 0.93.0 (2026-12-18): Dashboard artist on cancelled work (item 130)
No database change, no patch. Details: `docs/progress/PLAN-130-DASHBOARD-ARTIST.md`.
- Dashboard Tasks and Changes: "Assigned creative user" and "CU vertical" show the last person who had a cancelled task or change (also after "Correct data"). Before, they were blank.
- API tests: 1315 passed, 0 failed.

## 0.92.0 (2026-12-18): "Correct data" artist shows on the page (item 129)
No database change, no patch. Details: `docs/progress/PLAN-129-CORRECT-ARTIST.md`.
- The artist set with "Correct data" now shows on the task and change page:
  - done work: the row becomes Completed ("Name (done)");
  - cancelled work: the row stays Released and shows as "Name (stopped)".
- Before, a released or "said no" row hid the name ("Nobody yet").
- Cancelled tasks and changes show who had them ("Name (stopped)").
- API tests: 1314 passed, 0 failed.

## 0.91.0 (2026-12-18): "Status at a glance": tasks without their changes (item 128)
No database change, no patch. Details: `docs/progress/PLAN-128-GLANCE-TASKS.md`.
- Dashboard Overview, "Status at a glance": the Tasks column counts the task itself (V1), like the Tasks grid. A task with a change counts as Completed (or Cancelled), and its change counts only in the Changes column.
- API tests: 1312 passed, 0 failed.

## 0.90.0 (2026-12-18): Old D-Map steps in the Dashboard (item 127)
No database change, no patch. The migration changed: run `--apply` again (tonight's real run does that). Details: `docs/progress/PLAN-127-OLD-STEPS.md`.
- Migration: the old history's work steps (accepted, submitted, manager approved / sent back, PM approved, change asked, project accepted / completed) are saved with the new app's step codes. Change steps go on their task. The old "shared with client" date fills that step where no step exists. Old review reminders get the new reminder code.
- Dashboard: old Projects, Tasks and Changes now show step times, TATs, start dates, change counters, "completed by" and reminder counters. Old rows without a Start step use the saved start date.
- Work from before 2026-07 has no history in the old D-Map, so those cells stay empty (the old admin panel showed N/A too).
- Checked on the 2 Dec dump: the migration succeeded and the fixes and checks are the same as before. API tests: 1311 passed, 0 failed.

## 0.89.0 (2026-12-18): Lists load more on scroll (item 126)
No database change, no patch. Details: `docs/progress/PLAN-126-AUTO-LOAD.md`.
- App lists (Home, My work, Requests, Projects, tasks, changes) have no Prev / Next any more. Scrolling down loads the next items by themselves, on desktop (table) and phone (cards).
- At the end of the list: "All N shown". If loading fails: "Could not load more." with **Try again**.
- Pin / Unpin only flips the button; the list does not jump back to the top. The pinned item moves to the top on the next visit.
- The Dashboard (admin panel) tables keep their own pages.
- API tests: 1311 passed, 0 failed.

## 0.88.0 (2026-12-18): "Correct data" for everything (item 125)
No database change, no patch. Details: `docs/progress/PLAN-123-ADMIN-CORRECT.md` (section "Item 125").
- The Super Admin's **Correct data** now also changes:
  - project: name, brand, description, type of work, type of project, vertical, requester, project manager;
  - task: name, description, task type, task manager, artist (V1);
  - change: what has to change, details, artist.
- Works on cancelled and completed work too. A reason is required, and every change is on the timeline and in the audit log, by name.
- API tests: 1311 passed, 0 failed.

## 0.87.0 (2026-12-18): Dashboard pages at a clean address (item 124)
No database change, no patch. Details: `docs/progress/PLAN-124-ADMIN-ROUTES.md`.
- The Dashboard (admin panel) pages now open at `<app>/admin/<page>`, for example `/digilabs/dmap/admin/overview`, the same style as the app (`/digilabs/dmap/projects`). There is no `api` in the address.
- Old links (`/digilabs/dmap/api/datatable/admin/<page>`) redirect there (301), so bookmarks keep working.
- The data calls are unchanged (`<api>/datatable/admin/.../data`).
- API tests: 1306 passed, 0 failed.

## 0.86.0 (2026-12-18): Super Admin "Correct data", tracked (item 123)
No database schema change, no patch. Details: `docs/progress/PLAN-123-ADMIN-CORRECT.md`.
- **Correct data** button for the Super Admin on the project, task and change pages:
  - project: status and Needed by;
  - task and change: status, start date, end date, deadline and work pages;
  - also for completed, cancelled and old work.
- A reason is required, and the start can never be after the end.
- Tracked three ways:
  - the timeline row "Corrected by the admin" (old → new), not shown to the PMT;
  - the audit log, with before and after values;
  - `row_version` goes up.
- The Dashboard uses the corrected work pages and start date (one pages rule in every grid).
- Data check: 2 new checks, "0 work pages" and "start after end" (11 in total).
- API tests: 1304 passed, 0 failed.

## 0.85.0 (2026-12-18): final migration rules, gaps Excel, Old / New marker (item 122)
No database schema change, no patch. Details: `docs/progress/PLAN-122-MIGRATION-FINAL.md`.
- Migration part 09:
  - **P06**: in a Completed project every round, change and assignment is closed, and empty start / end / deadline get the nearest known dates.
  - **T07**: start after end → start = end, for every old task and round.
  - Each fix is logged in `migration_issues` with the old value.
- `migrate:legacy`: after `--apply` it writes `missing-dates-count-<date>.xlsx`. Sheets: Tasks, Changes, Fixes done. `-- --gaps` writes it alone (read-only).
- Data source (Old D-Map / New D-Map, from the `LEG` numbers):
  - a column with a filter in the Dashboard grids (Projects, Client requests, Tasks, Changes, Main report, Raw data) and their Excel;
  - an "Old D-Map" tag on the project, task and change pages;
  - shown on the Data check rows.
- Tested on MySQL 8.4 with the 2 Dec dump, run twice with the same result. API tests: 1293 passed, 0 failed.

## 0.84.0 (2026-12-17): light / dark mode (pushed by the user)
- Light and dark mode, one theme choice shared by the app and the Dashboard, with theme icons.
- Admin pages: inline script hashes are now taken from files with Windows line endings changed to `\n` (CSP fix).

## 0.83.0 (2026-12-17): clear pages, type icons, My team tables (item 120)
No database change, no patch. Details: `docs/progress/PLAN-120-PAGES.md`.
- Home = what needs my attention; new **My work** (Open / Done, only my own tasks and changes, Done = 90 days + search); **Requests** tabs Acceptance pending / Accepted / All / Pinned (filters only on All; the requester's is "My requests"); new **Projects** page with Projects / Tasks / Changes tabs, search, filters, Status + With columns. `/tasks` opens Projects › Tasks.
- One icon per kind of work (project folder, task tick box, change arrows) in lists, titles and breadcrumbs.
- My team: scorecards filter the table; members and team projects as sortable tables (cards on phones).
- API: `/tasks?assigned=open|done`, `/tasks?q=`; team projects carry status, overdue and With.
- API tests: 1293 passed, 0 failed.

## 0.82.0 (2026-12-17): same status everywhere, "With", versions, Data check (item 119)
No database change, no patch. Details: `docs/progress/PLAN-119-CONSISTENCY.md` (audit: `AUDIT-119-CONSISTENCY.md`).
- Updates / timeline, the "Where is my project" card, Dashboard cards, Overview pipelines and the status table use the 9 statuses. Status table inverted: rows Projects / Tasks (V1) / Changes, columns = statuses, numbers open the list.
- "With: name (role)" next to the status for everyone (requester: "Creative team" instead of artist names); Dashboard / Excel column "Waiting on" is now "With". The person who held work sees "Your turn (on hold)".
- Project page: each task shows V1, V2 … with their own status; the Changes tab uses the change status. A change is "Upcoming" by its own start date.
- Held task without a deadline in its round: "Last deadline" = the last one set (task 4099).
- Month / FY: tasks by task end date (V1), changes by change end date, projects by project end date; blank → 00. Tasks grid: "Task status (V1)".
- Home "On hold by you"; lists filter by vertical and manager (Creative Head); accept after a move fills the type of work from the vertical; artists see only their own work in the Dashboard.
- New admin page "Data check" (9 checks, Open per row, one-click Fix for project status).
- API tests: 1288 passed, 0 failed.

## 0.81.0 (2026-12-17): admin tables as per the "DMap Admin Table Format" sheet (item 118)
No database change. Details per column: `docs/progress/PLAN-118-ADMIN-TABLES.md`.
- Request Accepted By = the manager who accepted. Project Manager = the project's manager now, with their vertical. Task Manager vertical = the task's vertical. Assigned Creative User = the person who has / did the work (one name).
- Project Start Date = the first real start of a task; Project End Date = the client's last approval, blank while anything is open.
- Task / Change Start Date = the day the person really started. Client response time = the client's first reaction (approve, changes, hold, cancel a change).
- Client requests: Status Description (sent back / moved / cancelled + reason), first Request time, the manager's first Response, TAT.
- Video Duration in seconds; No. of Concept Created = a number; Change Version N/A on tasks; change counters N/A on changes; Month / FY = when the project closed.
- Column names as in the sheet ("Request Accepted By", "Project Internal TAT"); extra columns hidden but still filterable.

## 0.80.0 (2026-12-17): sister vertical types, Overview status table, workflow charts
No database change, no patch. Old and migrated projects are not affected (the rule applies only to a project moved with "Send to sister vertical").
- **Item 114:** a project moved to a sister vertical: its new manager must choose the type of work + project type of their team on "Accept request" (only their team's types; the server checks). The accept log keeps the old and new types. The old team's managers are released from the project; the accepting manager becomes the project manager.
- **Item 115:** Dashboard Overview starts with "Status at a glance": the 9 statuses (rows) × Projects / Tasks / Changes (columns) + totals, for the chosen period and team. Same rule as the Status column (drafts left out).
- **Item 117 (task 4099):** when every open task of a project is on hold (for example the requester held the only task), the project shows "On hold" too, and is not "Overdue". Same rule on the main pages, the project list filter, the Dashboard grids, the Overview table and Excel.
- **Item 116:** `docs/WORKFLOW-BY-ROLE.md`: one chart per role (Requester, CM, CL, CH, CU, Admin, automatic steps) with edge cases and a quick test list.
- API tests: 1270 passed, 0 failed.

## 0.79.1 (2026-12-17): upload limit, Say no removed, project page fix
No database change. The patch `2026-12-17_upload_100mb.sql` is still advised (setting = 100).
- **Upload fixes (item 111, after the user's check on 0.79.0):** a file over 100 MB is now refused when it is chosen (forms keep files until Send, so the old check came too late); the server never takes more than 100 MB even if the setting still says 500 (patch not run); Cancel is a clear "Cancel" button on each file.
- **No "Say no" (item 113):** the person given a task no longer has a "Say no" button. If it must go to someone else, the manager uses "Give to someone else"; if it is not needed, "Cancel task". Old "Said no" steps stay in the history.

## 0.79.0 (2026-12-17): one status everywhere (item 107)
No database structure change. **Run `database/patches/2026-12-17_upload_100mb.sql`** (one setting: upload limit 100 MB; before or after the new version). Decisions: D-044. Details: `progress/PLAN-107-STATUS.md`.
- Projects, tasks and changes show one of 9 statuses: Acceptance pending, More details needed, Accepted, Upcoming, In progress, Under review, Completed, Cancelled, On hold.
- Second status: "Your turn" for whoever acts next; "Waiting on: ..." for the admin; "Overdue".
- Filters by both in the lists (API `phase`, `overdue`, `waiting`).
- Dashboard and Excel: columns Status, Waiting on, Overdue, Days overdue; the breakdown bar uses the 9 statuses.
- "Save as draft" removed (the user: not needed now). A rejected request shows "Cancelled" and "Not accepted by the manager".
- **"Do not accept" removed** (item 109, the user): to turn a new request down the manager uses "Cancel request" (reason required). Old rejected requests keep "Cancelled" with "Not accepted by the manager".
- **Change status (item 112):** a cancelled change shows "Cancelled". The change the task is on now follows the task: task on hold → change "On hold", task cancelled → change "Cancelled". The task page shows "Latest change: Change N · status" (with the cancel reason) and links to it. Change rows and the change page use the same 9 words. No database change; old and migrated changes work the same way.
- **Uploads (item 111):** 100 MB a file for everyone (setting `upload.max_file_mb`, was 500). The upload window shows each file's size and the MB sent, with Cancel per file and "Cancel all". A bigger file is stopped before it is sent. Dashboard imports (Excel, rate card, highlight pictures) stay at 10 MB.
- **"Progress" card removed** from the project page (item 110, the user: the percentage is of no use). The 5 steps "Where is my project" stay.
- **Brand library hidden** (item 108, the user: "future me use karenge"): not in the menu, no link on the project page, `/brands` opens the home page. Files and data stay. To show it again: `BRAND_LIBRARY = true` in `frontend/assets/js/core/features.js`.

## 0.78.0 (2026-12-17): clear notifications, open bugs fixed (item 106)
**Before the new version starts: run `database/patches/2026-12-17_notification_clear.sql` (migration 026).** Decisions: D-043. Full list: `progress/PLAN-106-BUGFIXES.md`.
- **Bell:** "Clear all" and an x per notification. Rows are kept for the admin (`cleared_at`), event `NOTIFICATION.CLEARED`.
- **Dashboard:** new pages "Users and roles" and "Logs"; edit a task, a change and a request; upload leaves; deleting asks for a reason.
- **Requests:** save as draft; a double click makes one project.
- **Pages:** an open project, task or change page shows new steps without a reload. Comments can have files and can be corrected. Managers share a file with the requester by a button.
- **Rules:** work count 1 to 99,999; no new task in the past; completed work not in the future; a task cannot be given again to the same person.
- **Old projects:** no feedback forms, no reminders until somebody works on them.
- **Numbers:** every version of a task shows its own dates on the task page, in the Dashboard and in the Main report.
- **Logs:** role always filled, edits with old and new text, refused downloads, highlight pictures.
- **Fonts and icons** are served by D-Map; the browser no longer loads them from other servers.

## 0.77.0 (2026-12-16): D-Map V03 (item 105)
**Before the new version starts: run `database/patches/2026-12-16_v03_flow.sql` (migration 025, new role, steps and notices).** Decisions: D-042.
- **Giving work:** person + deadline in one window, required. Warnings for a past date, leave, holiday and too much work, with a better suggestion. Search in the task types. A linked task can have a number of working days instead of a date.
- **Deadlines:** "Change deadline" with a required reason; expected and actual deadline for a sister vertical; the first deadline and every move stay visible.
- **Changes:** no deadline from the requester; "Cancel this change" works until the artist starts, then D-Map asks: approve, ask for changes or put on hold. Buttons only on the newest version; older versions link to it.
- **Sending work:** file or link required. Progress is shown for every upload. The approver sees the artist's numbers in the approve window and can correct them (new table `submission_corrections`).
- **Requests:** "Send back for details" and "Send to sister vertical" are two buttons. Requesters cannot pick weekends or holidays.
- **"Say no" by an artist:** red alert for the manager with suggested people.
- **Files:** small previews and a short private cache, so a preview opens faster. Access check and log are unchanged. Raw files are listed on the requester's My work until opened.
- **Quality questions:** pop-up for the manager after the work is done.
- **Dashboard:** Excel download works without the internet; pipelines for tasks and changes; a click opens the filtered list.
- **Managers can start a project** for a requester (`POST /work-requests/for-requester`, `GET /me/requesters`); an unknown requester is added and invited.
- **New role `CREATIVE_HEAD`**. Bell notices for every action on related work.
- **Simple English** for buttons, titles, hints, step names, notices and mail headings of the main D-Map. The hints "DH will be notified" and "Manager will be notified" on the request form were removed: D-Map never sent such a message.
- **People who lose a task are told** (cancelled, sent to a sister vertical, given back). The sister manager hears about an approval (bell only). The requester gets a mail when a finished project is opened again.
- E2E tests: the local copy applies the V03 patch to itself; button names and rules updated.

## Tests only (2026-12-16): E2E tests in the browser (item 104)
- No change in the app (still 0.76.0). New: `tests/e2e/`, `playwright.config.js`, npm scripts `test:e2e:copy`, `test:e2e`, `test:e2e:report`, dev dependency `@playwright/test`.
- 282 tests on a local copy of the migrated data: 223 passed, 59 failed. Of the 111 document cases: 88 passed, 19 failed, 4 to check by hand.
- Findings: `docs/progress/BUGS-104.md` (B-01 to B-44), nothing fixed yet. Filled document: `docs/DMap_UAT_Test_Results_2026-12-16.docx`. Details: `docs/progress/PLAN-104-E2E.md`.

## 0.76.0 (2026-12-16): phone layout, Dashboard numbers match, old-data report (item 103)
- User: "mobile ui ... responsive chahiye", "data ... konse konse projects hai jisme gadbad hai", "admin pannel ... ek bhi data me missmatch na ho", "deploy ... error page".
- **Phone (103.1):** Dashboard tables turn into cards at phone width (each cell with its column name), a "Sort by" picker, full-width search, bigger buttons / filters / pager (40 px). App: more space above the bottom bar, the Dashboard button is icon only on small phones. Fix: New request page showed the word "null".
- **Old-data report (103.2):** `database/reports/2026-12-16_data_check.sql`, READ ONLY (2 SELECTs: counts per check, then the full list with project / task numbers). 28 checks: wrong data (dates in the wrong order, completed project with open tasks, all tasks done but project open, ...) and missing info (no end date, no logs, ...). No fix; the user fixes the projects. T04 counts only tasks never submitted (tasks waiting for review have a real end date: 566 -> 2 on the 2 Dec data); T09 renamed "started after its deadline (late or wrong date)". Fix in the OLD D-Map, then the final migration (user 2026-12-16). New `database/reports/2026-12-16_old_dmap_data_check.sql` (READ ONLY, runs on the OLD database): the same 11 "Wrong data" checks with old ids (work_requests.id / tasks.id / issue_assignments.id), where to fix (tasks or the latest change) and what to do; same counts as the new-DB report on the 2 Dec data (P02 1, P03 18, P05 50, T04 2, T06 2, T09 114, R02 2).
- **Dashboard numbers (103.3)**, checked on the migrated 2 Dec data (60 checks, admin + a manager; every Overview number vs the grids vs the DB):
  - Overview "Task pages" was 0 for an admin with no division (it only counted the viewer's own divisions) -> now = completed task pages in view (= Tasks grid), 10,767 on the 2 Dec data.
  - "Change pages" was always 0 (Overview, people table, Changes / Tasks / Projects grids) while the Main report showed 6,454 -> one pages rule everywhere (`model.pagesOf`: the count typed on submit, else the old task / change count). Change costs now use those pages too.
  - Overview months and date ranges counted by the UTC day; the grids show the IST day (1 project moved between May and June) -> IST everywhere; "overdue" / "due in 7 days" use today in IST.
  - Cancelled changes count 0 pages everywhere (like the Main report).
  - By design (not a mismatch): for a manager, a Projects row shows the whole project (also other teams' tasks), the Tasks grid only their team's tasks.
- **Maintenance page (103.4):** design kept (already good on phone + laptop); now reloads itself every minute and opens D-Map when it is back.
- **Old data fixed by the migration (user 2026-12-16: "Migration mein auto-fix"; the OLD database is never changed):** new part `database/legacy-migration/sql/09_data_fixes.sql` (runs after 08, logged per row in migration_issues "Data fix ..." + a status_history row `legacy_data_fix`):
  P03 Completed project with a task still in review -> task COMPLETED (taken as approved: open round closed, open change resolved); P02 every task done -> project COMPLETED;
  P05 In progress with no task -> back to Accepted; T04 never submitted but end date -> end date emptied; T06 start before the request -> start = request day (not when the task also ended before it);
  R02 submitted / closed round without end date -> its submit day (never before its start). 2 Dec data: 20 + 1 + 26 + 2 + 1 + 4 rows; all 99_validate checks OK.
- **Task dates on the Dashboard (user: "task ka start date end date"):** the Tasks grid showed the dates of the task's LATEST change (empty while a change was open: 28 start / 43 end dates looked missing). Now the task = V1 dates (round 1), like the Changes grid shows each change; Overview months + task pages use the same V1 end date.
- **Result on the migrated 2 Dec data (start / end / work count of projects, tasks, changes):** 0 completed projects / tasks / changes without start or end date or with start after end; work count 0 only on 1 change (old change id 1466, the old D-Map saved 0: fill it in the old D-Map). Dashboard: 60 checks, admin 0 mismatches.
- Old-DB report: P05 only In progress (Accepted without task is fine), checks fixed by the migration say "Nothing to do", new W01 / W02 (finished task / change with work count 0).
- No DB change, no patch.

## 0.75.0 (2026-12-15): artists see the projects of their tasks (item 102)
- User: "artist logo ko bhi projects dikhne chahiye jiske task usko assigned hai ... click vo hi karenge jo unke honge".
- Artist: Projects shows only projects with a task they are / were assigned to (any division; before: every project of the division). The project page lists every task and change; only their own open, others are greyed with a highlighted amber "Not your task" tag + amber left bar (and still 403). Output tab: project files + own tasks' files.
- Same rule in search, pins, dashboard counts, brand list. Other roles unchanged. No DB change, no patch.

## Unreleased (2026-12-15): deploy port 1010
- User: deploy on port **1010** (1008 is already used on the server). Default `PORT` (env.js + `.env.example`) is now 1010 (was 3000); Postman `baseUrl` -> `http://localhost:1010/api`.
- The real port still comes from `.env` `PORT` (set by the user; `.env` is never edited by the tool). Also check `FRONTEND_URL` / `APP_URL` if they carry a port, and the reverse proxy / firewall.
- `migrate:legacy -- --free-lock` (see 0.74.2 notes) and the lock PROBLEM line now points to it.

## 0.74.2 (2026-12-15): legacy migration fixes from the live trial run
- Live apply stopped at 08_others: `Data truncated for column 'leave_type'`. The old D-Map has 2 leave values the new app did not know:
  leave_type **Policy** (90) and inform status **Same-day Info** (494). Added to the new app (migration 024, Dashboard > Leaves
  filters / form / badges, leave mail text "Informed the same day"). New leaves keep the current rules (Planned / Unplanned, Inform / Not Inform).
- Safety net in 08_others: any other leave value the new lists do not know (also empty values) no longer stops the run: the row
  comes with the default and the old value is listed in migration_issues (`invalid_value`, `defaulted`).
- Patch `2026-12-15_migration_list_013_017.sql`: old patches made 5 tables without their schema_migrations line (dry run "misses 5 migrations"). RUN by the user.
- Fix: a failed part left its `migration_runs` row RUNNING, so the next run said "another migration part is RUNNING". Now only the DB lock means "running"; --apply marks left-over RUNNING rows ABORTED.
- Files step: missing-file issues now go in batches of 500 (the per-row inserts were slow and died on a network drop, `EHOSTUNREACH`).
- New `npm run migrate:legacy -- --free-lock`: a run that died on a network drop can leave its DB connection holding the run lock. This closes only that connection (same DB user, idle > 60 s); changes no data.
- **Patch `2026-12-15_leave_values_from_old_dmap.sql`** (check: policy 1, same_day 1, migration 1). Run BEFORE the next --apply.

## 0.74.1 (2026-12-15): Old files not brought over -> "Upload again"
- User: "migration nai karte (files) ... file nai mila to reupload de denge ... pmt ko chahiye and manager ko bhi chahiye to reupload kar sakte hai".
- The legacy migration loads the file RECORDS only (no file copy). A migrated file whose bytes are not on the server shows **File not available** (download off) with **Upload again** for the PMT (files they can see, own projects) and the manager / lead / admin; artists see "ask the manager".
- Upload again puts the file into the SAME record, at the place the record points to (`legacy/...`; the DB rule "file identity is immutable" stays untouched), so name, version and delivery links stay; same upload checks; the same file type only; only while missing (409 otherwise; never overwrites). Logged ATTACHMENT.UPLOADED with `reupload: true` + sha256.
- Download of a missing old file: 410 `FILE_MISSING` with a plain message (no error-log row per click). File lists add `missing` and `canReupload`.
- If the old files are copied to `<UPLOAD_DIR>/legacy/` later after all, they show up by themselves (checked live).
- API: `POST /attachments/:publicId/reupload` (multipart `file`). No DB change, no patch.
- Migration: reset step now also clears image pins (`file_annotations`); schema check for v0.74.0 done (PLAN-59).

## 0.74.0 (2026-12-15): Comments pinned on an image (item 84) + Brand library (item 87)
- **Pins on images (item 84):** in the preview of an image file (PNG, JPG, GIF, WEBP) of a project / task: **Add a pin** -> click the spot -> write the comment. Numbered pins on the image, the list beside it (under it on a phone). **Mark done / Open again**; **Remove** for the person who added it (or a comment moderator). Pins stay in place at any screen size (x / y in % of the image).
  - Who: everyone who may see the file sees its pins; everyone who may comment may add. The creative team can tick **Only the creative team sees it** (internal, never shown to the PMT side). The PMT sees an artist's pin as "Creative team".
  - Bell (no email) for the file's uploader, earlier pin authors and the other parties of the task; the PMT side only when the file is visible to them and the pin is not internal. File rows show "2 open pins" / "3 pins done".
  - Logged: ANNOTATION.CREATED / RESOLVED / REOPENED / DELETED.
- **Brand library (item 87):** side menu (phone: avatar menu) > **Brand library** (`/brands`): every brand of the projects you can see + every brand that has files; search. A brand page (`/brands/<name>`) shows its files grouped: Logos, Fonts, Guidelines, Templates, Images, Other, with picture thumbnails, preview and download. The project page links "Brand library" next to the brand.
  - Add files: PMT + managers / leads (same upload checks as project files: size, type, real content, no programs). Change details / remove: the person who added it, a manager / lead, or the admin. Artists see and download.
  - Brand = the same text as the project's brand (case does not matter). Not project files, so **file expiry (item 60) never deletes them**. Stored under `t{tenant}/brands/`. Remove = soft delete.
  - Logged: BRAND_ASSET.UPLOADED / UPDATED / REMOVED; downloads and previews in data_access_logs (resource brand_asset).
- API: `GET|POST /attachments/:publicId/annotations`, `POST /annotations/:pinId/resolve|reopen`, `DELETE /annotations/:pinId`; `GET /brands?q=`, `GET /brands/assets?brand=`, `POST /brands/assets` (multipart), `PATCH|DELETE /brand-assets/:publicId`, `GET /brand-assets/:publicId/download[?inline=1]`. File lists add `pins`, `openPins`.
- **Patch `2026-12-15_annotations_brand_assets.sql`** (2 new tables + 7 event codes; check: tables_added 2, events 7, migration 1). Migration 023. Run the patch BEFORE restarting the server.

## 0.73.0 (2026-12-15): Compare two versions (item 83)
- Task page > Deliveries: **Compare versions** (when two or more versions delivered something). Change page: **Compare with earlier**.
- Pick any two versions (R1, R2 ...; and the file when a version has several). **Side by side** for images, PDFs and videos; **Slider** for two images: one on top of the other, drag the line (or the bar below) to see what changed. Phone: one above the other.
- Only the files the person may see (the PMT: the files shared with them). Each file opens through the normal preview (logged as a preview). No API or DB change.
- Fix: a window without buttons showed the word "null" at the bottom.
- Checked: Save as template for a Creative Lead (only the own team's tasks) and for another team's manager on a delegated task (only that task; kept for their team), 1366 + 390.

## 0.72.0 (2026-12-15): "What's new" for each role (item 101)
- After an update, a **What's new** window opens once (after sign-in / first page) with the new things **for that person's role**: PMT, Manager + Creative Lead, creative team, Super Admin. Plain feature words with "Show me" links, no technical text.
- "Got it" is kept on the user (every device). The first time: the last 3 releases that have something for the person (default chosen; easy to change, `BACKFILL` in whatsNew.service.js).
- Full list any time: your name (top right) > **What's new** (`/whats-new`).
- The window waits while another window (e.g. the feedback form) is open. Tenant setting `whats_new.popup = false` turns it off.
- Release notes are written by hand per release in `backend/src/config/releaseNotes.js` (who sees each line). Logged WHATS_NEW.SEEN.
- **Patch `2026-12-15_whats_new.sql`** (users.whats_new_seen + 2 event codes; check: has_column 1, events 2, migration 1). Migration 022. Run the patch BEFORE restarting the server.
- DB 52/52, API 1049/1049 (7 new); patch tested twice on MySQL 8.4.

## 0.71.0 (2026-12-15): Handover screen for the Super Admin (item 99)
- Dashboard > Setup > **Handover** (Super Admin only). User: "manager change hua, inactive kiya ... admin karega".
- **Needs a handover**: inactive people, or people without a manager / lead role on the team, who still hold open work (projects they manage, tasks they are responsible for, open changes), per team with counts. **Everyone with open work** (search) for planned moves. **Past handovers** (cancel a left-over draft).
- **Hand over**: pick the new person (managers / leads of that team, or others of the team who get the Manager / Creative Lead role first), reason, "remove the old person's access to this team" (on by default). The dialog shows exactly what moves, then one click moves it all (existing handover: status_history + ACCESS.HANDOVER_* logs).
- Mails: the new person gets one mail with the list; each PMT of a moved project is told who the manager is now (`WORK_REQUEST.MANAGER_CHANGED`, added to the PMT mail list).
- In a team handover, tasks and changes follow the task's team (a task given to another team stays with that team's manager).
- API: `GET /admin/handovers/overview`, `GET /admin/handovers/preview?fromUserId=&divisionId=`, `POST /admin/handovers/run` `{ fromUserId, toUserId, divisionId, reason, revokeSourceAccess?, grantRole? }`. No DB change, no patch.
- Fix: Dashboard > Holidays page lost its own layout (its <style> was inside <body>, which the Dashboard frame replaces); moved to <head>, same for Handover.
- API 1042/1042 (9 new). Chrome 1366 + 390: manager has no Handover page; admin hands over manager -> lead, and lead -> artist with "give the Manager role"; no errors, no overflow.

## 0.70.0 (2026-12-15): Task templates page + easier "From a template" (item 98)
- New page **Task templates** (side menu; phone: avatar menu) for managers / Creative Leads (who may add tasks). PMT and artists do not see it.
- Cards: name, team, tasks inside (type, complexity, qty, deadline in working days), used N times, made by, last change. Search by name or task title, filter by team (when more than one).
- **New template** without a project (team, name, description, tasks: add / remove / move up-down, max 30), **Edit** (team stays), **Delete** (confirm; tasks already made stay). Logged TASK_TEMPLATE.SAVED (with `updated`) / REMOVED.
- Project > Add task > **From a template**: step 1 = the team's templates as cards with a search box (+ "Manage templates" link, delete there too); step 2 = the tasks to change / untick + **Who will do it** per task and a "Give every task to" shortcut; "All templates" goes back. Only one template: opens step 2 straight away.
- API: `GET /task-templates?q=&divisionId=`, `GET /task-templates/:id`, `GET /task-templates/task-types?divisionId=`, `POST /task-templates`, `PUT /task-templates/:id`. No DB change, no patch.
- API 1033/1033 (12 new). Chrome 1366 + 390.

## 0.69.0 (2026-12-15): Manager / lead reopens a completed project, or adds a task to it (item 97)
- Completed project: the team's manager / Creative Lead gets **Reopen project** (reason required) and **Add task** (also From a template).
- Adding a task to a completed project reopens it first (In progress again); the dialog says so.
- The PMT gets a mail on every reopen (user decision); logged WORK_REQUEST.REOPENED with who + why (transition `manager_reopen`).
- When every task is approved again, the project completes again by itself.
- Client feedback is asked **once per project**: not again after a reopen (user decision; this also covers reopen by PMT changes).
- PMT keeps "Ask for changes (reopen)"; PMT / artist / another team cannot use the manager reopen.
- **Patch `2026-12-15_manager_reopen.sql`** (check: 1 row). API 1021/1021, DB 52/52; patch tested twice on MySQL 8.4; Chrome 1366 + 390.

## 0.68.0 (2026-12-15): Open / close sections, less scrolling (item 100)
- Project, task and change pages: every info card has an arrow on the right of its head (tap the head or the arrow). Closed = one thin line with a short hint: "Details · Design & Graphics · Brand", "Files · 4", "Comments · 3 · 1 new" (red dot when new), "Timeline · 15 Dec", "Dates · deadline 25 Dec" + On track / late.
- Closed by default. Always open: the action buttons, the project's Tasks / Changes / Output / Updates, and on task / change pages the Deliveries and the change list. The work area moved up, right under the action buttons.
- "Where is my project": open for the PMT, closed for the others (user decision).
- Each person's choice is kept per card in the browser; "Open all / Close all" at the top. A link to a comment (#comment-N) or #files opens that card.
- Comments: a closed box does not mark the thread as read (`GET .../comments?peek=1`); opening it does. The list answer has `unread` (new for me in this thread).
- No DB patch. API 1014/1014. Chrome 1366 + 390 for PMT, manager, artist: work area at the top, choice remembered, Open all / Close all, no overflow, no errors.

## 0.67.0 (2026-12-14): Creative Lead = manager rights; templates only from my team's tasks
- User: "creative lead ko option hi nai dikh raha ... jo rights manager ko hai same creative lead ko hai".
- Role CREATIVE_LEAD gets every right of MANAGER (D-041): reject / cancel / delete projects and tasks, cancel changes, give a project to another manager, moderate comments, export reports, weekly reports, logs. **Patch `2026-12-14_lead_same_as_manager.sql`** (check: missing_for_lead = 0).
- Templates: "Save as template" lists only the tasks of the user's own team, and the template is kept for that team. A manager of another team who got tasks of the project ("Others") can save their own team's tasks too. `GET /work-requests/:id` has `template_divisions`; `POST /work-requests/:id/task-templates` takes `divisionId` (403 if it is not the user's team).
- Leave cover (D-038): the lead no longer needs the managers to be on leave to reject; mails and "waiting for me" while they are away stay.
- API 1012/1012, DB 52/52; patch tested twice on MySQL 8.4.

## 0.66.1 (2026-12-14): fixes (user feedback)
- "Save as template" gave 403 `task.create`: the button showed to anyone with task.create anywhere (e.g. another team's manager). `GET /work-requests/:id` now has `can_add_task` (this user, this project's team; `rbac.allows`, no log row); "Add task" and "Save as template" show only when true.
- "Add task" no longer shows on a completed project (the server refuses it there); "Save as template" still does.
- Tracker on phones: one unbroken line from dot to dot.
- Side panel closed / tablet: section names hidden, icons in one even column (like the Dashboard).
- No DB patch. API 1010/1010.

## 0.66.0 (2026-12-14): "Where is my project" tracker (item 85)
- Project page, top of the left column: 5 steps Request -> Accepted -> In work -> Review -> Delivered.
- Done steps show the real date (from the logs); the step now is marked; Accepted and Delivered show the expected date when not done yet.
- Below: expected delivery (latest task deadline), needed-by date, "Delivered on", and a warning when it is past due or planned after the needed-by date. Sent back / on hold / cancelled are said plainly.
- PMT sees "N waiting for your review"; others see "N with the PMT".
- Wide screen = one row; phone = a list going down.
- API: `tracker` in `GET /work-requests/:id`. No DB patch. API 1009/1009.

## 0.65.1 (2026-12-14): Repeat in the projects list (item 86 follow-up)
- User: "repeat button table me bhi dedo pin ke baju me".
- Projects list and My work (projects): a Repeat icon next to the pin on every row (table and phone cards). It opens the new-request form filled from that project.
- Shown to whoever may raise requests (PMT). Managers do not raise requests, so they do not see it.
- Frontend only, no DB patch. Chrome 1366 + 390: PMT sees it and it opens "Repeat a project"; the manager does not see it; no errors.

## 0.65.0 (2026-12-14): Step SLA alerts (item 82)
- New job `sla_alerts`, Mon-Sat 11:00 IST. It looks for steps that wait longer than their limit. The limit comes from "How planned", counted in working days (Sat, Sun and holidays skipped): Delayed / Rushed 1 day, Well-timed 2, Visionary 3.
- Who is told (the next level):
  - new request not accepted by the manager, review not done by the manager, or PMT changes not taken by the manager: the team's Creative Leads;
  - artist has not accepted the task: the task's manager(s);
  - twice the limit: the Super Admin(s) too ("second alert").
- Bell + email "A step is late" with how long it waited, the limit and the How-planned label. One alert per step and level a day. The PMT never gets these.
- Settings: `sla.enabled`, `sla.limit_days` (JSON per priority), `sla.escalate_admin`.
- **DB patch:** `database/patches/2026-12-14_sla_alerts.sql` (event SLA.BREACHED + job sla_alerts; check: 2 rows). Tested twice on MySQL 8.4.
- Tests: API 1006/1006 (7 new), DB 52/52.

## 0.64.0 (2026-12-14): Task templates (item 78)
- A template = a ready set of tasks for one creative team (e.g. Visual Aid + Cover Page + LBL), each with task type, complexity, quantity, instructions and a default deadline in working days.
- Project page, Tasks tab:
  - **Save as template**: the project's own tasks become a template. The deadline is kept as working days after the task was made; artists and dates are not kept.
  - **Add task → From a template**: pick a template. Every task can be changed (title, type, complexity, quantity, deadline, artist) or unticked, then "Add the tasks" adds them all. Each one is a normal "Add task", with the same checks, logs and mails.
  - Deadlines are suggested in working days from today, with holidays skipped. Everything is checked first: if one task is wrong, nothing is made.
  - "Remove template" in the same dialog hides it; tasks already made from it stay.
- Who: whoever may add tasks to the project (managers / leads of the team, admin). Artists and PMT users cannot (403).
- Logs: TASK_TEMPLATE.SAVED / REMOVED / USED, plus each task's own events.
- API: `GET|POST /work-requests/:id/task-templates`, `POST /work-requests/:id/tasks/from-template`, `DELETE /task-templates/:id`.
- **DB patch:** `database/patches/2026-12-14_task_templates.sql` (2 new tables = migration 021, 3 event codes; check: 2, 1, 3). Tested twice on MySQL 8.4.
- Tests: API 999/999 (11 new), DB 52/52. Chrome 1366 + 390: save + use a template, no errors.

## 0.63.1 (2026-12-14): The chain on the task page too, long chains, phone layout (item 96 follow-up)
- User: "v20 ya 10 ho to sirf task v1 and change 1 hoga and last ke 2, bich me ...; kahi aur jana to task se ja sakta udhr list hai".
- The chain "Task v1 → Change 1 v2 → Change 2 v3 …" is now at the top of the task page too (the task marked), and on every change page (that change marked).
- Up to 5 changes: all shown. More: Task, Change 1, "…", the last two changes (and the open change if it is in the middle). "…" opens the task page's full list of changes.
- Task page: "Changes on this task" shows the newest 5, "Show all N changes" opens the rest (`/tasks/<uuid>#changes` opens it at once).
- Removed: the previous / next bar and the "round N" / "x of y" label in the orange box (it showed the total on every change).
- Clearer label for a change asked after the PMT had approved: "PMT reopened it after approving: new changes".
- Phone (390 px): smaller steps, no dashes at the start of wrapped lines, compact change rows, no sideways scrolling.
- Frontend only, no DB patch.

## 0.63.0 (2026-12-14): First time right report + Repeat a project (items 81, 86)
- **Item 81, First time right** (Dashboard > Work, Super Admin + managers / Creative Leads; a manager sees their team only):
  - one row per round of work (new task = V1, each change = V2, V3 …) that the manager approved;
  - columns: versions sent, manager rework (times sent back), PMT changes (asked at review), PMT result, first time right Yes / No, result;
  - first time right = no manager rework and no PMT changes at review. Changes asked after the PMT approved are new needs and are not counted;
  - cards: first time right %, rounds with manager rework, rounds with PMT changes, not first time;
  - below the table: "By artist" and "By team" with rounds, first time, %, rework, PMT changes, average versions. All filters, search and export work.
- **Item 86, Repeat:** a "Repeat" button on the project page (for PMT users). It opens the new-request form filled with the old project's name, description, brand, type of work, project type, team, where published and audience. The PMT picks how planned it is and the date and changes anything new. Files are not copied. The new request is logged with "repeat of WR-…".
- API: `GET /datatable/admin/first-time-right/data`; `POST /work-requests` takes `repeatOf` (the old project's id; it must be visible to the user, else 404).
- No DB patch. Tests: API 988/988 (7 new), DB 52/52.

## 0.62.0 (2026-12-14): Every change has its own page (item 96)
- User: "jo change par click kiya vo change open hona chahiye, uska details, uske aaghe kitne changes aaye ... kitna tree hai"; URL "task/uuid/{change ka version}/changes/uuid"; "comment me har ek ka individual rahega".
- New change page at `/tasks/<task uuid>/v<round>/changes/<change uuid>`:
  - what was asked (reason, change types, reference files, deadline), by whom and when;
  - the artist (PMT sees "Creative team"), start / end date, work pages, accepted / done / cancelled;
  - only this round's deliveries and review decisions, and its own steps;
  - the chain Task → Change 1 → Change 2 … with this change marked and "Now" on the latest; each step opens its page;
  - the action buttons on the latest change only; older changes are read-only with a link to the latest one.
- Comments: every change has its OWN thread (`/changes/<id>/comments`). The task page thread = the task itself (round 1). Old comments written during a change round show on that change.
- Task page: new card "Changes on this task (N)"; the orange box has "Open this change".
- Links to the change page from: the project page Changes tab, the Tasks / My work lists (Changes), the bell and emails (steps of a task in a change round, change comments). `/changes/<uuid>` or a number swaps the address bar to the full URL.
- API: `GET /changes/:id`, `GET|POST /changes/:id/comments`; the tasks list returns `change_public_id`.
- No DB patch (comments already have change_request_id). Tests: API 981/981 (10 new), DB 52/52.

## 0.61.2 (2026-12-14): The browser always shows the public id (UUID)
- User: "browser par ham jo ids dikhate hai usko as public_id rakho always".
- Every link in D-Map (lists, My work, pins, project tasks + changes, search, comments, team, reports, QC) now uses the project's / task's / person's public id (UUID).
- Links in the bell and in emails use the UUID too (notify.service rewrites /tasks/<n> and /work-requests/<n>).
- Safety net: a page opened with an old numeric link still opens and swaps the address bar to the UUID (no reload). /team/<uuid> works for people.
- No DB patch. Tests: API 971/971, DB 52/52. Chrome crawl (manager, PMT, artist): no numeric link left, address bar always a UUID, no errors.

## 0.61.1 (2026-12-14): The way between D-Map and the Dashboard is highlighted
- User: "dashboard and dmap highlighted chahiye taki user ko samje dashboard idhr se jana hai and dmap idhr se jana hai".
- D-Map: a white "Dashboard · Reports & admin" card at the top of the side menu (icon only when the menu is collapsed); on phones a purple "Dashboard" button in the top bar, and "Dashboard" is highlighted in the account menu.
- Dashboard: a white "Back to D-Map · Projects & tasks" card at the top of the side menu.
- No DB patch. Chrome 1366 + 390: both links visible, open the other side, no errors.

## 0.61.0 (2026-12-14): Project cost, morning digest, holiday calendar (items 79, 80, 88)
- **Item 79, Project cost** (Dashboard > Manage, Super Admin only): one row per project with tasks, work pages, new work cost, changes cost, concept / AI / resize charges and total, from the rate card (the same task costs as the Tasks grid). Cards: total, new work, changes, extras, "No rate found" (projects whose task type / division / year has no rate yet). Below the table: totals by division, by brand (top 20) and by month, following the filters.
- **Item 80, morning digest:** job `daily_digest` Mon-Sat 09:00 IST: ONE email per manager / Creative Lead with their team's day (new requests, to review, changes to accept / assign, tasks without an artist, due today, overdue). Nothing to show = no email. Not for artists (deadline alerts + weekly overdue list) or PMTs (approval reminder). Off: tenant_settings `notify.daily_digest_enabled` = false.
- **Item 88, Holidays** (Dashboard > Setup > Holidays, Super Admin): add / remove company holidays (logged HOLIDAY.ADDED / HOLIDAY.REMOVED). A holiday is not a working day: "How planned" lead times skip it, an artist cannot pick it as a start date, and the reminder / alert / digest jobs do not run on it. Everyone can read the list (GET /holidays).
- **DB patches:** `database/patches/2026-12-14_daily_digest.sql` (check: 2 rows) and `database/patches/2026-12-14_holidays.sql` (new table holidays = migration 020; check: 1, 1, 2). Both tested twice on MySQL 8.4.
- Tests: API 971/971, DB 52/52. Chrome 1366 + 390: Project cost + Holidays pages (add / remove), manager sent away, no errors.

## 0.60.1 (2026-12-14): My Team = workload board (item 77)
- My Team (managers / leads): each person also shows "due today" and "due this week"; the team header shows Due today, Due in 7 days, Overdue and On leave today next to Tasks / Changes running and Available / Balanced / Overloaded. Use it before assigning.
- No DB patch. Tests: API 963/963, DB 52/52. Chrome 1366 + 390: no errors.

## 0.60.0 (2026-12-14): Feedback shown + forced on completion, division CC mail, change picker, Updates scroll, linked work, weekly overdue mail, ticked boxes (items 90, 91, 92, 93, 73, 75, 76)
- **Feedback on completion (user 2026-12-14):** "pmt jaise hi project complete karega usko feedback aana chahiye direct prompt and vo karna hi padega". The locked feedback form now opens on ANY page right after the PMT's approval that completed the project (task page, Reviews, My work), not only on the project page. Several due = one after the other. It cannot be closed.
- **Item 90, feedback visible:** the project page shows "Client feedback" (stars, recommend 0-10, comment, who, when) to the PMT side and the managers (not to artists). New PMT page **My feedback** (side menu, badge = feedback due): averages + every feedback given + what is still due. Dashboard > Work > **Client feedback** (was admin-only under Manage): now also for managers / leads (their projects + team), with Project no., Project, Brand, Division, Month columns + filters. Feedback stays final once sent (one per completion).
- **Item 91, one mail with CC:** when work reaches a division (new request, transfer, reopen, task given to another team, PMT asks changes, change on a completed task) ONE email goes To the picked person, CC = every other active manager + Creative Lead of that division. Other managers who were recipients keep the bell but get no second email (skip reason `in_cc`).
- **Item 92:** "Assign change" preselects the person who did the last round (task or change), tagged "Last worked", listed first. The manager can still pick someone else.
- **Item 93:** project Updates and the Timelines scroll inside their box after 10 rows (newest on top, "N updates · scroll for more").
- **Item 73, linked work:** a task can WAIT FOR other tasks of the project (Add task > "Waits for", or the task page "Linked work" > Change). It can be assigned and accepted, but Start (and the daily auto start) is refused until every linked task is approved by its manager (a cancelled one never blocks). When the last one is approved, the waiting task's manager(s) + artist get bell + email "Linked work approved, you can start now". Loops are refused. Project list chip "Waiting for linked work (1/2 done)". Logged TASK.LINKED, TASK.UNBLOCKED.
- **Item 75, weekly overdue mail:** job `artist_overdue_weekly` (Monday 10:00 IST): ONE email per artist listing their overdue tasks + changes (a change uses its own deadline; only work the artist still has to do). The daily overdue alert now goes to the managers only (tenant_settings `notify.artist_overdue_daily` = true brings back the daily one for artists).
- **Item 76:** in Submit work, a ticked box with a number (concepts, resizes, AI tasks, responsive screens, products shot) needs that number, more than 0; the dialog marks the field, the server refuses it (400).
- **DB patch** `database/patches/2026-12-14_linked_work_weekly_overdue.sql` (3 event codes + 1 job; check: 4 rows). Tested twice on MySQL 8.4.
- Tests: API 962/962, DB 52/52.

## 0.59.0 (2026-12-14): Main report: tasks + changes, work pages, start + end dates (item 89)
- User: "mera main data ... task ka information and changes ka ... no of work pages, start date and end date".
- Dashboard > Work > **Main report**: one row per round of work: **New task** (new work, V1) or **Change** (modification, V2, V3 ...).
- Columns: Type, Task no., Task, Change no., Version, Project no., Project, Brand, Client, Client division, Task type, Division, Artist, **No. of work pages**, **Start date**, **End date**, Deadline, Status, Month, Financial year.
- Work pages = the count the artist types on submit for that round (3 HTML files = 3, 5 changes = 5); older / migrated rows use the legacy task count.
- Totals on top: work pages, new tasks (+ their pages), changes (+ their pages), projects, artists. Filters on every column; the cards filter New task / Change.
- Who sees it: Super Admin everything; a manager / lead their projects and their team's tasks; others 403.
- The special Excel layout is pending (the user asks the managers first); the grid export of the visible columns works.
- No DB patch. Tests: 4 new (API 944/944, DB 52/52). Chrome 1366 + 390: admin + manager see the page and totals, the artist is sent back to Overview, no errors.

## 0.58.0 (2026-12-14): Mails at every step (item 94)
- User: "mujhe mail important hai ... pmt ko, manager ko and artist ko sab ko samjna padega".
- Checked on live (2026-12-11 query): the steps already make the mails; most were SKIPPED because mail was OFF at that time (MAIL_DELIVERY_ENABLED), and some PMT mails by the item 62 rule.
- **Who gets an email now:**
  - Manager: new request, task submitted (also change submitted), PMT asked changes, change asked on a completed task.
  - Artist: task assigned (also change assigned), rework asked by the manager.
  - PMT: request accepted / returned for details / rejected / moved, work ready for review (task or change), change not taken, files shared, project cancelled, files expiring. (Project completed: the PMT does the last approval, so the mail goes to the managers; nobody is mailed about their own step.) Other PMT steps stay in the bell (as decided on 2026-12-14: only the important ones).
  - Small step "artist accepted the task": bell only, no email (new skip reason `bell_only`).
- Both lists can be changed without code: `tenant_settings` keys `mail.pmt_email_events` and `mail.bell_only_events` (JSON arrays of event codes). Without these rows the defaults above apply. **No DB patch.**
- Clear email headings for "Changes asked", "Change not taken", "Files shared with you".
- Tests: 4 new (API 940/940, DB 52/52).

## 0.57.1 (2026-12-11): The terminal says when mail or the worker is off (item 95)
- User: "if mail service worker service on nai to cmd par aana chahiye".
- On start, the API and `npm run worker` print `Mail: ON`, or a WARNING: "MAIL IS OFF" (MAIL_DELIVERY_ENABLED not true), "SMTP_HOST is empty", "MAIL_ALLOWED_RECIPIENTS is set (only N addresses get mail)".
- The API prints "Worker: running inside the API", or a WARNING "WORKER IS NOT RUNNING" (WORKERS_IN_API=false: start `npm run worker`).
- SMTP login is checked in the background at start: "Mail: SMTP login OK" or "SMTP check FAILED (<error code>)".
- While running: the API warns (at most every 30 min) when emails wait in the outbox for more than 10 min (no worker running); the worker warns (at most every 10 min) with the count of emails skipped because mail is OFF.
- Only ON/OFF, counts and error codes are printed, never a value from .env (no host, user, password or address).
- New `backend/src/utils/startupStatus.js`; `mail.service.verify()`. No DB patch. 1 new test (API 936/936, DB 52/52).

## 0.57.0 (2026-12-11): A manager gives a task to anyone of the team, or to themself
- User: "manager task self assign bhi kar sakte hai and apni team ko sab ko de sakte hai, chahe vo manager ho ya lead ho".
- Add task and Assign / Change person now list the whole team of the division: artists, Creative Leads, managers, and the manager themself ("You"); leads and managers are marked.
- Roles MANAGER and CREATIVE_LEAD got the 4 "do the work" rights (accept, decline, start, submit). Only the person a task is assigned to can do those steps on it, so nobody gets access to other people's tasks. A manager who did the work submits it; a manager (the same or another) reviews it as usual.
- Someone outside the team (e.g. a PMT) still cannot be picked (400).
- Buttons: "Assign artist" -> "Assign", "Change artist" -> "Change person"; the field is "Who will do it".
- **DB patch** `database/patches/2026-12-11_assign_to_team.sql` (check: ARTIST 4, CREATIVE_LEAD 4, MANAGER 4). Seeder 002 updated for new builds.
- Tests: 4 new (API 935/935, DB 52/52). Chrome 1366 + 390: Add task list, self-assigned task accept -> start -> submit, picker tags; no errors.

## 0.56.1 (2026-12-11): Manager sees only the own team's task types
- User: "apni team ke related task type chahiye, sare nai". Add task (Self) and Assign (a task given to another team) now list only the task types of that division.
- Source = the division's rate card (legacy `master_card`): Graphic 44, Video 14, Shoot 12, Content 15, Web Application 16. Before, every division got all 101 types (the request type -> project type chain links everything).
- The server also refuses a type of another division (400 "not a task type of this team").
- A division with no rate card yet still gets every active type (so work never stops). New FY cards uploaded in Dashboard > Master card count too.
- New seeder `007_rate_cards_legacy.sql`; **DB patch** `database/patches/2026-12-11_division_task_types.sql` (check: one row per division with the counts above). Tests: API 931/931, DB 52/52.

## 0.56.0 (2026-12-11): Legacy data in one command (item 59)
- `npm run migrate:legacy` = **dry run**: checks the new DB is up to date, the legacy DB can be read, counts what will be loaded and what will be cleared, counts the legacy files. Changes nothing.
- `npm run migrate:legacy -- --apply` = **full fresh load**: clears the work data (same list as the reset patch; users, roles, master data, settings kept), runs parts 01-08, copies the legacy files (`--files <old uploads folder>` or `LEGACY_UPLOAD_DIR`; copy, never move) and checks every file record, then runs 99 validate.
- Asks "type YES" (or `--yes`), one run at a time (DB lock), each step timed and logged (`MIGRATION.RUN_STARTED / STEP_FINISHED / RUN_FINISHED / RUN_FAILED`), report in `storage/migration-reports/` (.md + .json). The legacy DB is only read.
- Connects as `DB_USER`: that user needs SELECT on the legacy DB. New `.env` key `LEGACY_UPLOAD_DIR` (optional).
- Tested on the 2 Dec dump (throwaway MySQL 8.4): every count matches (sales 1 = the known duplicate, reported), all 7 checks OK, about 22 s per run; run twice = same result.
- No DB change, no patch.

## 0.55.0 (2026-12-11): Project files expire 60 days after the project ends (item 60)
- A project that is COMPLETED, CANCELLED or REJECTED: its files (briefs, deliveries, comment files, raw files) are deleted from storage **60 days** after it ended. A file uploaded again later gets its own 60 days. A reopened project has no expiry until it ends again.
- The file stays in the list (name, size, uploader) with **"File expired"**, the download button is disabled; download / preview answer `410 FILE_EXPIRED`.
- **"Request file"** next to an expired file: the managers of the project / task get a notification + email; logged (`ATTACHMENT.FILE_REQUESTED`). The manager restores it by uploading it again.
- **7 days before:** banner on the project page and one in-app + email warning to the PMT and the managers (`WORK_REQUEST.FILES_EXPIRING`, once per end).
- Each file shows "expires <date>" once the project has ended.
- Daily job `file_expiry` (02:20 IST), one `ATTACHMENT.EXPIRED` log row per file.
- **Starts in dry run** (`files.expire_mode = dry_run`): the job only lists what it would delete. Check it with `npm run files:expiry` (add `-- --project <id>` for one project), then switch it on (query at the end of the patch).
- Settings: `files.expire_days` (60), `files.expire_warn_days` (7), `files.expire_mode`.
- **DB patch (run in phpMyAdmin):** `database/patches/2026-12-11_file_expiry.sql` (check: 1, 1, 1, 1, 3, 1, 3). Migration 019 (19 migrations).
- Tests: API 929/929, DB 52/52. Chrome 1366 + 390: warning banner, expired rows, disabled download, Request file, manager view; full app regression no errors.

## 0.54.0 (2026-12-11): Feedback round, items 61-67, 70-72
- **70 (bug)** "Task not found" after sign-in: if the page you had open is gone, you land on My work with a short note. Any missing task / project shows a friendly "This item is no longer here" card (never raw JSON).
- **64 + 71 (bug)** The PMT sees **"Ask for changes (reopen)"** on a COMPLETED project page again. The PMT ticks which tasks get changes.
- **66** Ask for changes: required reason, change type, **deadline pre-filled with the project due date** (editable), **reference files** (saved as `change_reference` on the change).
- **67 (bug)** Dashboard projects: end date = the last round's end; if none, the day the project was completed.
- **62** Emails: PMT gets only "accepted", "manager approved" and "moved to another team" emails; every other PMT update is in-app only. Manager gets "new request" + "artist submitted"; artist gets "task assigned". Locally no mail is sent because `MAIL_DELIVERY_ENABLED` is not `true` in `.env`.
- **72** Project Changes list shows who accepted each change and when, the manager approval date and the PMT approval date.
- **65** "Send back for details" -> "Wrong kind of work selected": pick a manager of another division of the same department; the request moves to that team (`POST /work-requests/:id/transfer`, event `WORK_REQUEST.TRANSFERRED`, PMT + new manager are told). The old manager goes back to the list.
- **61** Add task asks **Self** or **Others**. Self: own team, only your division's task types (`GET /work-requests/:id/task-types`). Others: only a manager of another division is picked; that manager later picks the task type (and complexity) when assigning the artist. `tasks.task_type_id` can now be empty until then (migration 018).
- **63** Client feedback is compulsory: when a project is completed the PMT gets a locked form (quality, on time, communication 1-5, recommend 0-10, comments). Banner on the project + "Client feedback needed" card on My work until given. One feedback per completion. `POST /work-requests/:id/feedback`, `GET /me/feedback-due`, event `FEEDBACK.SUBMITTED`. Other work is not blocked.
- **DB patch (run in phpMyAdmin):** `database/patches/2026-12-11_task_others_transfer.sql` (check row: `task_type_nullable = YES`, `transfer_event = 1`).
- Tests: API 920/920, DB 52/52. Chrome checks at 1366 + 390 for 70, 71, 61, 63, 65 and the full app regression: no errors.

## 0.53.1 (2026-12-10): Every manager approval date on the task
- Rule check (user update 2026-12-10): **end date = the day the artist submits or re-submits** (already so in 0.53.0: every submit, including a re-submit after rework, sets the end date of that round).
- **Every manager approval is kept** (one `review_decisions` row per approved version, with `decided_at`; rows can never be deleted).
- Now readable in one place: `GET /tasks/:id` -> `dates.actual.manager_approvals` = list of { version, submitted_at, approved_at }.
- Task page Dates box: "Manager approvals (n)" with each version, when it was submitted and when it was approved.
- No DB change. Tests: API 896/896.

## 0.53.0 (2026-12-10): Real start and end dates for tasks and changes (items 68 + 69)
- **Start date** = the day the artist pressed **Start** (or the 00:01 auto start), even if the planned start was later.
- **End date** = the day the work was **submitted**, approved or not. A re-submit after "rework" moves it to that day.
- **Task = round 1; every change = its own round** with its own start and end. A new change never moves the task dates or older change dates.
- The end is **never before** the start.
- The planned start the artist picked when accepting a change now goes on that change, not on the task.
- Task page: the Dates box shows "Start date" and "End date (submitted)" (planned start still shown); each change box shows "started" and "submitted".
- Admin panel Tasks / Changes grids, TAT and weekly report read these dates, so they are filled now.
- Old rows: optional patch `database/patches/2026-12-10_fill_task_dates.sql` fills them from the log (skip it if the DB was reset).
- No new table or column. Tests: API 894/894, DB 52/52.

## 0.52.2 (2026-12-10): Empty the DB for testing
- New patch `database/patches/2026-12-10_reset_test_data.sql`: clears projects, tasks, changes, files (DB rows), comments, pins, leaves, work and weekly reports, field activities, doctors, imports, notifications, all logs, sessions and the number sequences.
- Keeps all users, roles/grants, division members, field profiles, passwords and all master data.
- Writes one log row `SYSTEM.DATA_RESET` (new event code). Everyone signs in again afterwards. Files on disk are not deleted.
- Tried twice on a throwaway MySQL 8.4 copy: same result both times, FK checks back on.

## 0.52.1 (2026-12-10): Pin icon instead of the star
- The pin button is now a **pin**, not a star (lists, project page, task page, My work "Pinned", sign-in page).
- **Pinned = blue:** the pin turns blue, and the pinned row (PC) or card (phone) gets a light blue background, straight away when you tap it.
- Texts say "Tap the pin". Only the look changed: no API or DB change.

## 0.52.0 (2026-12-10): Dashboard look, last polish (item 53 done)
- **TAT report:** the stray word "null" under the complexity line is gone; the table now sits in a white card like the other pages.
- **Project and task pages:** no empty space above the details.
- **Sign-in page:** the "D-Map" name next to the logo is visible (it was white on white).
- **Team and profile number boxes:** clean white boxes; the number carries the colour.
- Checked every page as admin, manager, PMT and artist on PC and phone: no errors, no sideways scroll, no stray "null" / "undefined" text.
- Only the look changed: no API or DB change.

## 0.51.0 (2026-12-10): Unread count for comments (item 58)
- New comments by others on your work (projects you raised, tasks given to you, threads you wrote in) are counted:
  - a red number on **Profile** in the menu (phone: bottom menu);
  - next to **Comments** in the account menu;
  - on the **Comments** tab.
- In the Comments tab, new comments have a **New** tag and a light background. Opening the tab marks everything as read.
- Reading a project's or task's comments on its page clears those comments from the count.
- Old comments (before today) never count: each person's counter starts at their first visit.
- Internal comments still count only for the creative team.
- API: `/me/summary` has `unreadComments`; `/me/comments` items have `unread`, plus the total `unread`; `POST /me/comments/read` = mark all as read. Log: `COMMENT.READ`.
- DB: new table `comment_reads`. **Patch: `database/patches/2026-12-10_comment_reads.sql`** (check = 1 and 1).
- Fix: an empty white strip showed under the top-bar search box before typing.

## 0.50.1 (2026-12-10): Fix: an assigned task would not open for some artists (item 57)
- Some artists saw a task in **My work**, but opening it said "You do not have permission: task.view". The cause: tasks from the old system were given to artists of another division (allowed in legacy), or the artist moved division later.
- Now an artist can always open and work on a task that is or was given to them, in any division. Only that task: other tasks and projects of that division stay closed.
- Assigning is unchanged: a manager can still only pick artists of the task's division.
- Read-only check (changes nothing): `database/patches/2026-12-10_check_cross_division_assignments.sql` lists such assignments. No patch to run.

## 0.50.0 (2026-12-10): Comments list + comments in search (item 56)
- **Profile > Comments** (also in the account menu): every comment on the projects and tasks you can see, newest first. Filters:
  - **On my work**: others' comments on your projects, your tasks, or threads you wrote in;
  - **All**;
  - **Written by me**.
- Each row shows who, when, the project or task, and an Internal tag. A click opens that project or task, scrolled to the comment and highlighted.
- **Search** also finds comments by their text.
- Same rules as the comment thread: internal comments only for the creative team, and a PMT sees artists as "Creative team".
- API: `GET /me/comments?view=to_me|all|mine`; `/search` returns `comments`. No DB change, no patch.

## 0.49.0 (2026-12-10): Universal search + profile in tabs (item 55)
- **Search everything** from the top bar: projects (number, title, brand, type, division, who raised it), tasks (number, title), uploaded files (by file name) and people (name, email, phone, designation), in one box.
  - PC: press `Ctrl K` (Mac `⌘K`) or `/`. Phone: the search icon.
  - Arrow keys + Enter open a result, Esc closes, "Show more" per group, download button on files.
  - Everyone finds only what they can already open: same rules as the lists. Managers find PMTs too, PMTs find the managers handling their projects; a PMT never sees artist names; files not shared with PMT stay hidden from PMT.
  - Every search is logged (`DATA.SEARCH_PERFORMED`, without the search text).
- **Profile** is now in tabs: **My details** (details, my work and team), **Leave backup / hand over** (when it applies), **My devices**, **Change password**. The account-menu links open the right tab.
- API: `GET /search?q=&type=&limit=`. No DB change, no patch.

## 0.48.0 (2026-12-10): Field force login by SAP / employee code + upload (item 54)
- Field (sales) users sign in with **SAP code, employee code or email** + password: `POST /salesusers/sales_login` (same request as legacy, so the field app only changes its address). Real session token, hashed password, lockout, logs. `GET /salesusers/sales_activities` gives their activities.
- New page **Field force** (menu, for HO staff with `field_activity.manage`): pick a division, then tabs **Field users**, **Doctors**, **Activities** (add / edit / remove) and **Upload**.
- **Upload** of field users and doctors (CSV or Excel): download the template, **Preview** first, then **Import now**. Existing rows are updated, new ones added, missing ones set inactive (nothing deleted). Skipped rows show the reason. The last uploads are listed.
- New field users get a **set-password link by email** (no default password). "Send links" re-sends to users who have not set one.
- Every row change and every upload is logged.
- Fix: the account menu (top right) threw "items is not defined". It now opens, and has a Field force link on phones.
- DB: no new table. Patch `database/patches/2026-12-10_field_import_events.sql` adds 2 log event codes (FIELD.USERS_IMPORTED, FIELD.USER_CHANGED).

## 0.47.0 (2026-12-10): The app in the Dashboard look (item 53, part 1)
- The glass look is gone: no see-through cards, no moving background, no blur. Every page now uses solid white cards on a light grey page, the same as the Dashboard, so text is easy to read.
- Same colours, font (Inter), buttons, inputs, status pills, tables and dialogs as the Dashboard.
- Side menu like the Dashboard: dark panel, sections **Workspace / Insights / Account**, "Live updates on" at the bottom, collapse button.
- Top bar: menu button, path "D-Map > page", bell, and your name + role (opens the account menu). On phones: bottom menu as before, solid.
- Sign-in pages: the form sits in a clean white card.
- Only the look changed: same pages, buttons, rules and logs. No API or DB change.

## 0.46.0 (2026-12-10): Dashboard: all admin pages work (item 36, phases C-H)
- Every page of the Dashboard (the copy of the legacy admin panel) now shows live D-Map data, same look and same buttons as legacy:
  - **Clients, Projects, Tasks, Changes, Raw data**: grids with filters, search, sort, Excel, the linked drawer, edit / cancel / delete. Cost columns only for the Super Admin.
  - **Leaves**: list, KPIs, add / edit / delete (Super Admin: everyone, manager: team, others: own). Bulk upload says "not available".
  - **Daily report**: own / team entries, add / edit / delete, Excel, and the pivot workbook (Super Admin).
  - **Master data**: the Super Admin edits departments, divisions, designations, job roles, request / project / task / change types and their links. Rows are never deleted, only set inactive. Managers see them and send a **change request** to the Super Admin (emailed, with status and comments).
  - **Weekly report**: per division, edit remarks, initiatives, highlight slide and notes, then **Generate** the PowerPoint (same template as legacy). Earlier decks stay in the history.
  - **Feedback** (client ratings, NPS) and **Rate card** (edit, delete, import from Excel / CSV): Super Admin only.
  - The grid **Excel** button works again (the page may load exactly one SheetJS file).
- Every view, export, edit and delete is logged. Writes go through the normal D-Map rules.
- Not copied: the token pages (empty in legacy too) and leaves bulk upload.
- API: `/datatable/admin/...` data routes (see docs/API.md, "Dashboard (legacy admin panel)").
- DB: no new table (uses `master_data_requests` and `weekly_reports`). Patch `database/patches/2026-12-10_dashboard_events.sql` adds 2 log event codes (MASTER_REQUEST.CREATED / UPDATED).
- Server: run `npm install` (new packages exceljs, jszip, @xmldom/xmldom, image-size).

## 0.45.0 (2026-12-09): Dashboard link (item 36, phases A + B)
- Side menu and avatar menu: **Dashboard** for admin, manager and creative team (renamed from "Admin dashboard", user 2026-12-09). Inside it, **D-Map** (first sidebar item, the logo and the top "D-Map" crumb) goes back to the D-Map app. It opens the admin panel, an exact copy of the legacy one (D-033), with the same sign-in.
- PMT: the same item with a "Soon" tag opens a "Coming soon" page.
- Done so far: pages, sign-in / sign-out, menus per role, filter options, What's new list and the **Overview** with live data. The other admin pages show their layout; their data comes in the next phases (see docs/progress/PLAN-36-ADMIN-PANEL.md).
- API: `GET /datatable/admin/overview/data`, `/datatable/admin/filter-options`, `/datatable/admin/whats-new/data` (PMT 403). `/auth/me` adds `department`.
- No DB change.

## 0.44.0 (2026-12-09): Timeline table + TAT report
- **Timeline table**: the Timeline card on the task and project pages has a **Time taken** button. It opens a table: step, by, when, time taken since the step before, total.
- **TAT report** (`/reports`, side menu "Reports" + avatar menu; managers / leads / admins, not PMT):
  - Filters: from / to (task created, max 366 days), complexity, division (API).
  - Tiles: average time Request -> accepted, Assigned -> artist accepts, Accepted -> first delivery, manager review, PMT review, rework rounds.
  - Tabs: **Artists**, **Managers**, **Requesters** (PMT), **Tasks** (one row per task, with QC answers).
  - Time on hold is left out (item 45).
  - **Excel** button: CSV download (needs report.export, logged DATA.REPORT_EXPORTED). Viewing is logged DATA.REPORT_VIEWED.
- API: `GET /reports/tat?from&to&divisionId&complexity[&format=csv]`. JSON lists at most 500 tasks (`totalTasks` = full count).
- No DB change.

## 0.43.0 (2026-12-09): QC questions about the client (item 47)
- When the client (PMT) approves a task (first approval), D-Map asks two people a short form about the client:
  - **CM** (the task's manager): Was the date they asked for genuine? (4 choices) · One clear decision-maker? (Yes / No, several people) · How easy were they to work with? (1-5 stars) · Comment (optional).
  - **CU** (the artist who did the work): brief complete first time? · copy / files / references on time? · feedback clear and in one go? · reviewed and replied on time? (each 1-5 stars) · Anything else? (optional).
- Shown on **My work** ("QC questions waiting for you") until answered, plus an email "D-Map QC Questions". The form is on the task page (card "QC questions · Internal"), answered once.
- **Internal**: the PMT never sees the questions or answers (API 404). A manager sees both answers; an artist sees only their own.
- Logged: QC.ASKED (notification) and QC.ANSWERED (answers in the log).
- API: `GET /qc/pending`, `GET /tasks/:id/qc`, `POST /tasks/:id/qc {answers, comment}`.
- DB: migration `016_qc_feedback.sql` (table `qc_feedback`). **Live: run `database/patches/2026-12-09_qc_feedback.sql`.**
- Also: a completed task now shows the artist who did it ("Name (done)") instead of "Not assigned".
- Tests: API 767/767, DB 52/52. Chrome 1366 + 390 (`scratchpad/demo/qc47.js`).

## 0.42.0 (2026-12-09): asset complexity (item 46)
- **Add task** asks for **Complexity: Low / Medium / High / Ultra** (required, 4 buttons with a short hint). The API refuses a new task without it.
- Shown as a coloured pill on the task page header, the project's task rows and the Tasks list (table column + card). Older tasks show "Complexity: not set" to the creative team.
- A manager can **Change** it on the task page (optional reason). Logged as TASK.COMPLEXITY_CHANGED with before / after / reason. Artists and PMTs cannot change it.
- API: `POST /work-requests/:id/tasks` needs `complexity`; `PUT /tasks/:id/complexity {complexity, reason?}`; task list / detail / project tasks return `complexity`.
- DB: `tasks.complexity` ENUM (NULL for older tasks). **Live: run `database/patches/2026-12-09_task_complexity.sql`.**
- Reports: complexity will be a column / filter in the TAT report (proposed, waiting for the user's yes).
- Tests: API 753/753, DB 52/52.

## 0.41.0 (2026-12-09): raw file on request (item 49)
- **Approve window** (single and "Approve & send"): new tick **Raw file available**. When ticked, the requester (PMT) is asked "Do you want the raw file?" (task page card + email "D-Map Raw File").
- **PMT**: Yes / No on the task page. A "No" can become a "Yes" later, even after the task is completed. Colleague PMTs (not handed over) and the creative team cannot answer.
- **Yes** -> the artist who did the work and the managers are told. They upload raw files on the task (new file type `raw_file`, allowed only once asked) and / or give a link + note, then **Send raw file**. Another artist cannot send. Raw files stay hidden from the PMT until sent.
- User's choices: a **side request** (task status, dates and TAT never change) and **artist + manager** may send.
- Every step logged (RAW_FILE.OFFERED / REQUESTED / DECLINED / SHARED) and notified; the PMT never sees artist names ("Creative team").
- API: `POST /tasks/:id/raw-file/answer {want}`, `POST /tasks/:id/raw-file/share {fileIds, link, note}`, `manager_approve` / `forward` items take `rawAvailable: true`, `GET /tasks/:id` has `raw_file`.
- DB: migration `015_raw_files.sql` (table `raw_file_requests`), attachments.purpose + `raw_file`. **Live: run `database/patches/2026-12-09_raw_files.sql`.**
- Tests: API 745/745, DB 52/52. Chrome: manager tick -> PMT Yes -> artist upload + send -> PMT download, no errors.

## 0.40.0 (2026-12-09): email templates (item 50), links follow the app URL (item 51), division dropdown (item 52)
- **Email templates** in `backend/src/email-templates/` (legacy look): Alembic logo + topic chip, purple header, coloured notice, project card (project, brand, task, priority, deadline; never artist names), "Next step" box, button, help box, D-Map banner, footer. Logo and banner go inside the email (inline images), mobile friendly. Used by every email: notifications, alerts / reminders, leave, sign-up, invite, forgot / admin password reset. Plain-text part kept.
- **Links follow the URL the app is opened on** (`utils/appUrl.js`): sign-up / invite / password links use the request's host + `APP_BASE_PATH` when that host is trusted (localhost / 127.x, the `FRONTEND_URL` host, or `APP_HOSTS`), else `FRONTEND_URL`. A forged Host header never moves a link to another domain. `FRONTEND_URL` without `/digilabs/dmap` now gets it added (this was why the verify link opened a blank page on localhost). Worker emails (no request) use `FRONTEND_URL`.
- New optional `.env`: `APP_HOSTS` (comma list of extra host names, e.g. a second domain).
- **Sign-up: division is a dropdown** with search (shows when 7+), tick many, chips to remove (`frontend/components/multiPick.js`, reusable).
- Fix (user test 2026-12-09): sign-up designation dropdown was empty. Cause: the page passed an array to `replaceChildren` (options became text); the DB links were fine (71 designations, API checked). Extra safety: a department with no designation links shows every active designation. Refresh on the sign-up form no longer sends the user back to step 1 (token kept in this tab's sessionStorage, cleared when the account is made or the link is invalid).
- Tests: API 722/722, DB 52/52.

## 0.39.0 (2026-12-09): mail queue (BullMQ), sender name per email, links 30 minutes
- Sign-up, forgot password and invite emails no longer make the button wait: they go to a **BullMQ queue on Redis** (`REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD`), 5 tries (30 s, 1, 2, 4 min), job removed when done (it holds a one-time link). No Redis or Redis down -> sent in the background with the same tries; the app never stops. Every result logged (NOTIFICATION.SENT / FAILED / DEAD). Notification emails keep the DB outbox (already queued + retried, D-026).
- Sender name says what the email is about: "D-Map Sign Up", "D-Map Forgot Password", "D-Map Account Invite", "D-Map Project Request", "D-Map Task Update", "D-Map Approval Reminder", "D-Map Deadline Alert", "D-Map Leave" ... (address = MAIL_FROM).
- Every emailed link expires in **30 minutes** (setting `auth.link_expiry_minutes`). **Live: run `database/patches/2026-12-09_link_expiry.sql`.**
- New packages: bullmq, ioredis (run `npm install` on the server).
- Tests: API 718/718, DB 52/52.

## 0.38.0 (2026-12-09): self sign-up + forgot password (item 37)
- Login page: "Forgot password?" and "Create your account" links (the old "ask your admin" line is gone).
- Sign-up like the legacy 4 steps: 1 work email (allowed domain only) -> verification link by email (24 h, once); 2 first / last name, mobile; 3 department, division(s), designation, office location; 4 password (normal policy). User's choice: the account is **active at once** (like legacy) and gets its role from the designation (designation -> job role -> default role) on each chosen division. Admin roles (Super Admin) are never given by sign-up: the account is made and an admin gives that access.
- Forgot password: work email -> set-password link (24 h, once); the answer is the same for any email (no account leak).
- Every step logged: AUTH.EMAIL_VERIFICATION_SENT, AUTH.EMAIL_VERIFIED, USER.REGISTERED, ACCESS.GRANTED, AUTH.PASSWORD_RESET_REQUESTED, AUTH.TOKEN_INVALID.
- API: `/auth/signup/options|start|check|complete`, `/auth/forgot-password`. New `services/signup.service.js`, pages `signup.js`, `forgotPassword.js`. No DB change (tables and event codes were there).
- Tests: API 715/715, DB 52/52. Chrome 1366 + 390 (login links, email step, wrong domain, bad link, forgot password). Steps 2-4 checked by API tests (they need the emailed link).

## 0.37.0 (2026-12-09): hold with limits (item 45)
- A **project** can go on hold (manager, reason required): every open task of it goes on hold too (also ones in review). "Resume project" brings back exactly the tasks the hold stopped; a task held on its own stays held. While the project is on hold no task can be resumed alone and no new task added.
- "Keep on hold" (reason required) for tasks and projects, at most 3 times per item; then only Resume or Cancel. A held project can be cancelled (cancels its tasks).
- Job `hold_check` 09:15 IST Mon-Sat: anything on hold 30+ days -> managers alerted daily ("resume it, cancel it or keep it on hold (2 of 3 left)").
- TAT: days on hold are not counted as late / overdue; task Dates card shows "On hold N days: not counted as late". API task `dates.held_days`.
- Every hold / keep / resume logged with reason, time and count (`TASK.HOLD_EXTENDED`, `WORK_REQUEST.HELD` / `RESUMED` / `HOLD_EXTENDED`).
- Settings `workflow.hold_max_days` (30), `workflow.hold_max_extensions` (3).
- **Live: run `database/patches/2026-12-09_hold_limits.sql` (work_requests: ON_HOLD status + status_before_hold column).**
- Tests: API 698/698, DB 52/52.

## 0.36.0 (2026-12-09): next step on items waiting for me (item 48)
- My work (and the Requests / Tasks lists): every item waiting for me shows one line on how to go on, e.g. "Accept the task and choose your start date", "Review the work: approve and send to the PMT, or send it back", "Check the work: approve it or ask for changes", "Read the request: accept it or ask for more details". Frontend only (`components/nextStep.js`), no API / DB change.
- Chrome 1366 + 390 (manager, artist, PMT): no errors.

## 0.35.0 (2026-12-09): alerts and reminders (items 33-35)
- Item 33: PMT reminder is ON, at 09:00 and 17:00 IST (Mon-Sat): "You have not approved N items: ..." with the list (task, round, project) and a link. Also goes to the PMT's leave backup. Stops by itself when nothing waits.
- Item 34: deadline alerts 09:30 IST: task due today / tomorrow -> artist (while they hold it) + managers; overdue -> every day until done; project due / overdue -> PMT + managers. Saturday also warns about Monday.
- Item 35: reminders 10:00 IST when something waits over 24 h: artist has not accepted (artist + managers), manager has not reviewed a submission / accepted the PMT's changes, manager has not accepted a new request. After 3 days the team's Creative Lead is reminded too.
- In-app + email; one alert per item per person per day (PMT: per half day); every run logged with counts. 6 tenant settings to switch off / change limits; times = job cron.
- Code: `worker/jobs/alerts.js`, `worker/jobs/common.js`. See docs/WORKERS.md.
- **Live: run `database/patches/2026-12-09_alerts.sql` (no table change).**
- Tests: API 684/684, DB 52/52.

## 0.34.0 (2026-12-09): every update of a project in one place (item 32)
- Project page has a 4th tab "Updates": every step of the project and of all its tasks, newest first (who, what, when, task number tag, reason / note). Tabs are 2 x 2 on phones.
- PMT sees the same list with the flow rule: no artist submit / manager send-back rows (work not forwarded yet), artist names shown as "Creative team".
- Task page Dates card (item 30) follows the same rule: the PMT sees "first delivered" only after the manager forwarded a version.
- API `GET /work-requests/:id/activity` (anyone who can open the project; a task manager of another division too). No DB change.
- Tests: API 671/671, DB 52/52. Chrome 1366 + 390.

## 0.33.0 (2026-12-09): legacy step fields, planned vs actual dates, date rules (items 29-31)
- Item 29 (legacy parity, see docs/progress/FLOW-FIELDS.md): "Accept task" asks the artist when they start (today .. deadline, Monday-Friday). "Submit work" shows the team's numbers like the legacy form: Graphic (pages, options, concept / resize / AI work + counts), Web Application (pages, options, responsive screens), Video (pages, duration, concept / resize / AI), Shoot (collaterals, shoot duration, concept, product shoot, shoot setup), Content (pages, options, word count, AI). The quantity label comes from the task type. Saved in `submission_metrics` (+ `tasks.quantity`); the manager sees them as chips on the version; the PMT never gets them. API `GET /tasks/:id/submit-form`. No DB change (tables were there).
- Item 30: task page "Dates" card: Planned (start, deadline) vs Actual (accepted, started, first delivered, approved: system times from the log), with "On time" / "N days late" / "Overdue N days" / "On track". API task `dates`.
- Item 31: a task deadline cannot be in the past, an end date cannot be before the start date, a start date cannot be after the deadline; a change's new deadline cannot be in the past (API 400 with a clear message; date pickers start at today). Leave / backup / work report already had the rule (DB checks).
- Tests no longer use fixed December dates (would fail later).
- Tests: API 666/666, DB 52/52. Chrome 1366 + 390.

## 0.32.0 (2026-12-09): task to another division's manager, many managers, logs (items 26-28, 18)
- Project manager: "Give to another team" on a task (not started yet, or a change accepted): picks a manager of another division of the same department (grouped by division, open work, on leave). That manager becomes the task manager: the task is in their Tasks list as their turn, they open the project, assign one of THEIR artists (only those are offered), and can "Give back to project team".
- After giving it, the project manager can still see it, approve the work, cancel it or take it back, but not assign the artist (403).
- Item 18 checked: ONE manager approval is enough (whoever approves first; the other cannot approve again).
- Item 27: project page shows every manager with division and "Project manager" / "Task manager"; task rows show "Shoot · Neha Kapoor" tag; task page has a teal box "With the Shoot team · task manager ...".
- Item 28: every hand-over logged (status_history + audit `TASK.DELEGATED` / `TASK.GIVEN_BACK`) with who, to whom, from which team to which; timeline line "To Neha Kapoor · Shoot team · from Graphic". The task manager is notified; on give back the project manager too.
- Fixed: timeline lost plain text values read from the log (from division).
- See docs/DELEGATION.md. **Live: run `database/patches/2026-12-09_task_delegation.sql` (no table change).**
- Tests: API 652/652, DB 52/52. Chrome 1366 + 390.

## 0.31.0 (2026-12-09): approve & send many at once (item 25b)
- Project page (manager): "Approve & send (N)" on the Tasks / Changes tabs when tasks wait for review. One window lists each waiting task / change (blue / orange) with its own output ticks; untick a task to leave it for later. "2 of 3 will be approved and sent".
- API `POST /work-requests/:id/forward`: each task is approved on its own (own log row, own notification); a task not ready or from another project is refused and the others still go; the answer says which went and which did not. No DB change.
- The output ticks are one shared part now (`outputPicker` in components/actions.js), used by the single Approve window too.
- Tests: API 633/633. Chrome 1366 + 390: 2 tasks sent in one go, the unticked note stayed back, no errors.

## 0.30.0 (2026-12-09): manager chooses what the PMT gets (item 25)
- "Approve" (manager) now opens "Approve and send to requester": every file of the artist's submission, the link and the artist's note, all ticked to start with. The manager unticks what should stay inside the creative team (e.g. send only the URL). "The requester gets 2 of 3" line; at least one must be ticked.
- PMT sees only the ticked items: unticked files are not listed and cannot be downloaded (404); unticked link / note come back empty. Manager and artists still see everything.
- Logged: the step stores what was shared and what was kept back (file names, link yes/no, note yes/no).
- DB: `review_decisions.share_link`, `share_note` (on the manager's approval row; submissions and decisions stay immutable). **Live: run `database/patches/2026-12-09_output_sharing.sql` in phpMyAdmin before this version goes live.**
- Tests: API 627/627, DB 52/52. Chrome 1366 + 390: dialog OK, PMT sees the link and not the note, no errors.

## 0.29.0 (2026-12-09): project completes by itself, checked end to end (item 24)
- Checked: when every task (and its changes) is approved by the PMT, the project becomes COMPLETED by itself (cancelled / deleted tasks ignored); a change after completion reopens it (IN_PROGRESS); taking that change back completes it again; a project whose only task was cancelled stays open (nothing delivered).
- New: on completion the project's managers are told too ("Project WR-... is complete: every task is approved."); before, only the PMT was. The person who did the last step is never alerted about their own step. The log row also stores tasks done / total.
- Tests: API 619/619, DB 52/52.

## 0.28.0 (2026-12-09): move a task to another artist (item 23)
- "Change artist" needs a reason (refused without one). The new artist is told; the old artist is told where it went and why ("Task X given to Y. Reason: ... You can still see everything.").
- Log row has the reason, who got it, who had it, who did it first. The old artist keeps read access but cannot act (accept / start / submit -> 403).
- Same people picker as item 22 (worked on it / has it now / on leave / open count). Tests: API 615/615.

## 0.27.0 (2026-12-09): changes to another artist, both still see the task (item 22)
- "Assign change" / "Move the task" window: the artist who did the task comes first with "Worked on this task", the one holding it shows "Has it now", "On leave today" is flagged; then least busy. Hint: "First done by X. If they are not free, give it to someone else: both will see the full task."
- The first artist keeps full read access (task, files, comments, project) but cannot act on it. Their task page shows a box "Now with Y". They get a notification "Changes of X given to Y. You can still see everything."
- Logs: every assign / reassign / assign_change step stores who got it, who had it before and who did it first (`status_history.metadata` + audit); the timeline shows "Changes given to Y · from X · first done by Z". The PMT sees no artist names there.
- API: `GET /work-requests/:id/assignees?taskId=` (+ `worked_on`, `has_it_now`, `on_leave`); `GET /tasks/:id` + `my_part`, `now_with`, history `given_to` / `taken_from` / `first_by`.
- Tests: API 608/608, DB 52/52.

## 0.26.0 (2026-12-08): the flow rule on every screen
- Rule (user's words): PMT raises the project -> manager -> manager assigns the artist -> artist works and sends it for approval -> manager reviews -> manager forwards to the PMT -> PMT approves or asks for changes. The PMT never assigns and never sees artists; the artist never talks to the PMT directly.
- PMT sees an artist's work only after the manager approved and forwarded it: unreviewed and sent-back submissions are not sent to the PMT, nor the manager's rework note (decision + reason). Managers still see everything.
- An artist's comment is always internal (manager + creative team), even if "all parties" is asked; the comment box tells the artist so. The manager passes things on to the PMT.
- Fixed: the notification of an internal comment could reach the PMT's leave backup (only the requester was left out); now the whole PMT side is left out.
- Checked, already right: every step notifies the right person (artist submit -> manager, manager approve -> PMT, PMT changes -> manager, manager accept -> PMT, assign -> artist); PMT has no assign rights; creative uploads are not shared with the PMT until the manager shares them.
- Tests: API 600/600.

## 0.25.0 (2026-12-08): new glass look
- New look on every page (`frontend/assets/css/glass.css`, loaded after app.css; layout and rules unchanged): soft moving colour light behind the app, frosted glass cards with a light edge, gradient buttons with a light sweep, smooth page / list / tab / window animations.
- Side panel: dark glass with a "Workspace" label, every menu item has its own colour chip (My work indigo, Projects violet, Tasks blue, My Team teal, Profile pink), glowing bar on the open page, your name + role at the bottom, turning logo ring. Phone bottom bar: the open item gets its colour pill.
- One colour per area: projects violet, tasks blue, changes orange, approvals green (Approve buttons, "Waiting for you" rows glow softly). Progress bar shimmers.
- Fixed: count badges were hidden when the side panel was made small.
- Calm mode: with "reduce motion" set on the device, all moving parts stop. Phones use a lighter blur.
- Chrome 1366 + 390 (manager, PMT: My work, Requests, Tasks, My Team, project, new request, small side panel): no errors, no sideways scroll.

## 0.24.0 (2026-12-08): needed-by date from "how planned"
- Request form: new **Needed by** date, filled by itself when "How planned" is chosen: Visionary 7, Well-timed 5, Rushed 3, Delayed 2 working days from today (Saturday + Sunday not counted, India date). Each card shows "N working days · from <date>". A later date may be picked, an earlier one is put back to the earliest. Note on the form: "If a holiday falls in between, the date can move later." (no holiday list yet).
- API: `GET /reference/lead-times` -> `{ today, workingDays, note, items: [{ priority, label, days, earliest }] }`. `POST /work-requests` without `dueDate` gets the earliest date; a `dueDate` before it -> 400 with the earliest date in the message. `PUT /work-requests/:id`: same check when priority or dueDate change.
- Team project rule: colleague without handover = view + comment only (no upload).
- Tests: API 592/592 (test dates no longer fixed: today + 60 days). Chrome 1366 + 390: dates per card right, earlier date blocked, later date kept, no errors.

## 0.23.0 (2026-12-08): project tabs, view only until handed over, 2 backups
- Project page: tabs **Tasks | Changes | Output** (count on each, red dot when something waits for you). Tasks = every task, always (fix: a task with changes used to vanish from the Tasks list); a task with changes says "Sent back for changes" / "Approved, then changes asked" + "Change N running". Changes = every change round: what was asked, by whom, when, deadline, status, who acts now. Output = work per task and per round (first work, Change 1 ...); PMT approves / asks for changes right there. API: `GET /work-requests/:id` returns `changes[]` and tasks `changes_count`.
- Team projects are **view only** until handed over: a PMT of the same division sees a colleague's project but every PMT step (cancel, send again, approve, ask changes, take back) answers 403 (logged as SECURITY.SCOPE_VIOLATION) unless they raised it or are its active backup. The page shows "View only · X's project" and no buttons (`view_only` in the API). **Fixed:** before this a same-division PMT could cancel a colleague's project.
- View only = **view + comment** (user answer): the colleague may write a comment (for all parties: the manager and the team on the tasks / changes see it), but cannot upload files (403) or do anything else. Task page has `view_only` too (banner, no action buttons, no upload box).
- Hand over to up to **2** backups at the same time; a 3rd -> 409 `COVER_LIMIT`; the same person twice -> 409 `COVER_OVERLAP`. Profile card "Leave backup / hand over" says so and greys out colleagues who are already a backup.
- My Team -> a person: Tasks running | Changes running | Open projects are now tabs (count on each, one list at a time) instead of cards one under the other.
- Tests: API 586/586. Chrome 1366 + 390 as PMT and manager: tabs right, no errors, no sideways scroll.

## 0.22.0 (2026-12-08): project page = everything in one place
- Project page: progress card (% done, "x of y finished", waiting for approval / changes running / in work), then **Tasks** (blue) and **Changes** (orange) as two separate lists, never mixed.
- PMT: rows waiting for them are marked "Waiting for you" with **Approve** right on the row (confirm window) and "See work / ask for changes". At the end **Output**: only the files the manager shared with the PMT, grouped per task, with preview.
- API: `GET /work-requests/:id` tasks now carry `kind` (task / change) and `completed_at`.
- Tests: API 573/573. Chrome 1366 + 390 as PMT and manager: lists apart, Output only for PMT, no sideways scroll. (The row Approve button was not clicked in Chrome: no demo task is waiting for the PMT.)

## 0.21.0 (2026-12-08): My work tabs, page loader
- My work (home) = tabs with the pending count on top, one list at a time: manager "Requests | Tasks | Changes", artist "Tasks | Changes", PMT "Tasks to approve | Changes to approve" (no projects tab). Tabs carry the blue / orange colour.
- New animated page loader (DMap mark with a turning ring, dots, text) on every page while data loads, plus a thin moving bar on top; it goes away by itself as soon as the page has content.
- Chrome 1366 + 390 as manager, artist, PMT: right tabs, no errors, no sideways scroll; slow network: loader shown, gone after load.

## 0.20.0 (2026-12-08): preview, admin view, reopen / take back, cancel, soft delete
- File preview in place: images, PDF, video, audio open in a window on the page (`GET /attachments/:id/download?inline=1`, safe types only, logged as a view); other files download. Page CSP allows blob: for these previews.
- Admin: My Team and Team projects show every division / every project.
- Completed task: PMT main button "Ask for changes (reopen)"; "Take back this change" (`withdraw_change`, reason) while the manager has not accepted it -> task completed again.
- Cancel: managers may cancel a project and a change; cancelling a task (or a project) also cancels its open change.
- Soft delete: `DELETE /work-requests/:id` and `DELETE /tasks/:id` (reason required; manager / admin only; PMT and artists 403). Sets deleted_at / deleted_by, logged (WORK_REQUEST.DELETED / TASK.DELETED), gone from lists. Delete button at the bottom of the detail pages.
- Fixed: a new change after a taken-back change reused the round number.
- Live patch `database/patches/2026-12-08_cancel_rights.sql`.
- Tests: API 572/572, DB 52/52. Chrome 1366 + 390: preview, delete (PMT no button, empty reason blocked).

## 0.19.0 (2026-12-08): change box, backup rules, on-behalf logs, PMT privacy
- Task page of a change: orange box on top with who asked, when, the change number, new deadline, what to change, change types, link and reference files. Task detail API has `changes` (every change asked, newest first, `current` flag, `files`).
- Leave backup: only a PMT of your own division can be chosen (`/me/cover-candidates` lists only them; other division -> 400).
- Logs say for whom someone acted: status history + audit metadata `on_behalf_of` (`pmt_backup` with the absent PMT, or `manager_leave` for a Creative Lead covering), shown in the timeline ("… by Ravi for Priya (leave backup)").
- PMT never sees which artist works on the project: task list, task detail (artist, deliveries, assignments, timeline), request detail, comments and files show "Creative team"; managers stay visible. Enforced in the API.
- Profile: "My details" card (every field we have) and the team list right on the profile.
- My Team: "Tasks running" (blue) and "Changes running" (orange) counted apart per member and per team; member page lists running tasks and running changes separately. New tab "Team projects" (`GET /team/projects`, open by default, `?status=all`, `?q=`): PMT = projects raised from the division, creative side = projects the division works on, each with tasks / changes / done counts and the managers.
- Tests: API 551/551, DB 52/52. Chrome 1366 + 390 px as manager, PMT, artist: no errors; PMT pages show no artist names.

## 0.18.0 (2026-12-08): Tasks and Changes apart
- Tasks page: choose **Tasks** (new work, blue) or **Changes** (work sent back for changes, orange); never one mixed list. Each shows its count; a red dot when something there waits for you.
- Rows and cards carry the colour (left edge + dot), no "new / mod" words. Home: "Tasks waiting for you" and "Changes waiting for you" are separate blocks.
- Rule: a task in its first round = task; once changes are asked (round 2+, also after completion) = change.
- API: `GET /tasks?kind=task|change`, every task list returns `kinds: { task, change, taskTurn, changeTurn }`, rows and task detail have `kind`.
- Tests: API 537/537 (5 new), DB 52/52. Chrome 1366 + 390 px as manager and artist: no errors.

## 0.17.0 (2026-12-08): My Team, profile, leave cover
- My Team page for every role (D-039): members per division, who is on leave today (and the backup), workload per person (tasks, in review, changes, overdue; projects for PMT) with Available / Balanced / Overloaded. Click a person for their open tasks or projects.
- Profile: my details, divisions, managers, my numbers; PMT: "Leave backup" card (choose a colleague and the dates, remove early).
- Leave cover (D-038): the backup sees and handles the absent PMT's requests for the dates and gets their notifications; when all managers of a division are on leave, the Creative Lead gets the manager rights for that day.
- API: `GET /me/profile`, `GET /team`, `GET /team/members/:id`, `GET|POST /me/covers`, `GET /me/cover-candidates`, `DELETE /me/covers/:id`.
- DB: table `access_covers` + events `ACCESS.COVER_SET` / `ACCESS.COVER_REMOVED`. Live patch `database/patches/2026-12-08_access_covers.sql` (run by the user 2026-12-08).
- Decisions D-038, D-039, D-040 (one manager approval is enough; delete only by project / task manager + admin, always soft; cancel rights).
- Tests: API 532/532, DB 52/52. Checked in Chrome at 1366 and 390 px as manager, artist and PMT: no errors.

## 0.16.0 (2026-12-08): request form like the legacy app
- New request page rebuilt on the legacy PMT form (D-037): same fields, order, word / character limits, linked dropdowns, publish-on and audience checkboxes, the 4 "How planned" options, confirm dialogs, "Project Request Submitted!" screen.
- Edit a request before the manager accepts it; after a defer: see the manager's note and "Edit & send again".
- Detail page shows where it will be published, the audience and the legacy priority name.
- API: `PUT /work-requests/:id`, `GET /reference/brief-options`, descriptions on request / project types, `team` in the create answer, `deferral` + `can_edit` on the detail.
- Fixed: the type-of-project list stayed empty (options were not added to the dropdown).
- Tests: API 495/495 (18 new), DB 52/52. Filled in Chrome at 1366 and 390 px, no errors.

## 0.15.1 (2026-12-08): no forced password change
- Login no longer forces "Change your password" for expired (legacy-migrated) or temporary passwords (D-036). Setting `auth.force_password_change`, default false.
- Optional live patch `database/patches/2026-12-08_force_password_change_off.sql` (only makes the setting visible; not needed for the fix).
- Tests: API 477/477 (4 new), DB 52/52.

## 0.15.0 (2026-12-08): live notifications (side popup)
- New work shows up on the panel by itself (D-035):
  - a popup slides in at the side (top on phone), stays ~7 s with a progress bar, hover keeps it, click opens the item;
  - menu badges, bell count and tab title `(n)` update every 30 s and when you come back to the tab;
  - My work and the lists reload by themselves when something new arrives.
- Bell: "Mark all read", icon per kind of update, only in-app rows.
- API: `GET /me/updates`, `POST /notifications/read-all`. The 30-second check is not logged as an API call and does not keep an idle session alive.
- Notification titles in plain words ("New task for you: …") instead of "… -> ASSIGNED". Also used as the mail subject when no template sets one.
- Tests: API 473/473 (13 new), DB 52/52.

## 0.14.0 (2026-12-08): frontend main app, first version
- `frontend/`: vanilla ES modules, no build step, served by the API process at `/digilabs/dmap` (`backend/src/frontend.js`). Purple theme + Instrument Sans as in legacy.
  - PC: sidebar + glass top bar. Phone: bottom navigation + floating "New request" button.
  - Lists: table on PC, cards on phone (D-034), with pins and "Your turn".
- Screens:
  - sign in, with a "5 devices" picker;
  - set password (invite link) and forced password change;
  - My work;
  - Requests / Projects and Tasks / Reviews;
  - New request (3 steps + files);
  - request and task detail: one-tap actions per role, add task + artist picker, submit work with files, ask for changes, deliveries per version, files, comments, timeline;
  - profile: devices, password.
- API:
  - `GET /work-requests/:id/assignees`;
  - detail endpoints return display names + `pinned`;
  - request types return `projectTypeIds`;
  - frontend page / file requests are not logged as API calls.
- Tests: API 460/460 (10 new), DB 52/52. Clicked end to end in Chrome at 1440 / 390 px, no console errors.

## 0.13.0 (2026-12-08): frontend phase, backend part
- Max 5 signed-in devices: the 6th login is blocked with the device list, `logoutSessionId` on login, `GET/DELETE /auth/sessions` (D-030).
- Personal pins: table `user_pins` (migration 013), `GET /pins`, `PUT/DELETE /pins/:type/:id` (D-031).
- Lists: default order pins → waiting for me → open → latest. New `turn=mine`, `pinned=true`, `sort=newest`, `total`, `pinned`, `my_turn`, `status_label` (D-032). `GET /me/summary` for menu badges.
- Live patch `database/patches/2026-12-07_session_limit_pins.sql` (run by the user 2026-12-08).
- Postman: `01 Auth` (devices), `Read` (waiting for me), new folder `15 Me + Pins`.
- Tests: API 450/450 (37 new), DB 52/52.

## 0.12.0 (2026-12-07): legacy data migration (parts 01-08 + 99)
- `database/legacy-migration/sql/01…08, 99`: plain SQL files that the user imports in phpMyAdmin, in order. They read the legacy DB (never changed) and write the new DB, and each one is safe to run again. Parts: users, work requests, tasks, changes, reviews/submissions/metrics, file records, history (audit_logs + status_history, typed passwords redacted), other modules (feedback, leaves, work/weekly reports, field activity, master data, reminder emails). `99_validate.sql` is read only: legacy vs migrated counts, issue summary, sanity checks.
- Time-zone rule: legacy app DATETIMEs are UTC before 2026-04-29 and IST after it, so values after that date get -5:30. Part 01 (users' login/password dates) was corrected to use it.
- `npm run migrate:check-files [-- --record]`: after the legacy `uploads` folder is copied to `storage/uploads/legacy/`, reports missing files.
- Docs: `docs/MIGRATION-RUN.md` (step-by-step guide for the user), `docs/progress/MIGRATION-PROGRESS.md`.

## 0.11.0 (2026-12-07): invite / set-password links

### Added
- `sendInvite: true` on user create.
- `POST /admin/users/:id/send-password-link`.
- Public `POST /auth/password-link/check` and `/auth/password-link/use`, rate limited (D-029).
- Event `USER.INVITE_SENT`; patch `database/patches/2026-12-07_invite_links.sql`.
- Tests: API 413/413 (22 new).

## 0.10.0 (2026-12-07): field force

### Added
- `/field/*` (docs/FIELD.md):
  - HO activity management;
  - field-user view: activities by division + level, doctors by SAP hierarchy;
  - field-user list and own profile.
- Fixes the legacy field security gaps: plain-text passwords, forgeable tokens, hard-coded HO id.
- Postman folder `14 Field`.
- Tests: API 391/391 (22 new).

### Pending (user decision)
- Field-user login by SAP / employee code.
- Activity SSO links.

## 0.9.0 (2026-12-07): dashboard

### Added
- `GET /dashboard` (docs/DASHBOARD.md):
  - requests, tasks, changes, monthly trend, by request type / task type / division, and per-artist numbers;
  - same scope as the lists;
  - logged as `DATA.REPORT_VIEWED`.
- Postman folders `12 Work reports` and `13 Dashboard`.
- Tests: API 369/369 (8 new).

## 0.8.0 (2026-12-07): daily work report

### Added
- `/work-reports` API (docs/WORK_REPORTS.md):
  - own / team list, add, edit, delete, detail with history, CSV / JSON export;
  - work types Task / Changes / Operational, and the admin "Operational" vertical.
- Schema: `work_reports.division_id` and `task_type_id` are now NULL-able, new column `operational_task`, `work_type` ENUM + CHECK.
- MANAGER / CREATIVE_LEAD get `work_report.create` + `work_report.manage`.
- Patch `database/patches/2026-12-07_work_reports_operational.sql`.
- Tests: API 361/361 (23 new), DB 52/52.

## 0.7.0 (2026-12-07): leaves

### Added
- `/leaves` API (docs/LEAVES.md):
  - own / team list, add, edit, delete, detail with history + email status;
  - KPIs and CSV / JSON export.
- Days calculated (Sat/Sun not counted, Half day 0.5), WFH max 2 days, `Optional Leave` day type.
- New permission `leave.apply`. `leave.manage` is now granted to MANAGER and CREATIVE_LEAD (D-027).
- "Leave applied" email through the outbox: To the employee, CC the managers + `LEAVE_CC_EMAIL`.
  - Notifications can now carry CC addresses; the allow list applies to them too.
- Events: `LEAVE.CREATED` / `UPDATED` / `DELETED` (before / after), `DATA.REPORT_VIEWED` / `DATA.REPORT_EXPORTED`.
- Patch `database/patches/2026-12-07_leaves.sql` for an already imported DB.
- Postman folder `11 Leaves`.
- Tests: API 338/338 (46 new), DB 52/52.

## 0.6.0 (2026-12-07): admin log viewer

### Added
- `/admin/logs/:kind` for audit, auth, security, api, errors, data-access and client logs (docs/LOG_VIEWER.md):
  - filters, time window, search, detail;
  - audit detail shows related rows (same correlation id).
- Scope rules:
  - managers see the audit log of their own divisions only, without sensitive events;
  - login / security / API / error logs need tenant scope;
  - always tenant-isolated.
- Every view / export of logs is logged (`DATA.AUDIT_LOG_VIEWED`, `DATA.SECURITY_LOG_VIEWED`, `DATA.AUDIT_LOG_EXPORTED`).
- Audit export, CSV (Excel-safe) or JSON, max 10 000 rows.
- Security summary (`/admin/logs/summary`) and event catalog.
- Retention screen API: view, change days / legal hold with reason (`AUDIT.RETENTION_CHANGED`, `AUDIT.LEGAL_HOLD_CHANGED`), purge runs.
- Postman folder `10 Logs`.
- Tests: API 292/292 (52 new).

## 0.5.0 (2026-12-07): workers (emails + scheduled jobs)

### Added
- Background worker (docs/WORKERS.md, D-026: DB polling, no Redis). It runs inside the API (`WORKERS_IN_API`), or with `npm run worker` / `npm run worker:once` (cPanel cron).
- Outbox → email (Nodemailer 10.6):
  - template subject, escaped HTML layout, "Open in D-Map" link;
  - skip rules: inactive user, opted out, mail disabled, UAT allow list, template off;
  - back-off retry, then DEAD;
  - every attempt in `job_runs`, every email in `notification_deliveries` (masked).
- Scheduler: cron + time zone, one run per slot across processes, catch-up once. Jobs: task auto start 00:01 IST, PMT reminder (off), outbox sweep, grant expiry, session cleanup, idempotency cleanup, log retention purge (`DB_PURGE_USER` optional).
- Admin API `/admin/jobs/...`: scheduled jobs + runs, run now, outbox list / detail / retry, email deliveries.
- `.env`: `SMTP_SECURE`, `MAIL_ALLOWED_RECIPIENTS`, `FRONTEND_URL`, `WORKERS_IN_API`, `WORKER_POLL_MS`, `WORKER_BATCH`. npm scripts `worker`, `worker:once`.
- Postman folder `09 Jobs + Emails`.
- Tests: API 240/240 (53 new).

### Fixed
- `error_logs.level` was written as `warning` (the column allows `warn`). The write failed, so the error was not logged. This affected the attachment "missing on storage" case. `logError` now maps the level.

## 0.4.0 (2026-12-07): comments + files

### Added
- Comments on work requests and tasks:
  - internal or all-parties visibility, threads (replies);
  - edit by author with history, hide by moderator;
  - notifications to the other parties (never internal ones to PMT).
- File upload / list / download / share with PMT / soft delete on requests and tasks:
  - checks: size, extension allow-list, content must match the extension, executables blocked, permission checked before receiving bytes;
  - storage: random storage key + sha256, download always as an attachment, path-traversal guard.
- `multer` 2.5 (multipart uploads). `UPLOAD_DIR` is read from `.env`.
- Postman: folder `08 Comments + Files`, scenario G. newman: 93 requests / 120 assertions / 0 failures.
- Tests: API 187/187 (49 new). See docs/COLLABORATION.md.

## 0.3.0 (2026-12-07): admin API

### Added
- Admin API (`/api/admin/...`, docs/ADMIN_API.md):
  - users: list, detail, create with temporary password, update, activate / deactivate, soft delete, unlock, admin reset, sign out everywhere, division membership;
  - roles, permissions and scoped grants (grant / revoke / history);
  - master data CRUD for 9 types, plus request type → division routing;
  - manager handover: draft, complete, cancel.
- `GET /api/reference/:type`: active lists for dropdowns.
- Guards: admin writes need tenant scope (D-022), temporary password returned once (D-023), last Admin cannot be removed (D-024), no self deactivate / delete / reset, platform access only by platform admins.
- `utils/validate.js` (collects every validation error), `rbac.requireTenantScope` / `visibleDivisions`, `notify.toUsers`.
- Postman: folder `07 Admin`, scenarios E (admin) and F (handover), env var `handlingDivisionId`.
- Tests: API 138/138 (61 new).

## 0.2.2 (2026-12-07)

### Fixed
- Times written by the API (last login, session expiry and last seen, lockout end, password changed and expires) were stored in the machine's local zone (IST, +5:30) instead of UTC. Sequelize formats JS Dates in local time. `utils/db.js` now converts every Date to UTC before binding. This also broke the idle timeout: a "last seen" in the future never expired. Two regression checks were added (API tests 75/75, run with `TZ=Asia/Kolkata`).
- Route templates in `api_request_logs` / `audit_logs` are now always `/api/...`. Before, they were `/digilabs/dmap/api/...` or `/auth/...` depending on the mount, and requests refused by `authenticate` had no route. API tests: 77/77.
- Postman: Login / Change password / id-saving scripts now act only on a successful response. Before, a failed Change password (old token) overwrote the stored `password` with an empty value. Re-checked with newman: 47 requests / 67 assertions / 0 failures.
- Patch `database/patches/2026-12-07_fix_ist_times.sql` moves the admin's wrong times back and revokes the admin's open sessions.

## 0.2.1 (2026-12-07)

### Added
- Postman collection + environment (`docs/postman/`), generated by `scripts/generate-postman.js` (`npm run postman:build`): module folders + runnable scenarios. Checked with newman (47 requests / 67 assertions). See docs/POSTMAN.md.
- Email domain rule `auth.allowed_email_domains` (`@alembic.co.in`), enforced at login (D-020).
- `database/patches/2026-12-07_allowed_email_domains.sql` for the already imported database: adds the setting and changes the admin email.

### Fixed
- `#1267 Illegal mix of collations` in the bootstrap check query when run in phpMyAdmin: the connection collation is now set explicitly (D-021).

## 0.2.0 (2026-12-04): Phase 2, backend session 1

### Added
- Express API (`backend/src`): config, Sequelize connection, request context with correlation ids.
- Logging middleware and services: `api_request_logs`, catalog-checked `audit_logs` / `auth_events` / `security_events` / `data_access_logs`, `error_logs` with redaction.
- Auth: login with lockout, opaque sessions, idle and absolute expiry, logout, me, password change with history, forced change.
- Scoped RBAC checks and list filters.
- Generic workflow engine driven by `workflow_transitions`.
- Work request and task APIs covering the whole PMT → manager → artist → review → change request → R2 cycle.
- Notifications + outbox rows. Idempotency keys. Rate limits.
- `tests/integration/api.test.js` (72 checks); `tests/helpers/sql.js`.
- npm scripts `start`, `dev`, `test:api`, `test`.

### Changed
- `mysql2` moved to dependencies; `.env.example` uses `DB_DIALECT=mysql` and has the new API settings.

## 0.1.0 (2026-12-04): Phase 1, database

### Added
- Folder structure `dmap_allinone/` (frontend, backend/src, database, tests, docs, scripts).
- Database `alembicdigilabs_Digi_dmap_revamp`: 12 migrations, 86 tables, 6 views, 40 triggers, `sp_purge_logs`.
- Multi-tenant platform layer (tenants, settings, features, id sequences, migration ledger).
- Scoped RBAC: 9 system roles, 80 permissions, effective-dated grants, handover tables.
- Workflow: data-driven state machine (26 states, 65 transitions), task revisions, immutable submissions and review decisions, change requests, status history.
- Logging: 183-event catalog, audit/auth/API/data-access/security/error/client/job/email logs, retention policies + purge procedure, append-only triggers.
- Outbox + notifications + email delivery log + cron run log.
- Legacy migration bookkeeping tables; master data generated from the 2 Dec 2026 dump (ids kept).
- `scripts/build-database.js`, `database/legacy-migration/generate-master-data-seed.js`, `tests/integration/database.test.js` (52 checks), validation SQL, grants and bootstrap-admin templates.
- Docs: DATABASE, AUDIT_LOGGING, RBAC, WORKFLOW, MIGRATION, LEGACY_INVENTORY, DECISIONS, REQUIREMENTS, TEST_REPORT, DEPLOYMENT, progress/PHASE-01-DATABASE.
