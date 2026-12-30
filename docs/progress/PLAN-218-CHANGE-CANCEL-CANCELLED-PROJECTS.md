# PLAN-218: Cancel the change, not the project; no reminders for cancelled projects

Written for: the D-Map team (developers and the product owner).

Version 0.153.0, 2026-12-30. No new table or column. **Two data patches for the live database** (section 4).

## Why (reported on live, 2026-12-30)
1. **WR-LEG-2999 / TSK-LEG-3747 (Change 4).** The requester asked a change on a completed task. The project opened again by itself.
   16 seconds later the requester cancelled the **whole project**, only to drop that change. The project and the completed
   task became Cancelled, so the requester could not ask a change any more.
2. **WR-LEG-1536 and WR-LEG-1817.** Cancelled in the old D-Map on 2026-12-10, but their tasks TSK-LEG-1972 and TSK-LEG-2151
   were still "waiting for the requester". They showed on the requester's Home and reminder mails went out.

## Decisions (user, 2026-12-30)
| Point | Decision |
|---|---|
| WR-LEG-2999 | Back to Completed. Change 4 stays Cancelled. One "Old data fix" step in Updates. |
| Project open again only for a change | The requester sees only **Cancel this change**; **Cancel request** is hidden (and refused by the server). |
| Cancelled projects with open tasks | Code + data: such tasks are never "your turn" and get no reminder or mail; the 2 live tasks become Cancelled. |

## 1. "Cancel this change" instead of "Cancel request"
- A project is **open only for a change** when it is In progress (or Accepted), and every live task is Completed or has an open
  change asked **after completion** (`change_requests.origin = 'post_completion'`), with at least one such change.
- For the requester (PMT side) on such a project:
  - `GET /work-requests/:id` gives `change_only_reopen: true`; the page hides **Cancel request**.
  - `POST /work-requests/:id/transitions/cancel` is refused: **422 `CHANGE_ONLY_REOPEN`**, with a message that says to use
    "Cancel this change" or ask the creative manager. Nothing changes.
- The simple requester card of the task now has a **Cancel this change** button while the change is not started
  (Change asked / accepted / given / accepted by the artist). It opens the usual "Cancel this change?" window
  (`withdraw_change`): the task goes back to Completed with its real completion date, and the project completes again.
  If the artist already started, the button says to ask the creative manager.
- Managers keep **Cancel request**: cancelling a project stays their decision.

## 2. Tasks of a Cancelled / Rejected project are closed work
Old data could leave a task open under a cancelled project. Now such a task:
- is nobody's turn (`myTurn.task`): not in the Home count, not in "my turn" lists, not first in sorting;
- does not count in the 7-day answer window of the requester (`reviewWait.waits`);
- gets no job mail: requester review reminder, deadline alerts, accept / review reminders, hold alerts, weekly overdue for the
  artist, daily digest counts, escalations (`worker/jobs/alerts.js`, `LIVE_WR`).

## 3. Legacy migration (main migration data)
`database/legacy-migration/sql/09_data_fixes.sql` has a new step **P09** (runs last, so P07 / P08 give the same result as before):
an open task of a project that came from the old D-Map as Cancelled / Rejected becomes **CANCELLED** (reason = the project's),
its artist rows RELEASED, its open changes CANCELLED. One `migration_issues` row and one `status_history` row
(`legacy_data_fix`, `{"fix":"P09"}`) per task. Count in `migration_runs.summary.p09_cancelled_project_tasks_cancelled`.

## 4. Live patches (phpMyAdmin > Import, safe to run more than once)
Run them after deploying 0.153.0. Neither sends a mail or a bell, and neither turns off a database safety rule
(the tasks / projects tables only refuse DELETE; Updates rows are only added).

| File | What it does | CHECK (last result) |
|---|---|---|
| `database/patches/2026-12-30_cancelled_project_tasks.sql` | Every open task of a Cancelled / Rejected project -> Cancelled (artist released, open change cancelled, "Old data fix" step). On live: TSK-LEG-1972, TSK-LEG-2151. | `open_tasks_in_cancelled_projects = 0`, `fixed_steps = 2` |
| `database/patches/2026-12-30_restore_WR-LEG-2999.sql` | TSK-LEG-3747 and WR-LEG-2999 back to Completed (task on its last completed version, old completion dates, cancel date / reason cleared). Change 4 stays Cancelled. One "Old data fix" step each. | `task_status = COMPLETED`, `project_status = COMPLETED`, `change_4 = CANCELLED`, `fixed_steps = 2` |

**Applied on live 2026-12-30 (user confirmed): both CHECK rows as expected.**

## Files
- `backend/src/services/workRequest.service.js`: `changeOnlyReopen`, cancel refusal, `change_only_reopen` on the project page.
- `backend/src/services/myTurn.service.js`, `reviewWait.service.js`, `worker/jobs/alerts.js`: cancelled / rejected projects left out.
- `frontend/components/actions.js` (hide Cancel request, `cancelChange` exported), `frontend/pages/requestDetail.js` (button on the requester card).
- `database/legacy-migration/sql/09_data_fixes.sql` (P09), the 2 patches above.
- Tests: `tests/integration/api.test.js`, block "item 218".
