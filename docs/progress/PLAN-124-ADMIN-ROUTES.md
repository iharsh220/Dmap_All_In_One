# Item 124: Dashboard (admin panel) pages at a clean address (v0.87.0)

Asked by the user on 2026-12-18: "the address has api in it, it does not look right on the frontend; make it proper, like D-Map". No database change, no patch.

## Before and after

| | Before | After |
|---|---|---|
| Page | `/digilabs/dmap/api/datatable/admin/overview` | `/digilabs/dmap/admin/overview` |
| Other pages | `…/api/datatable/admin/taskdetails` | `…/admin/taskdetails` (same page names) |
| Page script, theme, fonts | `…/api/datatable/admin/admin-app.js` … | `…/admin/admin-app.js` … (the old ones still work) |
| Data | `…/api/datatable/admin/<page>/data` | unchanged |
| Menu "Dashboard" in the app | opened the old address | opens `…/admin/overview` |

- Old page addresses answer **301** to the new one, with the query kept, so bookmarks and old links keep working. The `#…` part of a link (saved grid filters) stays in the browser and goes along.
- `admin-app.js` reads the app address from the page URL: pages are under `<app>/admin/`, data under `<app>/api/datatable/admin/`.
- Both `/digilabs/dmap/admin/<page>` and `/admin/<page>` are served, because cPanel may or may not strip the app path (the same as the app pages).
- `/admin` on its own is still the app route: it opens the Overview, and PMT users see "coming soon".
- The pages keep their own CSP with script hashes.

## Files
- `backend/src/routes/legacyAdmin.routes.js`: the new `site` router (pages, script, theme, fonts, zip helper, login) and the 301 from the old address.
- `backend/src/frontend.js`: mounts it at `<app>/admin`, before the static files.
- `frontend/admin/admin-app.js`: separate page and data addresses (`D.pageUrl`, `D.pagesBase`, `D.adminBase` = data).
- `frontend/pages/adminPanel.js`: the new address.

## Deploy
No `.env` change. After the deploy, restart the app and press Cmd+Shift+R.

## Tested
API tests:
- the old address answers 301 to the new one, with the query kept;
- the page opens at the new address with its CSP;
- the script is served next to the pages;
- an unknown page is not served as a Dashboard page.

The pages themselves were not opened in a browser; the user checks them.
