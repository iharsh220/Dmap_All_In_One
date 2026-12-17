# Item 119: the same status everywhere, "With", versions, month / FY, Data check (version 0.82.0)

Date: 2026-12-17. Audit first: `AUDIT-119-CONSISTENCY.md`. The user approved A1–A10, B, C, D1–D5 ("A4 / A7 / D2 / A8 / A9: Agreed").
No database change, no SQL patch. Works on the migrated data as it is (rules read the same columns the migration fills).
API tests: **1288 passed, 0 failed** (13 new "119:" checks).

## What was built

| # | What | Where |
|---|---|---|
| A1 | Timeline / Updates use the 9 status words | `frontend/components/timeline.js` |
| A2 | Project page: each task shows its versions V1, V2 … with their own status; the Changes tab uses the change status | `workRequest.service.get` (`versions`, change `phase`), `requestDetail.js` (`versionChips`) |
| A3 | "Upcoming" for a change uses the change round's own start date; on hold shows who held it | `utils/phase.js` (`roundStartSql`, `round_start`), `holder.service.js` |
| A4 | "Where is my project": status in the 9 words + "With" / "Your turn" | `requestDetail.js` `trackerCard` |
| A5 | Dashboard top cards (Projects, Client requests, Tasks, Changes) count the 9 statuses | `admin.html`, `clients.html`, `taskdetails.html`, `issuedetails.html` |
| A6 | Overview: pipelines in the 9 words; status table inverted (rows Projects / Tasks (V1) / Changes, columns = statuses), numbers open the list | `overview.html`, `dmap-theme.css` |
| A7 | Tasks grid: "Task status (V1)" | `taskdetails.html` |
| A8 | New admin page "Data check" (9 checks, Open link per row, one-click Fix for project status) | `services/admin/dataCheck.service.js`, `admin/data-check.html`, routes |
| A9 | "With: name (role)" for every role in lists, pages and the Dashboard / Excel column "With" | `holder.service.js`, `task.service`, `workRequest.service`, `legacyAdmin/work.service` (`fillWith`), `list.js` |
| A10 | Requester holds work → "Your turn (on hold)" for them; others see "With: X (Requester, on hold)" | `list.js` `secondPills` (`with_me`) |
| B | Month / FY: tasks by task end date (V1), changes by change end date, projects by project end date; blank → 00 | `legacyAdmin/work.service.js` |
| C | Held task with no deadline in its round shows the last deadline that was set ("Last deadline"); none ever set → hidden | `deadline.service.LAST_SQL`, task list / page, project page |
| D1 | Home: "On hold by you" box (not inside "Waiting for you") | `home.js`, `?held=mine` on tasks and projects |
| D2 | Accept after a move: type of work from my vertical (one → filled and locked; more → first chosen); project type chosen by hand | `actions.js` |
| D3 | Lists: filter by vertical and manager (only when there is a choice) | `GET /work-requests/filter-options`, `?divisionId`, `?managerId`, `tasks.js` toolbar |
| D4 | Artist Dashboard = only their own tasks and changes | `legacyAdmin/overview.service.resolveScope` |
| D5 | Admin pages in the new words (cards, pipelines, matrix, "With") | as above |

## Who has it ("With") rules
- Task at an artist step (Assigned, Accepted, In progress, Rework) → the person it is given to (Artist). The requester reads "Creative team (Creative)".
- Waiting for a manager (nobody chosen, change asked / accepted, manager review) → the task manager (sister vertical manager when given away).
- Under review by the requester → the requester.
- On hold → the person who held it, "(Requester, on hold)" or "(Manager, on hold)".
- Project: not sent / sent back → requester; acceptance pending → "Manager · <vertical>"; on hold → who held it; accepted / in progress → the people its open tasks are with (none → the project manager). Closed → nobody.

## Task 4099 deadline (C)
The data shows V1 never had a deadline saved (rev 1: deadline and expected both empty; only the cancelled change V2 had 30 Dec).
The code paths that save a deadline (create, assign, accept change) all require one, so the exact step is not clear from the code.
Read-only query for the user (phpMyAdmin), to find the step:

```sql
SELECT sh.id, sh.transition_code, sh.from_status, sh.to_status, sh.actor_role_code, sh.occurred_at,
       JSON_UNQUOTE(JSON_EXTRACT(sh.metadata, '$.deadline')) AS deadline_in_step,
       JSON_UNQUOTE(JSON_EXTRACT(sh.metadata, '$.expected_deadline')) AS expected_in_step,
       JSON_UNQUOTE(JSON_EXTRACT(sh.metadata, '$.tat_days')) AS tat_days_in_step
  FROM alembicdigilabs_Digi_dmap_revamp.status_history sh
 WHERE sh.entity_type = 'task' AND sh.entity_id = 4099
 ORDER BY sh.id;
SELECT revision_no, status, deadline, expected_deadline, tat_days, start_date, end_date
  FROM alembicdigilabs_Digi_dmap_revamp.task_revisions WHERE task_id = 4099 ORDER BY revision_no;
```
Until then the screens show "Last deadline 30 Dec 2026" for 4099 (the last deadline that was set).

## Role walkthrough (UX check)
**Requester (PMT)**
- Home: "Waiting for you" = only what needs their action; held work is in "On hold by you" with an Open button.
- Lists: status + "Your turn" or "With: ...". No artist names ("Creative team").
- Project page: "Where is my project" says the status and who has it; each task shows V1 / V2 with status; changes tab uses the same words.
- Gap left: a requester's project held by the creative team shows "With: <manager> (Manager, on hold)" but there is no reason on the list (the reason is on the page, in Updates).

**Creative Manager (CM)**
- "With" on every row shows where work is stuck. Accepting a moved project needs fewer clicks (type of work filled).
- Data quality: problems show in the admin Data check (the CM does not see it; the admin fixes or tells them).

**Creative Lead (CL)** — same as CM in their vertical; filters appear only if they see more than one vertical.

**Creative Head (CH)** — vertical + manager + status filters on Requests and Tasks; Overview for all teams.

**Creative User (CU)** — "Your turn" on their own work; Dashboard shows only their own rows (before: the whole team).

**Admin** — cards, pipelines, status table and "With" all in the same words; Data check for migrated rows.

## Not changed (on purpose)
- The Dashboard Tasks deadline column keeps V1's own deadline (a change deadline is not V1's).
- The "Raw data" page keeps its old "waiting on" role columns (raw export).
- `?waiting=manager|artist|pmt` API filter stays for old links.

## Migration
No mapping change was needed: the rules read `tasks`, `task_revisions`, `status_history`, `work_request_managers` which the migration already fills.
Rows that do not fit (no person, no deadline, no manager, no type, status not matching tasks, users without a role) are listed in Data check.
