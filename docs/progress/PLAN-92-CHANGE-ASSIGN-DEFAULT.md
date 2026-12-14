# PLAN-92: Assign changes, the last person is selected by default

Status: ✅ DONE v0.60.0 (2026-12-14). Default: the last person is selected even if on leave today (the On leave tag shows); only for Assign change.

## What the user asked
When the manager opens "Assign change" (picker "Give the changes to"):
- The person who did the **last** work on this task is **already selected**.
  - First change: the artist who did the task.
  - Next change: the artist who did the last change (if the last change went to someone else, that person is selected now).
- The manager can still pick someone else; the default only saves a click and shows who worked on it.

## Today (v0.57.0)
- `frontend/components/actions.js` `peoplePicker()`: people who worked on the task get the tag "Worked on this task", and the hint says "First done by ...". **Nothing is selected**, `chosen = null`.
- `task.service.assignees()` returns `worked_on` / `has_it_now` but not who was the last one.

## How (draft)
- Backend: `assignees()` (with taskId) adds `is_last` = the `assignee_user_id` of the latest `task_assignments` row of the task (`ORDER BY id DESC LIMIT 1`, the same query the assign action already uses as `prev`).
- Frontend: for `assign_change`, the radio of `is_last` is checked and `chosen` is set to it; a tag "Last worked" is shown; the list puts that person first.
- If the last person is now inactive / left the team / not in the list: nothing selected, hint as today.
- If the last person is on leave today: still selected, but the "On leave today" tag stays visible (open question 1).
- Not for "reassign" (moving the task away from the current person) and not for the first "assign".
- Tests: task done by A → change 1 picker has A selected; change 1 given to B → change 2 picker has B selected; A inactive → nothing selected.
- Chrome check at 1366 + 390.

## Open questions (ask Monday)
1. If the last person is on leave today, still select them, or select nobody?
2. Same default for the first "Assign" of a task that came back after a transfer?

## Log
- 2026-12-11: listed from the user's request.
