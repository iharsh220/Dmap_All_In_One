# Daily work report API (phase 2f-2, 2026-12-07)

Code:
- `backend/src/services/workReport.service.js`;
- routes in `backend/src/routes/workReport.routes.js`.

Legacy: `Dmap_Backend/controller/workReportController.js`.

## Model
One entry is one piece of work an employee did. Fields:
- `workName`, `quantity` (legacy "no of work / pages", 1–100 000);
- `startDate` / `endDate` (end defaults to start);
- `status`: `Completed` / `Ongoing` / `Upcoming`;
- `remark`;
- `workType`, which decides the task field:
  - `Task` or `Changes`: needs a `taskTypeId` (an active task type);
  - `Operational`: needs an `operationalTask`, one of Meeting, MIS Report Creation, PPT Creation, R&D, Coordination.

**Vertical (division):**
- By default it is the employee's primary division. The employee must be a member of the division that is sent.
- A tenant-wide admin can also use the **"Operational" vertical**: `divisionId: null`.
- After saving, the vertical and the employee cannot change.

## Who can do what
| Permission | Roles (default) | Gives |
|---|---|---|
| `work_report.create` | ARTIST, MANAGER, CREATIVE_LEAD, admins | own entries: list / add / edit / delete |
| `work_report.manage` | MANAGER, CREATIVE_LEAD (division), admins (tenant) | view + add / edit / delete entries of the members of their divisions; tenant scope: anyone + the Operational vertical |
| `work_report.view` at **tenant** scope | admins, AUDITOR | view / export everyone's entries |

Artists see only their own entries, like legacy. ARTIST also holds `work_report.view`, but only at division scope, and that does not show team entries. Entries outside the actor's scope answer `404`.

## Endpoints
| Method | Path | Notes |
|---|---|---|
| GET | `/work-reports/options` | Work types, operational tasks, statuses, own divisions, task types, people the actor can log for, `canUseOperationalVertical` |
| GET | `/work-reports` | `view=own` (default) / `team`. Filters: `from`, `to` (overlap), `userId`, `divisionId`, `taskTypeId`, `status`, `workType` (comma lists), `q`. `limit` ≤ 200, `offset`. |
| POST | `/work-reports` | Body above + optional `userId` (team member), `divisionId` |
| GET | `/work-reports/:id` | Entry + `history` (audit rows: before / after) |
| PATCH | `/work-reports/:id` | Any field except employee / vertical (+ optional `reason`). `409 NO_CHANGE` if nothing changes. |
| DELETE | `/work-reports/:id` | Soft delete, optional `reason` |
| GET | `/work-reports/export?format=csv\|json` | Same filters, max 10 000 rows. CSV is Excel-safe: BOM, and formulas are neutralised. |

## Logged events
- `WORK_REPORT.CREATED`, `UPDATED` and `DELETED` (before / after, role, division, `on_behalf`, reason).
- `DATA.REPORT_VIEWED` (team list) and `DATA.REPORT_EXPORTED`, with `resource_type` set to `work_report`.

## Differences from legacy (simplified)
- Task types: any active task type of the tenant. Legacy limited them per vertical through the request / project / task-type links. Can be added later if needed.
- The Super Admin "pivot" Excel (real PivotTables) is **not built yet**: plan step 2 in progress/PLAN-2f-2-REPORTS.md.

## Existing database
Run `database/patches/2026-12-07_work_reports_operational.sql`. It adds:
- the Operational columns;
- the `work_report.create` / `manage` grants for MANAGER / CREATIVE_LEAD.

The file is safe to run again: the ALTER is skipped when the column already exists.

## Tests
`npm run test:api`: 23 work report checks (361 in total).
