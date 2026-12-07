# Leaves API (phase 2f, 2026-12-07)

Code:
- `backend/src/services/leave.service.js`;
- routes in `backend/src/routes/leave.routes.js`.

Decision: D-027.

## Model (same as legacy DMap)
A leave is a **record**. Nobody approves it. An employee, or their manager, records it, and everyone concerned gets an email.

Fields:
- `fromDate`, `toDate` (YYYY-MM-DD);
- `dayType`:
  - `Full day` and `WFH` may span days;
  - `Half day`, `Short Hours` and `Optional Leave` are one day (`toDate` = `fromDate`);
- `leaveType` (`Planned` / `Unplanned`);
- `informStatus` (`Inform` / `Not Inform`);
- `leaveReason` (the 15 legacy values: `GET /leaves/options`);
- `vertical` (default: the employee's division);
- `remark`;
- `checkerRemark` (admin only).

Rules:
- `days_count` is calculated, not typed. Saturdays and Sundays are not counted. Half day = 0.5. Other day types = 1 per working day.
- WFH: at most 2 calendar days. A leave spans at most 366 days.

## Who can do what
| Permission | Roles (default) | Gives |
|---|---|---|
| `leave.apply` (new) | MANAGER, CREATIVE_LEAD, ARTIST, AUDITOR, admins | list / add / edit / delete **own** leaves |
| `leave.view` | MANAGER, CREATIVE_LEAD, AUDITOR, admins | team view, KPIs, export: users who are members (`division_members`) of the divisions the grant covers; tenant scope = everyone |
| `leave.manage` | MANAGER, CREATIVE_LEAD (division), admins (tenant) | add / edit / delete leaves of those team members; tenant scope also sets `checkerRemark` |

- PMT, VIEWER and FIELD_USER have no leave access.
- The employee of a leave cannot be changed. To move a leave to someone else, delete it and add a new one.
- Leaves outside the actor's scope answer `404`, so it is not revealed that they exist.

## Endpoints
| Method | Path | Notes |
|---|---|---|
| GET | `/leaves/options` | Day types, leave types, reasons (for the form) |
| GET | `/leaves/users` | People the actor may record leaves for (dropdown) |
| GET | `/leaves` | `view=own` (default) or `view=team`. Filters: `from`, `to` (a leave overlapping the window counts), `userId`, `divisionId`, `dayType`, `leaveType`, `informStatus`, `leaveReason` (comma lists), `q` (name / email). `limit` ≤ 200, `offset`. |
| POST | `/leaves` | Body above, optional `userId` (team member). `201` with `days_count` and `email.cc` (how many CC). |
| GET | `/leaves/:id` | Leave + `history` (audit rows: before / after) + `emails` (notification status) |
| PATCH | `/leaves/:id` | Any field (+ optional `reason`). `409 NO_CHANGE` if nothing changes. No email. |
| DELETE | `/leaves/:id` | Soft delete, optional `reason` |
| GET | `/leaves/kpis` | Team scope: totals (leaves, days, people), by day type / leave type / informed / reason / vertical / month, top 10 people |
| GET | `/leaves/export?format=csv\|json` | Same filters, max 10 000 rows, headers `X-Export-Rows` / `X-Export-Truncated`. CSV with BOM; values starting with `= + - @` get a leading `'` so Excel never runs them as formulas. |

## Email "Leave applied" (on create only, like legacy)
- **To:** the employee, also when they recorded it themselves.
- **CC:** active MANAGER / CREATIVE_LEAD users holding a division grant on one of the employee's divisions, plus `LEAVE_CC_EMAIL` from `.env` (comma list).
- If the employee is a manager, lead or admin, the CC is only `LEAVE_CC_EMAIL`.
- Sent by the outbox worker as a normal notification: bell entry, `notification_deliveries` row and retry. `MAIL_DELIVERY_ENABLED` and `MAIL_ALLOWED_RECIPIENTS` apply to every address, CC included.
- Template `leave.applied`, subject `{{title}} - D-Map Leave`.

## Logged events
- `LEAVE.CREATED`, `LEAVE.UPDATED` and `LEAVE.DELETED` (audit_logs). Each row holds the before / after of the changed fields, the role used, the employee's division, `on_behalf` (recorded for someone else), and the reason.
- `DATA.REPORT_VIEWED` (team list and KPIs) and `DATA.REPORT_EXPORTED` (export), in `data_access_logs`, with the filters and the row count.
- Email: `NOTIFICATION.SENT` / `SKIPPED` / `FAILED` (masked To and CC).

## Not in this phase
- Excel import of leaves (legacy upload): it will be part of the legacy import tool (`data_imports`, `LEAVE.IMPORTED`).
- A leave balance / quota (legacy had none).

## Existing database
Run `database/patches/2026-12-07_leaves.sql` once in phpMyAdmin. It adds:
- the `Optional Leave` day type;
- the `leave.apply` permission;
- the role grants;
- the email subject.

## Tests
`npm run test:api`: 46 leave checks (338 in total).
