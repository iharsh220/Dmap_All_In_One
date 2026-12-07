# Plan: 2f-2 Reports (written 2026-12-07, before coding)

Read-only research of legacy `Dmap_Backend`. Start the next session from here.

## Legacy inventory
| Legacy part | Code | Size | What it does |
|---|---|---|---|
| Daily work report | `controller/workReportController.js` + `services/workReportPivot.js` | 499 + 426 lines | CRUD grid (own; manager: team; Super Admin: all), options, Excel / CSV export, Super Admin "pivot" Excel (real PivotTables via exceljs + jszip), history table `work_report_history` |
| Weekly report | `controller/weeklyReportController.js` + `services/weeklyReport/{engine,report,pptgen}.js` | 323 + 1001 lines | Per Digilabs division: saved state (projects / initiatives), highlight images (max 6), generate Excel + **PPT**, download. Super Admin: every Digilabs division; Creative Manager: own divisions |
| Overview dashboard | `adminController.getOverviewData` (line ~7690) | ? | Admin overview numbers (cached per user) |

### Legacy work report rules
- Every user adds, edits and deletes their own entries.
- A manager (Creative Manager / Lead) does the same for the team (`?view=team`).
- The Super Admin can do it for everyone.
- Work types are `Task`, `Changes` and `Operational`:
  - `Operational` uses a fixed task list: Meeting, MIS Report Creation, PPT Creation, R&D, Coordination (task_type_id NULL);
  - the Super Admin also has the vertical "Operational" (division_id NULL).
- Statuses: Completed, Upcoming, Ongoing.
- When a manager adds an entry for a member, it uses the **manager's** vertical and its task types.

## Schema gap found: ✅ FIXED 2026-12-07 (migration 007 + patch `database/patches/2026-12-07_work_reports_operational.sql`, DB tests 52/52)
New `work_reports` (migration 007) has `division_id NOT NULL` and `task_type_id NOT NULL` and no free-text task type. Legacy allows both NULL for **Operational** work.

Fix with a patch and migration:
- make `division_id` and `task_type_id` NULL-able;
- add `operational_task VARCHAR(100) NULL`, with a CHECK that exactly one of task_type_id / operational_task is set;
- `work_type ENUM('Task','Changes','Operational')`.

History goes to `audit_logs`. The catalog already has `WORK_REPORT.CREATED` / `UPDATED` / `DELETED`, and the permissions `work_report.view` / `create` / `manage` already exist. Next step: build the Work report API (1).

## Build order (estimates in % of one session)
1. **Work report API** ✅ DONE 2026-12-07 (API 361/361, docs/WORK_REPORTS.md). Postman `12 Work reports` ✅. History: (`services/workReport.service.js`, `routes/workReport.routes.js`, tests in api.test.js after the leaves tests; MANAGER/CREATIVE_LEAD got work_report.create + manage in seeder + patch). TODO: confirm tests green, then docs/WORK_REPORTS.md, CHANGELOG, Postman folder `12 Work reports`. Task types: any active tenant task type (legacy mapped per division via projects: simplified, note in docs). `/work-reports`
   - endpoints: options, own / team list, add / edit / delete, CSV + JSON export;
   - permissions: `work_report.view` / `work_report.create` (+ `work_report.manage`?);
   - events: WORK_REPORT.CREATED / UPDATED / DELETED and DATA.REPORT_*;
   - tests.
2. **Pivot Excel export** (~15%): port `workReportPivot.js` (needs `exceljs` + `jszip` in the new package.json). Could be deferred.
3. **Weekly report** (~1 session alone, PPT generation): state per division (`weekly_reports.state` JSON), images (reuse attachments), generate Excel / PPT. **Ask the user** whether the PPT is still needed or Excel is enough.
4. **Dashboard / overview** ✅ DONE 2026-12-07 (`GET /dashboard`, docs/DASHBOARD.md, API 369/369). Was: counts per status, overdue, per division, per artist (from tasks / work requests; scope-filtered).

## Open questions for the user
- Weekly report PPT: keep it (big port) or Excel only?
- Pivot Excel: needed at launch or later?
