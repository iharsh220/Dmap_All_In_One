# Item 187: "Only my projects" is the PMT's default

Written for: the D-Map team (developer). Status: BUILT 2026-12-28 (0.134.0). No patch (frontend only).

## Request (user, 2026-12-28)
"PMT ka requirement: My requests me sare unke division ka data dikh raha, unko khud ka dekhna rehta hai. By default only my
projects dikhe; task me, changes me same; My projects me bhi filter by default only my projects."

## What changed
- A PMT (requester) sees a "Whose projects" dropdown in the list toolbar: **Only my projects** (default) / **Everyone's projects**.
- Pages: My requests (`/work-requests`) and Projects (tabs Projects, Tasks, Changes).
- "Everyone's projects" shows the whole division, as before. The choice is kept in the URL (`?owner=all`), so reload / back keeps it.
- Not on Pinned: pins are already the person's own choice, so pinned lists and pinned counts ignore the owner filter.
- Other roles (manager, artist, admin): no change, no dropdown.

## How
- Backend unchanged: `owner=me` already filters `wr.requester_user_id = current user` (item 144) in
  `workRequest.service.js` and `task.service.js` (tasks + changes use `/tasks`).
- `frontend/assets/js/core/phase.js` `filterParams`: sends `owner=me` only when `state.owner === 'me'`.
- `frontend/pages/tasks.js` `toolbar`: the dropdown (PMT only, not when `state.noOwner`), shown even when other filters are hidden.
- `frontend/pages/projects.js`: PMT default `owner = 'me'`; `?owner=all` = everyone's; Pinned drops the owner.
- `frontend/pages/requests.js`: same default for the PMT; not used on the Pinned view.

## Logs
Read-only list filter; each list call is already in the request logs with its query (owner=me / no owner). No new events.

## Tests
Lint OK on the changed files. Frontend only; the backend filter is covered by the item 144 API tests. User tests in the browser.
