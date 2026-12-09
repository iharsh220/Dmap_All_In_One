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
| A | Serve UI files + login + shell + `filter-options` + `whats-new` | ⏳ |
| B | Overview (`overview/data`) | ⏳ |
| C | Work grids: clients, projects, tasks, changes, raw data (+ linked drawer, edit, delete, cancel) | ⏳ |
| D | Leaves page (data, KPIs, add / edit / delete, upload, export) | ⏳ |
| E | Daily work report page | ⏳ |
| F | Master data page (+ requests / alerts) | ⏳ |
| G | Weekly report (reports.html) | ⏳ |
| H | Feedback, Rate card (master-card), Power BI, tokens | ⏳ |
| I | Tests, Chrome checks 1366 + 390 side by side with legacy, docs | ⏳ |

## Adapter edits to legacy files
(none yet)

## Gaps (legacy columns with no new source)
(filled while porting phase C)
