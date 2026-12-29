# PLAN-209: My Team numbers open the matching list

Written for: the D-Map team.

## Asked (user, 2026-12-29)
- My Team shows numbers per person (tasks running and others). A click on a number should filter the list, so it is clear what that work is.

## What was built
- My Team table: each number of a member links to `/team/<person>?show=<number>`.
- Member page: the numbers on top are buttons; a click picks the right tab and filters the list; a "Showing: … ✕" chip (or a second click) shows everything again.
- `GET /tasks` with `personId` + `show`: the person has the task now (pending / accepted assignment) and
  - `tasks_running`: open, first round; `changes_running`: open, change round;
  - `in_review`: manager / requester review; `due_today`, `due_week`, `overdue`: the round deadline (India date), open.
- `GET /work-requests` with `personId` + `show`: `open_projects` (asked by them, sent, not closed), `waiting_projects` (sent back to them for details).
- The same rules as the numbers (`team.service.workload`), so number and list match.
- `typedTabs` got `select(id)`.

## Rights and logs
- Same lists, same visibility, same logs.

## Database / migration
- No DB change, no patch.

## Tests
- API: new check "209" (every number = its filtered list). Result: 1770 passed, 0 failed.

## Fix 0.147.1 (user 2026-12-29)
- The "✕" looked too plain. The chip is now a filter pill (`.show-pill`) with a round close button (`.show-pill-x`, x icon, hover and focus ring).
