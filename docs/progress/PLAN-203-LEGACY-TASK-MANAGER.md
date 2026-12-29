# PLAN-203: Old D-Map tasks: the right task manager

Written for: the D-Map team.

## Problem (user, 2026-12-28)
- TSK-LEG-3719 (project WR-LEG-1519, Video team). The work was done by the Content team.
- The Content manager got "You do not have permission: review.manager_decide" (4 SCOPE_VIOLATION rows in `security_events`).
- User rule: "project and task manager both can approve".

## Cause
- The old D-Map had no team on a task. The migration gave every `TSK-LEG-` task the project's team.
- So the real task team (the team that did the work) had no rights.

## What was built
- Only for old `TSK-LEG-` tasks whose team is still the project's team, and that were never given away or given back.
- The manager saved on the task (`tasks.responsible_manager_id`) manages it and opens it from the project.
- Else: the team of the latest artist (pending, accepted or completed; exactly one active creative team) is the task's team. Its manager manages the task: assign, hold, check, approve, edit.
- Assign, task types and edit use that team.
- A manager doing the work gets no manager rights from their own assignment (no self-approval).
- If the team is not clear: the old rules.
- New tasks and the project manager: no change.

## Files
- `backend/src/services/rbac.service.js`: `legacyDivision`, `matchingGrant`, `visibleTaskSql`.
- `backend/src/services/workRequest.service.js`: `taskScope` adds `legacyTask`, `responsible_manager_id`.
- `backend/src/services/task.service.js`: assign / task types / assignees / edit use the legacy team.
- `docs/RBAC.md`: "Imported tasks".

## Database / migration
- No DB change, no patch. Uses the migrated `responsible_manager_id` and `task_assignments`.

## Logs
- Every check and denial is logged as before (grant used, `security_events`).

## Tests
- API: 1762 passed, 0 failed (new: new task keeps its checks; saved task manager manages + opens; latest artist's manager manages + saves).
