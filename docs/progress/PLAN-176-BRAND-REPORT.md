# Item 176: brand report on the Dashboard

Written for: the D-Map team (developer). Status: BUILT 2026-12-24 (0.126.0), no database change, no patch.

## Request (user, 2026-12-24)
Idea C of the management list: a brand-wise report. Decisions:
- a new page under Reports ("Brand report")
- columns: projects / tasks / changes, on time % and late, change rounds (feedback not wanted)
- Super Admin sees everything, a manager / Creative Lead their team (as the other Dashboard reports)
- filter by the COMPLETED date

## Rules
- A row = one round of work that is done: a new task (V1) or a change (V2, V3 ...) with an end date that is not cancelled.
  Completed date = the round's end date (`task_revisions.end_date`, for V1 also `tasks.end_date`).
- Deadline = the round's deadline (V1: also `tasks.deadline`). On time = end date on or before the deadline; Late = after it
  (days late = calendar days); No deadline = not counted in the on time %.
- Changes per task = for the done new tasks of the brand: changes asked on them so far (not cancelled), on average.
- Projects = different projects that have done work in the rows.
- Brand = the project's brand; "Pfizer" and "pfizer " are one brand (first spelling is shown); empty = "No brand".
- Every filter of the page (End Date, brand, on time, division, type, FY, search) also changes the brand table.

## Built
- `backend/src/services/legacyAdmin/brandReport.service.js` (data + Excel), routes `GET /datatable/admin/brand-report/data` and
  `/export`, page `frontend/admin/brand-report.html`, menu Reports > Brand report (managers, leads, admin).
- Page: "By brand" table on top (click a brand = search the list for it; Download Excel), cards (On time %, Late, Brands,
  Done work), the list of done work below with filters (End Date first).
- Excel: sheet "By brand" + sheet "Work" (every done task / change), same filters as the page.
- Logs: DATA.REPORT_VIEWED (open / filter), DATA.REPORT_EXPORTED (Excel, resource brand_report).

## Tests
- API: item 176 block (late rule, sums, changes per task, End Date filter, manager scope, artist 403, Excel + log).
