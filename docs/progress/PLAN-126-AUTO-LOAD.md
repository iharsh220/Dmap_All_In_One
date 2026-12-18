# Item 126: lists load more on scroll (version 0.89.0)

**Asked (2026-12-18):** on the phone the cards show 1–10 and you must press Next. Load the rest by itself while scrolling. Then: "desktop par bhi auto load rakho, same hi rakhna hai".

## What changed
- `frontend/components/list.js` (`itemList`, used by every app list: Home, My work, Requests, Projects, tasks, changes):
  - Prev / Next pager removed, on every screen size.
  - The first page loads as before (Home 10, other lists 25).
  - Below the list there is a marker. When it comes within 400 px of the screen, the next page is loaded (`offset = items shown so far`) and added to both the table and the cards.
  - While loading: spinner + "X of Y · loading more…". At the end: "All N shown". On an error: "Could not load more." + **Try again**.
  - If the screen is still not full after a page, the next page loads straight away.
  - A filter, search or tab change starts again from the top.
  - Pin / Unpin only flips the button (a reload would throw a long list back to the top). The pinned item moves up on the next load.
- `frontend/assets/css/app.css`: `.more-load` style.

## Not changed
- Backend and API (same `limit` / `offset`).
- Dashboard (admin panel) tables: they keep their own page buttons.
- Migration: no data change, so old (migrated) data works the same.

## Checks
- Syntax check of `list.js`.
- API tests (see CHANGELOG). Screen checks are done by the user.
