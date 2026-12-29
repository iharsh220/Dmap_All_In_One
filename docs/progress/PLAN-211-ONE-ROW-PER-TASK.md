# PLAN-211: A task with two people at once is listed once

Written for: the D-Map team.

## Problem (user, 2026-12-29)
- Video team, TSK-LEG-4029 "Video Animtation - Geripod-D Patient Education Video" showed twice in a task list: once with Prashant Khade, once with Mohan Patil.

## Cause
- The old D-Map allowed several people on one task. The migration (`03_tasks.sql`) keeps one assignment row per person, all PENDING / ACCEPTED.
- `task.service.list` joined every active assignment, so one task gave one row per person.

## Fix
- The list joins only the latest active assignment (one row per task).
- `assignee_name` = every active person, comma separated. For the requester side the old rule stays (one name: "Creative team" or a manager).
- The project page already picked one assignment.

## Not changed
- The data: both people keep their assignment. In the new app a task has one person at a time; the manager can reassign such a task to one person.

## Check on live (read only)
- See the query in the reply to the user (tasks with more than one active person).

## Tests
- API: new check "211". Result: 1771 passed, 0 failed.
