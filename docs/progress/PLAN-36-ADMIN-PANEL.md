# Item 36: Admin panel (exact legacy copy, D-033)

Started 2026-12-09. Rule: the admin panel looks and works **exactly** like the legacy one. Only the data comes from the new DB / API.

## What the legacy panel is (read-only study, 2026-12-09)
- UI: `Dmap_Backend/public/` (about 7,000 lines).
  - `admin-app.js` (2,053 lines): shell (sidebar + top bar), data grid (KPIs, status bar, filters, chips, column picker, sort, paging, detail drawer, export), modals, charts.
  - `dmap-theme.css` (764 lines).
  - Pages: login, overview, powerbi, whats-new, clients, admin (= projectsdetails), taskdetails, issuedetails, workrequesttasks (Raw data), work-report, leaves, reports (weekly report: client / init / extra / settings tabs), master-data, feedback, master-card (rate card), tokens + token-*.
- URLs: pages at `<api>/datatable/admin/<page>`. Data at `<api>/datatable/admin/<page>/data`. `admin-app.js` finds the API base from the `/datatable/admin/` part of the URL.
- Backend: `routes/adminRoutes.js` (90 routes), `controller/adminController.js` (7,957 lines), plus `workReportController`, `weeklyReportController`, `masterDataController`, `adminLinkedController`.
- Access (legacy): jobRole 1 = Super Admin (everything); 2 / 3 = CM / CL (edit work grids, master data of own department); Digilabs CM / CL also see the weekly report; everyone else view-only, some pages admin-only (Raw data, Feedback, Rate card).
- Login data: localStorage `accessToken`, `userData` with `jobRole.id` and `department.department_name`. The new app already writes `accessToken` + `userData.jobRole.id` (session.js). **Add `department` there.**

## Approach
1. Copy the legacy `public/` files into `frontend/admin/` **unchanged**. Only small marked adapter edits allowed (each one listed below).
2. Serve them at `<app>/api/datatable/admin/<page>` like legacy, so `admin-app.js` works as is.
3. New backend module `routes/legacyAdmin.routes.js` + `services/legacyAdmin/*.service.js`: the same endpoints and the same JSON shape (`data`, `recordsTotal`, `recordsFiltered`, `summary`), read from the new DB. Scope + permissions from the new RBAC; every view / export / edit / delete logged.
4. Columns that have no source in the new DB are listed in the "Gaps" section and asked from the user, not invented.

## Phases
| # | Phase | State |
|---|---|---|
| A | Serve UI files + login + shell + `filter-options` + `whats-new` | ✅ 2026-12-09 |
| B | Overview (`overview/data`) | ✅ 2026-12-09 |
| C | Work grids: clients, projects, tasks, changes, raw data (+ linked drawer, edit, delete, cancel) | ✅ 2026-12-09 |
| D | Leaves page (data, KPIs, add / edit / delete, upload, export) | ✅ 2026-12-09 (`legacyAdmin/leaves.service.js`; upload = 422, no import in new app) |
| E | Daily work report page | ✅ 2026-12-10 (`workReport.service.js` + legacy `workReportPivot.js`) |
| F | Master data page (+ requests / alerts) | ✅ 2026-12-10 (`master.service.js`, requests in `master_data_requests`) |
| G | Weekly report (reports.html) | ✅ 2026-12-10 (`weeklyReport/`, state in `weekly_reports` week_start NULL, legacy pptx template) |
| H | Feedback, Rate card (master-card), Power BI, tokens | ✅ 2026-12-10 (`manage.service.js`; Power BI = static embed; token pages not wired, empty in legacy too) |
| I | Tests, Chrome checks 1366 + 390 side by side with legacy, docs | ✅ 2026-12-10 (API tests in "-- dashboard" section; Chrome scripts admin36 / leaves36 / wr36 / master36 / weekly36 / manage36, no page errors) |

## Link in the app (user 2026-12-09)
- Side menu "Dashboard" (renamed from "Admin dashboard", user 2026-12-09) + avatar menu item for admin, manager, creative team -> `/admin` -> opens `<api>/datatable/admin/overview`.
- PMT: same item with a "Soon" tag -> `/admin` shows "Coming soon"; the data API answers 403; opening an admin URL directly sends PMT back to `/admin`.

## Adapter edits to legacy files (frontend/admin/admin-app.js, marked [DMAP-NEW n])
1. `APP` = the new app base (API base minus `api/`).
2. Sign in / out through the new app (`login?next=/admin`; sign out calls `POST auth/logout`). `<api>/datatable/admin/login` redirects there.
3. Error text from the new API shape `{ error: { message } }`.
4. User menu "Back to D-Map".
5. PMT is sent to the app's "Coming soon" page.
6. "D-Map" back to the app: first sidebar item, brand logo (sub-title "Dashboard") and the top crumb; tab title "· D-Map Dashboard" (user 2026-12-09).
- The app writes `userData` (`jobRole.id` 1 admin / 2 manager / 3 lead / 0 others, `jobRole.role_title`, `department.department_name`, `pmt`) on every load (session.js). `/auth/me` returns `department`.

## Code
- `backend/src/routes/legacyAdmin.routes.js` (pages public with CSP hashes for the inline scripts; data behind sign-in, PMT 403).
- `backend/src/services/legacyAdmin/`: `common.service.js` (filter-options, what's new from docs/CHANGELOG.md, legacy role id), `legacyMap.js` (new states -> legacy codes), `overview.service.js`.
- Phases C-H: `legacyAdmin/` `work.service.js`, `actions.service.js`, `raw.service.js`, `leaves.service.js`, `workReport.service.js` + `workReportPivot.js`, `master.service.js`, `weeklyReport/` (engine, report, pptgen, index), `manage.service.js` (feedback + rate card). Template `backend/templates/weekly-report-template.pptx`. Weekly files under `<uploadDir>/../weekly-reports/<tenant>/<division>/`.
- DB: no new table. Patch `database/patches/2026-12-10_dashboard_events.sql` (2 event codes). Packages: exceljs, jszip, @xmldom/xmldom, image-size.
- `frontend/pages/adminPanel.js` (/admin), nav in `components/shell.js`.
- Chrome check: `scratchpad/demo/admin36.js` (mgr / art / pmt, 1366 + 390).

## Gaps (legacy columns with no new source)
- Change pages: the new DB keeps pages on the task (`tasks.quantity`), not per change, so "Change pages" = 0.
- What's new popup: not shown (the list on the page comes from docs/CHANGELOG.md).
- Master data request popup: `unseen` is always empty (the open-count badge works).
- Leaves bulk upload: 422 NOT_AVAILABLE (no leave import in the new app).
- Master delete: 422, D-Map keeps master rows (set inactive).
- Rate card import never creates divisions or task types; unknown names are skipped and listed.
- Weekly report rows come from tasks in the chosen week; an empty week gives an empty deck table.
- The reports page shows "Admins only" for a manager / lead on one legacy call; that text comes from the legacy page script.

## Next
- NEW 53: whole D-Map app in the Dashboard look (see PLAN-04c).
