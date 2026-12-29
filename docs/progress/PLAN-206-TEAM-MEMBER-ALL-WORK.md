# PLAN-206: My Team member page: all their work, with filters

Written for: the D-Map team.

## Asked (user, 2026-12-29)
- My Team -> a member shows only "Tasks running" and "Changes running". The manager wants all the person's projects, tasks and changes.
- The same UI and filters as the Projects page, for managers and users, and for the PMT (their team members).
- A copy button next to the member's email and phone.

## What was built
- `frontend/pages/teamMember.js`: header + numbers as before; below them tabs Projects / Tasks / Changes (PMT with the simple screens: Projects only), every status, search + status / second status / vertical / manager filters (the Projects page toolbar and lists).
- The person's work = projects they asked for (requester) or work / worked on (any assignment), and the tasks / changes of those.
- `GET /work-requests` and `GET /tasks`: `personId`.
- Email / phone: `contactLine` with a copy button (exported from `projectInfo.js`).

## Rights and logs
- The lists use the viewer's own rights (scope filter), so nobody sees more than before. Lists and opens are logged as before. The member page itself still checks the shared team and logs `DATA.USER_VIEWED`.

## Database / migration
- No DB change, no patch.

## Tests
- API: new check "206: personId". Result: 1767 passed, 0 failed.
