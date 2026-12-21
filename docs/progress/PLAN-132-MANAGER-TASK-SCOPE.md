# Item 132: a manager counts the tasks of their vertical, cancelled too (version 0.95.0)

**Asked (2026-12-18):** "Manager login kare to uske vertical ka cancelled task uske count me milna chahiye. Count miss ho raha hai." The count must follow the Task manager vertical.

## Why the count was missed
A manager or lead saw "their team's tasks": a task whose artist (Given, Accepted or Completed) is in their team. A cancelled task's artist is **Released**, so the task dropped out of their Tasks page and their "Status at a glance" Cancelled count.

## Current vertical filter

- Count a project once under its Requested Vertical. If a request type has multiple routes or no mapping, use the handling division chosen on the request. All its tasks still contribute to project status.
- Sister-vertical tasks belong to their own V1 Task Manager Vertical. Each change inherits the V1 manager and vertical while retaining its own artist, status and dates.
- Use the last artist who has or did V1, otherwise the last released artist. Ignore declined assignments. Prefer the handling division if the artist belongs to it, otherwise the primary membership first.
- If no manager can be resolved from that artist, use the responsible task manager's vertical. A row with no manager vertical stays in the unfiltered report.
- Project management and the change opener do not give a second vertical credit. Feedback retains its existing rules.
- The manager and lead views and explicit vertical filters share this calculation. Person filters are unchanged.
- Status at a glance, the linked lists and Excel should match by vertical and status. A cancelled change stays cancelled. Upcoming uses the change's own planned start date.

Code: `backend/src/services/legacyAdmin/overview.service.js` resolves project ownership and V1 task IDs for the shared SQL filters. The API test compares the dashboard and list with the export filtered by Task Manager Vertical.

## Original checks for 0.95.0
- On the 2 Dec dump after `--apply`: for every manager, the tasks they see = the tasks whose Task manager vertical is theirs (Graphic 1650, Web Application 396, Video 377, Content 296, Shoot 31). Missing 0, extra 0, cancelled counts equal.
- New API test: a manager sees a cancelled task of their vertical in the Tasks page and in the Cancelled count.

No database change, no patch.

## Fix for the live database (MariaDB)
The first version worked out the creative user's vertical inside the SQL with nested subqueries. MariaDB on live refused it (two INTERNAL errors on the overview). Now the list of task ids for the manager's verticals is worked out in plain queries in `tasksOfVerticals` (overview.service.js), and the scope SQL only uses `t.id IN (list)`. Same rule, same counts. API tests 1329/0.
