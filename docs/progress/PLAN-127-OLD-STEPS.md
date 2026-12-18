# Item 127: old D-Map steps in the Dashboard (version 0.90.0)

**Asked (2026-12-18):** "admin panel par project, task and changes ka sara data migration nahi hua, null aa raha. Jo bhi history me ya kahi par bhi milta hai, migration me vo bhi chahiye."

## What was wrong
Checked on the 2 Dec dump (local throwaway MySQL, migration `--apply`, then the Dashboard grids for every old row):
- The old history (from 2026-07) was migrated only as `legacy_<action>` rows, and only when the status changed. The Dashboard reads the new app's step codes (`accept`, `artist_accept`, `submit`, `manager_approve`, `pmt_approve`, ...). So every old task / change had **no** step times, TATs, change counters, "completed by".
- Old change steps were saved on the change, not on its task (the new app keeps change steps on the task).
- Old work has no "Start" step, so the task / change / project start date was empty.
- Old review reminder emails had another event code (`REMINDER.PMT_REVIEW_PENDING`), so the reminder counters were 0.

## What changed
**Migration** (works for the real run tonight; `--apply` reloads everything):
- `07_history.sql`:
  - each legacy work step gets the new step code, also when the status did not change:

    | Legacy step | New step code |
    |---|---|
    | project created | `create` |
    | manager accepted | `accept` |
    | completed / auto completed | `complete` / `auto_complete` |
    | cancelled | `cancel` |
    | deferred | `defer` |
    | moved to another vertical | `transfer` |
    | work started | `start` |
    | task created / assigned | `create_assign` / `assign` |
    | accepted (artist) | `artist_accept` |
    | submitted | `submit` |
    | manager approved / sent back | `manager_approve` / `manager_reject` |
    | PM approved | `pmt_approve` |
    | change asked | `pmt_request_changes` |
    | change accepted / given by the manager | `accept_change` / `assign_change` |

  - Change steps are written on their task. The round is found by time.
  - Kept as `legacy_<action>`: edits, deletes, restores, "shared for client review" (same moment as manager approved) and the V3+ "child change" row (the task row already has it, checked: 618 of 618).
  - Tasks and changes with no "approved" step get the legacy "shared with client" date as `manager_approve` (the old admin panel showed this date too).
  - The summary has a new `work_steps` count.
- `08_others.sql`: old review reminders use the new code `PMT.REVIEW_PENDING_REMINDER`.

**Dashboard** (`legacyAdmin/model.js`, `work.service.js`):
- Old rows without a Start step use the saved start date (task, change, project start). New work is unchanged.
- Reminder counters "to client" now count per change as well (Projects, Tasks, Changes).
- `timeline.js`: the verb "Completed automatically".

## Result on the 2 Dec dump (old completed rows, empty before → after)
- Tasks: accepted / submitted / manager response 100% → about 40%; shared with client 100% → 4%; start date 64% → 0%.
- Changes: step times 100% → about 35%; shared with client 100% → 1%.
- Projects: start date 58% → 0%; internal project TAT 100% → 2%; marked completed by 100% → 52%; client change counter 100% → 73%.
- Same as the legacy admin panel: accepted 1620 / 1622, submitted 1611 / 1611, start date 2719 / 2720. The manager response differs on about 40 tasks because the new rule also counts "sent back to fix" as a response.
- Still empty, because there is no source anywhere in the old D-Map: work from before 2026-07 has no history (698 tasks and 545 projects with no history rows). Metrics (options, words, concepts and so on) are migrated in full; their zeros are zeros in the old D-Map too.
- Migration fixes and checks: the same as before (P03 20, P02 1, P05 26 and so on).

## For the live database
The data already on live was loaded with the old rules. The real migration (`--apply`) reloads everything with the new rules: no patch needed.
