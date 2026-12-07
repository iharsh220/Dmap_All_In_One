# Dashboard API (phase 2f-2, 2026-12-07)

`GET /dashboard?from=YYYY-MM-DD&to=YYYY-MM-DD&divisionId=`

- Code: `backend/src/services/dashboard.service.js`.
- Legacy equivalent: `adminController.getOverviewData`.
- Needs `dashboard.view`.

## Scope (same rules as the lists)
- Work requests: `work_request.view`. PMT sees their requester division, a manager their handling division, the admin everything.
- Tasks: `task.view`, through the task's work request. Artists see only tasks they are or were assigned to.
- `people` (per-artist numbers): users with `task.assign` (managers, admins) see everyone in their scope. Everyone else sees only their own row.

## Window
- Default: the last 90 days up to today. At most 366 days.
- "created / completed / raised" count the items **in the window**.
- `open`, `overdue` and `unassigned` show the **current** state, whatever the window.

## Answer
| Key | Content |
|---|---|
| `workRequests` | `created`, `byStatus`, `open` (not DRAFT / closed), `overdue` (due date passed) |
| `tasks` | `created`, `byStatus`, `quantityCreated`, `open`, `overdue` (deadline passed), `unassigned`, `completed`, `quantityCompleted`, `onTimePercent` (completed on or before the deadline) |
| `changes` | `raised`, `byStatus` |
| `monthly` | per month in the window (max 12): requests, tasksCreated, tasksCompleted, changes |
| `byRequestType`, `byTaskType`, `byDivision` | top lists with count (and quantity for tasks) |
| `people` | per artist: openTasks, overdue, completed + quantity in the window (top 50) |

Every call writes `DATA.REPORT_VIEWED` (`resource_type = dashboard`) with the filters.

## Tests
`npm run test:api`: 8 dashboard checks, covering admin, artist, other-division manager, PMT, an old window, a window that is too long, and the division filter.
