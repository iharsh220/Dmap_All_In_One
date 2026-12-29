# PLAN-208: Artist on a teammate's page: all their work

Written for: the D-Map team.

## Problem (user, 2026-12-29)
- A creative user (artist) opened a team member in My Team. The numbers said "Tasks running 18", but the Tasks tab said 0.

## Cause
- The tabs (0.145.0) use the normal lists with the viewer's own rights. An artist's lists hold only the artist's own tasks.

## Decision (user answer)
- Show everything of the teammate. Projects open read only. Tasks and changes are listed but locked (do not open), unless they are the artist's own.

## What was built
- `team.service.artistTeammate(user, personId)`: the viewer has an ARTIST division grant and shares a creative team with the person.
- `task.service.list`: with such a `personId`, the list also holds the teammate's tasks; each row has `can_open` (the viewer's normal right).
- `workRequest.service.list`: with such a `personId`, the list also holds the projects the teammate works / worked on. They open read only (item 207).
- `itemList`: a row with `can_open: false` is shown locked ("Not your task") and does not open (table and cards).

## Rights and logs
- Opening a task still answers 403 (logged). Projects open read only, logged as before.
- Without a teammate's `personId`, an artist's lists are as before.

## Database / migration
- No DB change, no patch.

## Tests
- API: new check "208". Result: 1769 passed, 0 failed.
