# PLAN-205: Old projects: a manager who has the task manages and approves it

Written for: the D-Map team.

## Problem (user, 2026-12-29)
- Old D-Map project: the project manager gave 2 tasks to a sister vertical. The sister vertical manager could not work with her own team's task.
- A manager who was doing the task herself could not approve it.
- New projects work.

## Cause
- 0.143.0 (old `TSK-LEG-` tasks) finds the task's real team from the person who has it now (latest assignment).
- It skipped that person when it was the acting manager herself, so she got no manager rights.
- When that person had roles in more than one team, it gave no team at all.

## Fix
- `rbac.legacyDivisions`: every active creative team of the person with the latest assignment, also the manager herself.
- `matchingGrant`: a MANAGER grant of any of those teams manages the task (assign, hold, check, approve, edit), as in the new flow.
- `legacyDivision(rec, t, userId)`: one team for the artist list and task types: the acting manager's own team among them, else the only one, else none (the old rules).
- `task.service`: assign, assignees, task types and edit pass the acting user.
- Self approval stays logged (`self_approved`), as in the new flow.

## Database / migration
- No DB change, no patch. Uses the migrated `task_assignments` and grants.

## Tests
- API: new check "205: legacy task the manager has herself: she manages it". Result: 1766 passed, 0 failed.
