# PLAN-207: Artists open their team's projects from My Team (read only)

Written for: the D-Map team.

## Asked (user, 2026-12-29)
- Managers see all their team's projects. Artists should see their team's projects too.
- The artist opens the project and sees its details and who works on it. Tasks do not open. No actions.

## Decisions (user answers)
- Only from My Team. The Projects page lists and search stay as they are.
- On the page: Updates / Timeline, Output, Assets, Comments (read only).
- Output: only the file name. No preview, no download.

## What was built
- `workRequest.service.peekGrant`: an ARTIST division grant + the project is a team project (handling division = one of the user's creative divisions, or a creative member of those divisions is / was assigned to one of its tasks). Same rule as My Team -> Team projects.
- `authorizeView`: after "my own task", the team project opens with `artistOnly` (tasks stay closed) and `peek`. `get` returns `view_only: true`, `team_peek: true`.
- `collabAccess.resolve`: on the project level only, `attachment.view`, `attachment.download` and `comment.view` are allowed through `peekGrant`. Tasks, comment writing, uploads and sharing stay 403.
- `attachment.service.list`: for a peek viewer, every file of the project is listed. Task output has `name_only` and no `downloadPath`. No links, no share, no upload again.
- `team.service.projects`: `can_open` is true for an artist on every team project in the list.
- Frontend: `fileRow` shows "Name only" rows; `commentsPanel({ readOnly })`; project page banner "View only · your team's project".

## Rights and logs
- Opens are logged as before (`DATA.WORK_REQUEST_VIEWED`, grant via `team_peek`). Blocked tries answer 403 and are logged (`security_events`).

## Database / migration
- No DB change, no patch. Uses the migrated grants and `task_assignments`.

## Tests
- API: new check "207: team artist opens the team project read only". Result: 1768 passed, 0 failed. The old checks "artist with no task -> 403" and "item 135 some locked" now expect the read-only open.
