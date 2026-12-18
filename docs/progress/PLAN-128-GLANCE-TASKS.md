# Item 128: "Status at a glance": tasks without their changes (version 0.91.0)

**Asked (2026-12-18):** "admin panel Status at a glance me task me change ke value aa rahe hai, sirf task ka hi dikhana hai. Changes already alag hai to uske changes ke dikhane chahiye."

## What was wrong
The Tasks column counted each task by its current status. A task whose change (V2, V3, ...) was open was counted with the change's status (for example "In progress"), so the change was counted twice: under Tasks and under Changes.

## What changed
- `backend/src/services/legacyAdmin/overview.service.js`: the Tasks column = the task itself (V1), the same rule as the Tasks grid's Status column:
  - no change yet: the task's own status;
  - a change was asked: V1 is done, so the task counts as **Completed**, or **Cancelled** when the task was cancelled.
- The Changes column is unchanged: each change counts with its own status.
- The "Task pipeline" chart reads the same numbers, so it follows too.
- A number in the table still opens the Tasks list with that status, and the counts now match.

No database change, no patch. Old (migrated) data follows the same rule.

## Test
New API test: every row of the Tasks column = the count of that status in the Tasks grid, with at least one task that has a change.
