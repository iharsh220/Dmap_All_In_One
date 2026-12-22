# Item 149: Pinned tab on My work and Projects, right pin counts

Built in 0.105.0 (2026-12-22). No database change, no patch.

User request (2026-12-22, "important hai"):
1. "My work par pin kiya to My work ke pin me dikhna chahiye. Pin section gayab nahi hona chahiye. Projects me bhi do."
2. Correction of the first build (a "Pinned" box above the tabs): "aisa nahi chahiye tha. Tabs hai na All, Tasks, Changes, uske baju me Pin tab jisme pins wale dikhenge aur count dikhega."
3. "Pin karta hu uska count wrong dikhata hai, unpin par bhi count wrong dikhata hai."

## Changed
- **My work:** tabs All | Tasks | Changes | **Pinned (n)**. Pinned = every task and change I pinned (open and done), with the search. The Open / Done switch is hidden on this tab.
- **Projects:** tabs Projects | Tasks | Changes | **Pinned (n)**. Pinned = my pinned projects, then my pinned tasks and changes, each list with its own count. The search and filters work here too.
- The count is on the tab and is right after pin and unpin (the page reloads after a pin, item 148).
- **Home:** the "Pinned" box with all pins stays as it was.
- A pinned change on Home opens its own change page.

## Pin counts
- All pin counts now use the same rule: pins of work that is not deleted and that I can still see.
- The menu summary (`/me/summary` `pinned`) counted every pin row, also of deleted work or work I can no longer see. It now uses the same rule as the lists.
- New API test: after pin, after unpin and after all unpinned, the summary, `GET /pins` and the Pinned tabs give the same numbers.

## Files
`frontend/pages/myWork.js`, `frontend/pages/projects.js`, `frontend/components/list.js` (pin mark for the tab), `frontend/components/pinned.js` (Home box), `frontend/pages/home.js`, `backend/src/services/pin.service.js`, `tests/integration/api.test.js`.

## Tests
Lint clean. API tests: see `docs/CHANGELOG.md`. Not opened in a browser (user tests).
