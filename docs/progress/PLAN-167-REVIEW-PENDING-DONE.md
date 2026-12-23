# Item 167: Old projects with every task / change completed come over as Completed

Written for: the D-Map team (developer and admin). Version 0.118.0, 2026-12-23. No database change, no patch.

## Request (user, 2026-12-23)
"WR-LEG-1770 ... review pending hoga to bhi usko as mark completed kardo. Aisa projects bhi honge to usko completed mark kardo."
"Bhale review pending ho kuch bhi ho, old projects me if task and changes completed hai sare to project migration ke time completed hone chahiye sare ke sare."

## Why it happened
In the old D-Map a task keeps the status `completed` while it waits for a review (`review_stage` = `pm_review` or `manager_review`).
The migration turns these into PMT_REVIEW / MANAGER_REVIEW, so P02 (all tasks done -> project Completed) did not see them as done,
and the project stayed Accepted / In progress. Example: WR-LEG-1770, task 2126 = completed + pm_review, project = accepted.

## Rule (new fix P08 in `database/legacy-migration/sql/09_data_fixes.sql`)
An old project is fixed when all of these are true:
- it is not completed, cancelled or rejected (old and new status);
- every live task (not deleted, not cancelled) has the old status `completed`;
- every live change of those tasks is `completed` or `cancelled`.

Then each of its tasks that is still open here (any review stage) becomes COMPLETED:
- the open round is closed, an open change is resolved, the artist row is completed;
- done date = the manager approval of the current round, else the last submit, else the end date, else the last update.

P02 then completes the project; its date = the completion date of its last task.
Shared work stays shared. Work never shared with the requester becomes internal by P07c, as before.
A project with a change still open in the old D-Map is NOT touched (39 on the dump).

## Logs
For each fixed task: one `migration_issues` row ("Data fix P08 ...") and one `status_history` row
(transition `legacy_data_fix`, source `migration`, metadata `{"fix":"P08"}`). The project gets its P02 rows.
The part 09 summary has `p08_review_pending_tasks_completed`.

## Test on the 2 Dec dump (memory DB, the live DB was not touched)
- P08: 418 tasks; P02: 347 projects completed (before: 0).
- WR-LEG-1770: COMPLETED on 2026-07-03 (its task end date).
- Open project with all tasks done: 0. All count diffs 0, 7/7 checks OK.
- Excel after migration: `storage/reports/old-dmap-after-migration_2026-12-02-dump.xlsx`
  (new sheets "Auto-completed (review pending)" and "All data fixes").

## To do (user)
Run the legacy migration again (`npm run migrate:legacy`, then `-- --apply`). The old D-Map database is only read.
