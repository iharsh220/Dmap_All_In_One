# PLAN-204: All assets everywhere, manager card order, Home tab, creative user filter, PMT name search

Written for: the D-Map team.

## Asked (user, 2026-12-29)
1. Project details on every page (project, task, change).
2. Assets: the project's and the changes' on every page, tagged Project / Change. Changes first (newest first), then the project's.
3. Manager: a new request / change -> Assets on top; work waiting for approval -> Output on top.
4. Home: back on Home -> the same tab (Requests / Tasks / Changes) as before.
5. Point 12: a task manager sees their team's tasks and pages, also from a sister vertical. Already built (items 202, 203).
6. Point 13: a "Creative user" filter on the Projects page for the creative manager.
7. Point 14: search by the PMT name and the project on Projects, Tasks, Changes and Pinned.

## Decisions (user answers)
- Assets: every asset on every task and change page, so nobody has to go to the project page.
- Order: on all 3 pages; Assets on top by default.
- Creative user filter: work the user does now or did before (any assignment).
- Search: PMT name + project name / number.

## What was built
- `attachment.service.list`: `?with=project_assets` also returns the change assets of every task. Rows carry `change_revision_no`, `change_task_title`, `change_task_no`. On the project page an artist also sees every change asset.
- `attachment.service.load`: a change asset is checked on the project for view / download.
- `assetsOutput.js`: one sort (changes newest first, then the project's); tag "Change N · task".
- `requestDetail.js`, `taskDetail.js`, `changeDetail.js`: Output above Assets for a manager when work waits for their check (MANAGER_REVIEW and `review.manager_decide`).
- `changeDetail.js`: project details card.
- `home.js`: the tab is kept in `sessionStorage` (`dmap.home.tab`).
- `workRequest.service.filterOptions`: `members` = active creative users of the divisions where I am manager / lead / head (division or department grant).
- `/work-requests` and `/tasks`: `memberId` (any assignment); `q` also matches the requester's name and, for projects, the project number and title.
- `tasks.js` toolbar: "Creative user" select. `phase.js` `filterParams` sends `memberId`. Pinned uses the same search and filters.

## Database / migration
- No DB change, no patch. Uses `task_assignments`, `change_requests`, `users` as migrated.

## Logs
- Views, downloads and denials are logged as before.

## Tests
- API: 1765 passed, 0 failed. 3 new checks: change asset on the task page + download; PMT name search; creative user filter.
