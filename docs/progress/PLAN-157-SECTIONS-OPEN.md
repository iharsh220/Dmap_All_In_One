# Item 157: project, task and change pages open with every section expanded

Built in 0.108.1 (2026-12-23). Frontend only, no database change, no patch.

User request (2026-12-23, list of suggestions, point 6): "The project page sections (such as timeline, details, etc) should be expanded with collapse option provided instead of keeping it closed."
Answers: always open on every page load ("Hamesha khule"; a closed card does not stay closed next time); on the project, task and change pages.

## Built
- `frontend/components/section.js`: every card (Details, Tracker, Comments, Client feedback, Files, Timeline, Deliveries, Dates, Linked work, Steps of this change) starts open.
- The arrow (or a tap on the card head) still closes / opens a card, and "Open all / Close all" still works, only for as long as the page is open.
- The old per-browser choice (`dmap.sec.*` in localStorage, item 100) is no longer read and is removed once.
- Comments: the box is open, so its comments count as read when the page opens (before: when the box was opened).

## Tests
Lint clean. No API change (API tests not needed for this item). Browser check by the user.
