# Item 123: the Super Admin corrects any data directly, tracked (v0.86.0)

Asked by the user on 2026-12-18: the admin must be able to fix everything, because migrated data can have many problems. Every correction must be tracked: who, what, when and why. No database schema change, no patch.

## What the admin can do
A **Correct data** button is shown only to people with the `user.manage` permission (Super Admin):

| Page | Fields |
|---|---|
| Project | Status (any of the 9 project statuses), Needed by |
| Task (V1) | Status (any task status), Start date, End date, Deadline, Work pages |
| Change (V2+) | Status (Open … Resolved / Cancelled), Start date, End date, Deadline, Work pages |

Rules:
- This works on completed, cancelled and old (migrated) work too.
- A **reason** is required (at least 5 letters).
- The start date can never be after the end date.
- The status of a round follows the status you choose:
  - Completed / Resolved → the round is completed;
  - Cancelled / Rejected → the round is cancelled;
  - any other status → the round is open again.
- When a task becomes Completed or Cancelled, its active assignment and its open change are closed with it.
- After a task status change, the project follows its tasks. This is the same system step the app runs after every task change.
- No notification is sent.

API: `GET /api/admin/correct/:type/:id`, `PUT /api/admin/correct/:type/:id`. `type` is `project`, `task` or `change`; the id is the work request, task or change request id.

## Tracking (three places)
1. **Timeline**: a `status_history` row with transition `admin_correct`, shown as "Corrected by the admin by <name>". The reason line also lists the changes, for example `Work pages: 0 → 9`.
   - The requester (PMT) does not see these rows.
   - `metadata` holds the changes, the round (`revision_id`) and the new work pages.
2. **Audit log**: `TASK.UPDATED` or `WORK_REQUEST.UPDATED` with action `admin_correct`. It holds the person, their role, the time, the reason, the changed fields, and the before and after values. You can see it in Dashboard → Logs.
3. **`row_version`** goes up, so a page that was already open cannot save over the correction.

## Dashboard follows the correction
- **Work pages:** a correction wins over the count typed on submit. This applies to the Tasks, Changes, Main report, Raw data and Project cost grids and their Excel.
- **Start date:** a corrected start date wins over "the day the person really started".

## Data check
Two new checks were added (11 in total):
- "Submitted or completed work with 0 work pages";
- "Start date after the end date".

Their rows open the page that has the Correct data button. The help text of "Completed task without start or end date" now points to Correct data.

## Migration
Nothing changes in the migration. Old rows can be corrected like any other row; their numbers still show "Old D-Map". Corrections are made after the migration, so a later `--apply` would undo them. Make corrections only after the final migration.

## Tested
API tests for:
- access: only the Super Admin;
- a reason is required;
- start after end is refused;
- dates and work pages are saved on a completed task;
- the timeline row and the audit row hold the reason and the old → new values;
- the Dashboard shows the corrected pages and start date;
- a status change and its round, and changing it back;
- a change's work pages on the Dashboard;
- a project's Needed by date.

The test data is put back after the test. Result: 1304 passed, 0 failed.
