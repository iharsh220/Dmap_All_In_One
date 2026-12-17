# Item 119: cross-check of today's changes (2026-12-17)

Read-only check. Nothing has been changed. Fixes wait for the user's "go".

## A. Status words: the same everywhere?

| # | Where | What is wrong now | Fix |
|---|---|---|---|
| A1 | Updates / timeline (project, task and change pages) and its table view | Each step still shows the **old step words**: "Work going on", "Manager is checking", "Requester is checking", "Given", "Nobody chosen yet" | Show the 9 words; keep the action text ("Approved by X") as it is |
| A2 | Project page → Changes tab (each change card) | Shows the task's step, not the change status (no "On hold" / "Cancelled" rule of item 112) | Use the change status from the server |
| A3 | My Team, team member page, Reports, task links ("waits for"), Home pins | The badge is mapped from the step only: never "Upcoming". A project held through its tasks shows "In progress" | The server sends the status with these rows; the badge uses it |
| A4 | Project page → "Where is my project" and per-task "waiting" text | Own words ("Manager is checking the work", "Creative team is working") | Use the 9 words + "Waiting on" |
| A5 | Dashboard → Projects page, top cards | "Completed / In progress / Accepted–assigned / Pending response" use the old step groups | Cards use the 9 statuses (same as the status bar) |
| A6 | Dashboard → Overview: Project / Task / Change pipelines | Use the old step words (pending, assigned, deferred …) | Use the 9 statuses (same as the new table on top) |
| A7 | Dashboard task row vs app task list | Dashboard task row = version 1 (Completed once a change came); the app task list = where the task is now (the change's status). Same task, two words | Keep (agreed rule), but name it on the Dashboard: "Task status (V1)" |
| A8 | A change that is not the latest and not cancelled/done (old migrated rows) | App says "Acceptance pending"; Dashboard / Overview say "Completed" | One rule: an older change = Completed (as the Dashboard) |
| A9 | "Waiting on" for a project (admin) | Always "Nobody" once work started, even when a task waits for the requester or a manager | Project "Waiting on" = who the open tasks wait for |
| A10 | Task held by the requester | Status On hold, but nobody gets "Your turn", so it can be forgotten; "Waiting on" = Nobody | Requester's hold → "Your turn" for the requester, "Waiting on: Requester" |

## B. Admin tables (item 118 follow-up)

| # | What the user asked now | Now | Fix |
|---|---|---|---|
| B1 | Month / FY on **Tasks** = by task end date | Project close month | Task end date (V1) |
| B2 | Month / FY on **Changes** = by change end date | Project close month | Change end date |
| B3 | Month / FY on **Projects** = by project end date | Project close date (approval or cancel) | Project End Date (blank → 00) |

## C. Held task without a deadline (task 4099)

The code keeps the deadline when a task is put on hold, and the pages do not hide it. The most likely cause is in this task's data, from the order of steps: sent to a sister vertical (this clears the deadline, then their manager sets it), self-assigned, changes asked and cancelled twice, then held. This could not be confirmed without the task's rows. The live database was not touched.

**Please run in phpMyAdmin (read only) and share the result:**
```sql
SELECT id, status, status_before_hold, current_revision_no, deadline FROM alembicdigilabs_Digi_dmap_revamp.tasks WHERE id = 4099;
SELECT revision_no, status, deadline, expected_deadline, first_deadline FROM alembicdigilabs_Digi_dmap_revamp.task_revisions WHERE task_id = 4099 ORDER BY revision_no;
```
Planned fix (after "go"): the page shows the deadline of the version the task is on. If it is empty, it uses the last deadline that was set. If no deadline was ever set, nothing is shown.

## D. Role-wise: is it easy to find and accept work?

| Role | Finds work | Gaps |
|---|---|---|
| Requester | Home "Waiting for you", Projects, Reviews | D1: a task they put on hold is not in "Waiting for you" (A10). D2: "Cancel this change" and "Put on hold" exist only on the task page, not in the Reviews list |
| CM / CL / CH | Home "Waiting for you" (requests, tasks, changes), badges on Requests and Tasks | D3: a project moved to them looks like any new request. Add a tag "Moved from <vertical>" in the list. D4: the Creative Head has no "all verticals" filter in the lists |
| CU (artist) | Home "Waiting for you", Tasks | D5: the artist menu shows "Dashboard". Check whether the artist should see it (the requester sees "Coming soon") |
| Admin | Dashboard, Overview status table | D6: the Overview pipelines use old words (A6) |
| Everyone | Lists filter by Status + Second status | D7: the Status filter has no "My holds" shortcut. Covered by A10 |

## Suggested order after "go"
1. A1, A2, A3, A4, A8: same words on every screen (frontend + small server fields).
2. A5, A6, A7, B1–B3: Dashboard words and month / FY.
3. A9, A10, D1: who must act on held work.
4. C after the query result.
5. D3, D4, D5: small usability items (confirm D5 first).

No database change is expected for any of these, and migrated data follows the same rules.
