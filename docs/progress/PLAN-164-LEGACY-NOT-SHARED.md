# Item 164: old D-Map work that was never shared with the requester

Built in 0.115.0 (2026-12-23). **Patch needed:** `database/patches/2026-12-23_legacy_closed.sql` (migration `036_legacy_closed.sql`), run AFTER `2026-12-23_push_alerts.sql`. The patch only adds the column; the old data is cleaned by the legacy migration (part 09, P07).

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

## What the migration does (part 09, block P07)
"Ever shared" = old task flag or date, any old change (issue) shared, a requester review row, a change request, or a file shared with the requester.
- **P07a** – PMT_REVIEW and never shared → COMPLETED, `is_internal = 1`. Revisions and assignments closed, completed / end dates set.
- **P07b** – PMT_REVIEW, the task was shared before but its last change was not → COMPLETED, that change RESOLVED.
- **P07c** (at the end of part 09) – COMPLETED, legacy-mapped, never shared → `is_internal = 1`, `legacy_closed = 1` ("Closed in old D-Map").
- Every fix writes a `migration_issues` row and a timeline row (`status_history`, transition `legacy_data_fix`, source `migration`).
- P02 then closes projects whose tasks are all done.
- `05_reviews`: the migrated manager approval says "approved by the manager in the old D-Map (never shared with the requester)" when nothing was shared
  (review_decisions cannot be changed later, so the text is fixed at the source).

Local test on the 2 Dec dump: P07a 84, P07b 5, P07c 115, P02 8. After the run: 0 tasks in requester review that were never shared,
0 open projects whose tasks are all done, validate OK.

## What the app does
- `tasks.legacy_closed` (0/1). The tag, the task page note, search and the Dashboard work sheet say **"Closed in old D-Map"**
  (instead of "Done internally").
- A migrated manager approval no longer counts as "went to the requester". Only the migrated share row
  (old `shared_with_client_at`) does. So the manager can still untick "internal" in Edit task and send such work to the requester.
- Send to requester clears `legacy_closed`; the timeline / audit metadata keeps `was_closed_in_old_dmap: true`.

## Not changed (user decision 4)
Open, assigned, in progress, manager review, shared and waiting, and change work keep their status.

## Tests
API: 5 new item 164 tests (1605 passed, 0 failed). DB: 52 passed. Patch run twice on an old copy = same as the new build.

## Open points for the user
See the reply of 2026-12-23 (extra gaps list): old shared work waiting for the requester, open old projects,
the live database that was migrated before this fix.
