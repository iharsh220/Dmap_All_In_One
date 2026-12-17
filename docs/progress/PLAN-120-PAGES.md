# Item 120: clear pages (Home, My work, Requests, Projects), type icons, My team tables (version 0.83.0)

Date: 2026-12-17. User suggestions 1–6, proposal agreed with these decisions:
- Home stays: what needs my attention (managers: their whole vertical).
- My work = only the tasks / changes given to me: Open and Done. Done = last 90 days; a search looks further back.
- The requester keeps "My requests". The Dashboard stays as it is.

No database change, no patch. Migrated data works as it is.

## Pages (one job each)

| Page | Job | Tabs / parts | Who |
|---|---|---|---|
| Home (`/`) | What needs my attention | Waiting for you (Requests / Tasks / Changes), On hold by you, pins | Everyone |
| My work (`/my-work`) | What is given to me | Open · Done; chips All / Tasks / Changes; search | Artist, Manager / Lead / Head |
| Requests (`/work-requests`) | What comes in | Acceptance pending · Accepted · All · Pinned. Status filters only on All | Manager side; the requester sees "My requests" |
| Projects (`/projects`) | Find anything | Projects · Tasks · Changes; search + status, second status, vertical, manager; columns Status + With | Everyone (own scope) |
| My team (`/team`) | How is my team | Scorecards (click = filter) + sortable tables: Members, Team projects | As before |

- Acceptance pending tab = Acceptance pending + More details needed. Accepted tab = Accepted, Upcoming, In progress, Under review, On hold.
- The old Tasks page is gone: `/tasks` (and old links like `/tasks?kind=change&view=turn`) open Projects › Tasks / Changes.
- Nav: Requester: Home · My requests · Projects · My team. Artist: Home · My work · Projects · My team. Manager / Lead / Head: Home · My work · Requests · Projects · My team. Admin: Home · Requests · Projects · My team. Profile moved to the avatar menu (it was there too) so the phone bar has at most 5 items. Dashboard unchanged.

## Type icons (point 3)
One mark everywhere: Project = folder (teal), Task = tick box (blue), Change = arrows (orange). Each has a text label for screen readers.
Used in: lists (title column and phone cards), Projects tabs, My work chips, Home pins and "On hold by you", page titles and breadcrumbs of project / task / change pages, My team projects table.

## API
- `GET /tasks?assigned=open|done` (My work), `GET /tasks?q=` (task title, task no., project no. or name; `%` and `_` are matched literally).
- `GET /team/projects` rows now carry `phase`, `phase_label`, `overdue`, `with`.

## Tests
API: 1293 passed, 0 failed (5 new "120:" checks: Open / Done, search, team projects).

## Files
`frontend/pages/projects.js` (new), `frontend/pages/myWork.js` (new), `requests.js`, `tasks.js` (helpers + redirect), `home.js`, `team.js`, `components/list.js` (`typeMark`, `withCell`), `components/shell.js`, `assets/js/main.js`, `assets/js/core/dom.js` (icons), `assets/css/app.css`; backend `task.service.js`, `team.service.js`.
