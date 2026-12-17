# Item 112: change status follows hold and cancel (2026-12-17)

## Ask
"When a change is cancelled or put on hold, the change's status must show it. The task must also show what happened to its latest change."

## Rule (backend/src/utils/phase.js `changePhase`)
1. Change cancelled or rejected -> **Cancelled**.
2. The change the task is on now -> the task's status (task on hold -> **On hold**, task cancelled -> **Cancelled**, review -> Under review ...).
3. An older change -> Completed (or its own step word).

## Where it shows
- Task page: under the status line, "Latest change: Change N · <status>" (link to the change; reason when cancelled).
- Task page, "Changes on this task" list, and the orange change box: the same words.
- Change page: its own status badge (old and latest change).
- Dashboard "changes" page already followed the task (item 107), so nothing changed there.

## Database and migration
No table or patch. The status is worked out from the rows that exist, so old and migrated changes show the same way.

## Files
- backend/src/utils/phase.js, backend/src/services/task.service.js (`changes[].phase`, `latest_change`)
- frontend/pages/taskDetail.js, frontend/pages/changeDetail.js, frontend/assets/css/app.css
- tests/integration/api.test.js (4 checks "112:")

## Tests
API: 1265 passed, 0 failed (E2E is run by the user).
