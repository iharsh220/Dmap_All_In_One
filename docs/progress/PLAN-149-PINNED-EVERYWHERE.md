# Item 149: pinned work on My work and Projects

Built in 0.105.0 (2026-12-22). No database change, no patch.

User request (2026-12-22, "important hai"): "My work par pin kiya to My work ke pin me dikhna chahiye. Pin section gayab nahi hona chahiye. Projects me bhi do."

## Found
Only Home had a "Pinned" box. My work and Projects (made in item 120) had a pin button on each row but no box with the pinned work.

## Changed
- One "Pinned (n)" box for Home, My work and Projects (`frontend/components/pinned.js`).
- **Home:** all my pins (projects, tasks, changes), as before.
- **My work:** my pinned tasks and changes on top. The tab chooses: All = both, Tasks = tasks, Changes = changes.
- **Projects:** the pins of the open tab on top: Projects tab = pinned projects, Tasks tab = pinned tasks, Changes tab = pinned changes.
- A pinned change opens its own change page (before: the task page). Change or task is decided by the version (V2 and up = change).
- After pin / unpin the page reloads (item 148), so the box follows at once. The box is hidden when nothing of that kind is pinned.
- API `GET /pins`: tasks also return `current_revision_no` and `change_public_id`.

## Tests
Lint clean. API tests: see `docs/CHANGELOG.md`. Not opened in a browser (user tests).
