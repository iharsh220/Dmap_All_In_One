# Item 194: Whoever works on a task sees it, whatever their role

Written for: the D-Map team (developer). Status: BUILT 2026-12-28 (0.137.1). No patch (no database change).

## Problem (user, 2026-12-28)
Old D-Map work request 3134 (Graphic). Its manager gave task 3928 to Divya Raval of the Content team (sister vertical);
task 3929 went to Milind (Graphic). In the new D-Map Divya sees neither the project nor the task.
"project koi bhi manager ka ho, kaam jo karega unko project details and task access dikhna chahiye."

## Cause (checked with the user's read-only queries)
- Migration: the task came over with the project's team (Graphic) and Divya's assignments on all 3 rounds (round 3 ACCEPTED).
  The old D-Map does not store a task's team, only who it is assigned to, so this is right.
- Divya's role in the new D-Map: MANAGER of Content (no ARTIST role).
- The app rule "an assigned task opens in any division" (item 57) was only for the ARTIST role. A manager sees only her own team.
  So the migration data was fine; the access rule missed people of other roles doing the work.

## Fix (`backend/src/services/rbac.service.js`)
- A person of any role with a task assignment gets an extra grant "ARTIST through assignment" for the rights the ARTIST role has.
  `authorize` (task / project pages) and `scopeFilter` (lists) use it exactly like the artist rule: only tasks they are / were
  assigned to, and the projects of those tasks (only their own tasks open there).
- Their own role's rights (hold, assign, approve, ...) still need their own scope: on another team's task -> 403.
- `/auth/me` (`routes/auth.routes.js`): adds task.accept / decline / start / submit for such a person, so the work buttons show
  (the screen shows them only on tasks where they are the assignee).
- Works for old migrated tasks and new ones alike; the migration is not changed.

## Logs
Unchanged: every refusal SECURITY.SCOPE_VIOLATION / PERMISSION_DENIED; actions done by such a person are logged with role ARTIST.

## Tests
API: a manager of another team assigned to a task: before 403, after: task page, project page, task list and project list show it,
/auth/me has task.submit, "hold" (a manager decision) 403.
