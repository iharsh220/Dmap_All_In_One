# Item 102: artists see the projects of their tasks (DONE v0.75.0, 2026-12-15)

User (2026-12-15): "artist logo ko bhi projects dikhne chahiye jiske task usko assinged hai, unko task sare dikhenge but click vo hi karenge jo unke honge dusro ke task nai click kar sakenge".

## Before
- Projects list: an artist saw EVERY project of their division (division grant), with or without a task of theirs.
- A project of another division (cross-division assignment, item 57 / legacy) did not open (403).
- Project page: other people's tasks were links that ended in a 403 page; the Output tab listed other tasks' files that did not download.

## Now
- Projects list / search / pins / dashboard counts / brand list: only projects with a task the artist is / was assigned to, in any division (`rbac.scopeFilter`, `work_request.view` + ARTIST).
- Project page (`GET /work-requests/:id`, `/activity`), its comments and files: open when the artist has a task in it, also across divisions (`rbac.authorize` with `work_request_id`; before, a cross-division artist could not open the project files). Every task + change is listed; each has `can_open`; `artist_view: true`.
- UI: other people's tasks / changes are greyed, not clickable, with a "Not your task" chip; no review buttons on them.
- Task page of another person: still 403 (unchanged rule).
- Project files list: project files + own tasks' files only.
- Managers, leads, PMT, admin: unchanged (`can_open` always true).
- No DB change, no patch.

## Tests
- API: list only own projects (incl. other division), page lists all tasks with can_open, others 403, files filtered, activity opens, project without own task 403, artist without tasks sees 0 projects, manager unchanged.
- Results 2026-12-15: API 1086/1086, DB 52/52.
- Chrome (demo, artist Aarti, 1366 + 390): Requests shows only her 2 projects (of 6); project with 2 tasks: own task opens, manager's task greyed with "Not your task", click stays on the page; no errors.
