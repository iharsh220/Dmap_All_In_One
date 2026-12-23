# Item 165: migrate only this financial year's work

Built in 0.116.0 (2026-12-23). **No database change, no patch.** Only the legacy migration changed (parts 02–08, 99 and `scripts/migrate-legacy.js`).

## Problem (user, 2026-12-23)
A project request from February (last financial year) without any task came over in the test migration.
"mujhe chahiye ye financial year ka migrate ho ... if task and changes last fy ka hoga to vo migrate nai chahiye".

## User decisions (2026-12-23)
1. Which date: mostly the **end date** of the task / change; when there is no end date, any activity (created, started, a history step).
2. Project without any task: migrate only when it was **requested in this financial year**.
3. Project with some tasks of last year and some of this year: migrate the **whole project** (all tasks and changes, so the history is complete).
4. Last year's work that is **still open** (in progress, waiting for a review, change open): **migrate**.

## Rule (part 02)
Financial year start = 1 Apr of the current year (today: 2026-04-01). `npm run migrate:legacy -- --apply --from YYYY-MM-DD` sets another start.

A project is migrated when ANY of its tasks or changes (not deleted):
- is still open (status not completed / cancelled / rejected, or review stage manager review / requester review / change requested), or
- has an end date on / after the start, or
- has no end date and was created / started / had a history step on / after the start.

A project without tasks is migrated when it was requested on / after the start.

Everything else is left out: marked in `legacy_id_mappings` with target `skipped_last_fy` (cleared by the reset of every run), and listed once per
project in the issue list ("financial_year": "Not migrated: last financial year ..."). Its tasks, changes, managers, files, history and feedback
are left out too, without "orphan" issues. Leaves, work reports and reminder history are per person and stay as they are.

## Report
- `[scope]` line: the year start used.
- `[02_work_requests]` summary: `financial_year_from`, `skipped_last_fy_projects`, `skipped_last_fy_tasks`, `skipped_last_fy_changes`.
- `99_validate` counts only the in-scope legacy rows, so the difference stays 0.

## Test (2 Dec dump, start 2026-04-01)
34 projects left out (33 without a task requested before 1 Apr, 1 whose only task ended before 1 Apr), 1 task, 0 changes.
All counts difference 0 (except the known users / sales), all 7 checks OK. P07 counts unchanged (84 / 5 / 115 / 24 / 29).
