# Item 132: a manager counts the tasks of their vertical, cancelled too (version 0.95.0)

**Asked (2026-12-18):** "Manager login kare to uske vertical ka cancelled task uske count me milna chahiye. Count miss ho raha hai." The count must follow the Task manager vertical.

## Why the count was missed
A manager or lead saw "their team's tasks": a task whose artist (Given, Accepted or Completed) is in their team. A cancelled task's artist is **Released**, so the task dropped out of their Tasks page and their "Status at a glance" Cancelled count.

## New rule (manager / creative lead)
- A task (V1) belongs to the manager when its **Task manager vertical** is one of their verticals. Task manager vertical = "CU vertical" (item 131):
  - creative user = the last artist of round 1 (who has or did it, else the released one, never a "said no");
  - their vertical = the task's vertical if they are in it, else their first vertical.
- A task with no artist yet: the old rule (the project they manage or requested).
- Filter by a vertical: that vertical. Filter by a person: the person rule, as before.
- Admin and Creative Head: everything. Artist: own work. Both unchanged.
- The same rule feeds the Overview ("Status at a glance", KPIs), the Tasks page and its Excel, so a number opens the same rows. Changes follow their task.

Code: `backend/src/services/legacyAdmin/overview.service.js` (`resolveScope` → `verts`, `scopeSql`).

**MariaDB note:** the live database is MariaDB. It cannot run "(subquery) IN (list)" ("doesn't yet support 'SUBQUERY in ROW in left expression of IN'"), so the check uses `FIND_IN_SET`. Found the same day on the local server (error_logs).

## Checks
- On the 2 Dec dump after `--apply`: for every manager, the tasks they see = the tasks whose Task manager vertical is theirs (Graphic 1650, Web Application 396, Video 377, Content 296, Shoot 31). Missing 0, extra 0, cancelled counts equal.
- New API test: a manager sees a cancelled task of their vertical in the Tasks page and in the Cancelled count.

No database change, no patch.
