# Item 164: old D-Map work that was never shared with the requester

Built in 0.115.0 (2026-12-23). **Patch needed:** `database/patches/2026-12-23_legacy_closed.sql` (migrations `036_legacy_closed.sql` + `037_legacy_closed_projects_changes.sql`), run AFTER `2026-12-23_push_alerts.sql`. The patch only adds the 3 columns; the old data is cleaned by the legacy migration (part 09, P07). The current revamp database is test data: the user migrates again for production.

## Problem (user, 2026-12-23)
The old D-Map had no "internal work" tick. A manager approved work and often did not share it with the requester
(`tasks.intimate_client = 0`, `shared_with_client_at` empty; 1 + a date = shared). The old system still put the task in "PM review".
After migration such tasks opened in "Requester review", so the requester saw work they were never sent, and projects closed by hand
("Mark as complete") could look open again.

## User decisions (2026-12-23)
1. Manager approved, never shared, still waiting (Group A) → **Completed + internal**, not back to manager review.
2. All tasks / changes completed (internal ones too) → the **project is Completed**. "Mark as complete" projects stay completed.
3. Completed in the old D-Map but never shared (Group B) → shown as **"Closed in old D-Map"**.
4. Open, in progress, shared and waiting for the requester, or change work → **not closed**; it keeps its status in the new flow.
5. "Closed in old D-Map" also on the **project** (all its work closed without sharing) and on **changes** completed without sharing.

## What the migration does (part 09, block P07)
"Ever shared" = old task flag or date, any old change (issue) shared, a requester review row, a change request, or a file shared with the requester.
- **P07a** – PMT_REVIEW and never shared → COMPLETED, `is_internal = 1`. Revisions and assignments closed, completed / end dates set.
- **P07b** – PMT_REVIEW, the task was shared before but its last change was not → COMPLETED, that change RESOLVED.
- **P07c** (at the end of part 09) – COMPLETED, legacy-mapped, never shared → `is_internal = 1`, `legacy_closed = 1` ("Closed in old D-Map").
- **P07d** (end) – a change RESOLVED, its old change never shared, no requester decision, no file shared → `change_requests.legacy_closed = 1`.
- **P07e** (end) – a COMPLETED project whose every non-cancelled task is old internal work (P07a / P07c) → `work_requests.legacy_closed = 1`.
- Every fix writes a `migration_issues` row and a timeline row (`status_history`, transition `legacy_data_fix`, source `migration`).
- P02 then closes projects whose tasks are all done.
- `05_reviews`: the migrated manager approval says "approved by the manager in the old D-Map (never shared with the requester)" when nothing was shared
  (review_decisions cannot be changed later, so the text is fixed at the source).

Local test on the 2 Dec dump: P07a 84, P07b 5, P07c 115, P07d 24 changes, P07e 29 projects, P02 8. After the run: 0 tasks in requester review that were never shared,
0 open projects whose tasks are all done, validate OK.

## What the app does
- `tasks.legacy_closed` (0/1). The tag, the task page note, search and the Dashboard work sheet say **"Closed in old D-Map"**
  (instead of "Done internally").
- A migrated manager approval no longer counts as "went to the requester". Only the migrated share row
  (old `shared_with_client_at`) does. So the manager can still untick "internal" in Edit task and send such work to the requester.
- Send to requester clears `legacy_closed` on the task, its current change and the project; the step metadata keeps `was_closed_in_old_dmap` / `project_was_closed_in_old_dmap`.
- A project that reopens (for example a new change) loses the mark; the reopen step metadata has `was_closed_in_old_dmap: true`.
- Project: tag in the project list and project page; Dashboard Projects page + Excel column "Closed in old D-Map".
- Change: tag on the change page, project page and task page change list; Dashboard Changes page + Excel column "Closed in old D-Map".

## Not changed (user decision 4)
Open, assigned, in progress, manager review, shared and waiting, and change work keep their status.

## Tests
API: 7 new item 164 tests (1607 passed, 0 failed). DB: 52 passed. Patch run twice on an old copy = same as the new build.

## Open work list for the user (fix in the old D-Map before the production migration)
`storage/reports/old-dmap-open-work_2026-12-02-dump.xlsx` (real data, not in git), made from the 2 Dec dump after this migration:
open projects (535; 108 without a task), open tasks and changes (560; 451 waiting for the requester since April 2026),
odd share flags (2 tasks, 2 changes), changes closed without sharing.
