# PLAN-97: Manager / Creative Lead add tasks and reopen a completed project

Status: ✅ DONE v0.69.0 (2026-12-15). Patch `2026-12-15_manager_reopen.sql` TO RUN by the user. Feedback: once per project (all reopens).

## What the user asked
"project complete hone ke baad bhi manager and creative lead task bana sakte hai and project open kar sakte hai..!!"
- After a project is COMPLETED, the manager and the Creative Lead of its team can still **add a new task**.
- They can also **reopen** the project themselves.

## Today (v0.67.0)
- "Add task" shows only on Accepted / In progress projects; the server refuses on COMPLETED (`task.service.js createOne`: "Tasks can be added only after the request is accepted").
- Reopen is done only by the system, when the PMT asks for changes on a completed task (`work_request` transition `reopen`, COMPLETED -> IN_PROGRESS, permission NULL).
- Completed project: "Save as template" still shows.

## Plan (to confirm when we start)
1. Workflow: a manager transition `reopen` COMPLETED -> IN_PROGRESS with permission `task.create` (manager + lead), reason required; the system one stays for PMT changes. Seeder 004 + live patch.
2. Project page: "Reopen project" button for the team's manager / lead on a completed project (reason box). PMT + managers get a mail; logged WORK_REQUEST.REOPENED with who + why.
3. "Add task" on a completed project too: the project reopens first (same transition, reason "New task added"), then the task is made. One click for the manager.
4. When every task is approved again, the project completes again by itself (existing auto-complete). Client feedback (item 63): NOT asked again (user decision).
5. Tracker (item 85): "Delivered" goes back to "now" while reopened.
6. Tests (manager + lead yes, PMT / artist / other team no), Chrome 1366 + 390, docs, patch tested twice on MySQL 8.4.

## Decided by the user (2026-12-15, after a check on WR-2026-000004)
- Only the project's OWN team (manager / lead) reopens or adds tasks. A team that only got a task through "Others" cannot (option A). They can still save a template from their own task.

## Decided by the user (2026-12-14)
- Manager / lead reopens -> **the PMT gets a mail** (one mail, with who + why). "yes manager ke reopen ka mail jana chahiye"
- Completed again after a reopen -> **no client feedback asked again** (the first feedback stays). "dobara complete par feedback nai mangna chahiye"
