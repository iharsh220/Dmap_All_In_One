# PLAN-202: Managers see their team members' work in other teams

Written for: the D-Map team.

## Problem (user, 2026-12-28)
- Project 3198: TSK-LEG-3998 is done by a creative user (Vinisha); TSK-LEG-4001 by that user's creative manager. The project belongs to another team. The manager sees 3998 as "Not your task".
- My Team: the manager does not see the projects of other teams where their team works (sister vertical).

## Cause
- The manager reached this project only through their own assignment (item 194, artist rights), which opens only their own tasks.
- Division-scoped rights cover the project's / task's team, not the team of the person doing the work.

## Rule (RBAC)
A MANAGER / CREATIVE_LEAD / CREATIVE_HEAD with a division (or department) grant sees a task when a creative member of their team (ARTIST / CREATIVE_LEAD / MANAGER / CREATIVE_HEAD in that division) is or was assigned to it, in any division, and its project.
- Rights: task.view, work_request.view, attachment.view, comment.view, comment.view_internal, comment.create.
- The task page is view only, with the note "View only · your team member's work". Hold, assign, review and approve are refused (403); the task's own manager decides.
- On the project, they open their team's tasks and their own; other tasks stay "Not your task".
- Checked after "my own assignment", so a manager doing a task keeps its work buttons.

## Lists
- Projects / Tasks pages include that work.
- My Team: team projects include those projects; a member's page lists all their open tasks (any division).

## Files
- `backend/src/services/rbac.service.js` (TEAM_ROLES, TEAM_VIEW, memberSql, teamWork, openTaskIds; authorize + scopeFilter)
- `backend/src/services/workRequest.service.js` (open tasks on such a project), `task.service.js` (view_only, team_view)
- `backend/src/services/team.service.js` (team projects, member tasks)
- `frontend/pages/taskDetail.js` (banner)

## Data
No DB change, no patch. Old assignments come from the migration (`task_assignments`), so WR 3198 works after the update.

## Tests
- "202": before = 403; with a team member assigned: task (view only), project (task openable), Tasks / Projects lists, My Team; hold 403; comment 201; the person leaves the team (role revoked) = 403 again.
- Updated old tests: item 57 ("a manager of another division still cannot open it") now expects the manager of the artist's team to see it view only; the pin test uses a person with no link to the project.
