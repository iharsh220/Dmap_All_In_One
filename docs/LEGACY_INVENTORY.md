# Legacy inventory (read-only analysis)

Inspected on 2026-12-04 without changing anything:

- `Dmap_Database/alembicdigilabs_Digi_dmap_2nd_dec_2026.sql`: phpMyAdmin dump, MariaDB 11.4.14, 143 MB, **48 tables, no foreign keys**.
- `Dmap_Backend/`: Express + Sequelize (CommonJS), BullMQ, Redis, Elasticsearch, Socket.IO, JWE tokens, admin HTML in `public/`.
- `Dmap_Frontend/`: Vite app (user-facing).
- `Dmap_Revamp/`: an earlier revamp attempt. It was looked at for reference only; nothing is reused from it.

## 1. Legacy tables by area

| Area | Tables (rows ≈ next AUTO_INCREMENT) |
|---|---|
| Organization | `department` (9), `division` (42), `location` (3), `designation` (23), `job_role` (22), `designation_departments` (71), `designation_jobroles` (71), `user_divisions` |
| People | `users`, `sales` (field force with its own login columns) |
| Catalog | `request_type` (6), `project_type` (32), `task_type` (102), `issue_register` (28 change types), `request_division_reference` (10), `project_request_reference` (64), `task_project_reference` (312), `change_issue_tasktype` (1492), `about_project` (10), `work_medium` (0), `master_card` + `master_card_history` (rate card) |
| Workflow | `work_requests`, `work_request_managers`, `work_request_deferrals`, `work_request_documents`, `tasks`, `task_assignments`, `task_dependencies`, `task_documents`, `task_review_history`, `issue_assignments` (change requests V2..), `issue_assignment_types`, `issue_user_assignments`, `issue_documents` |
| History | `work_request_history`, `task_history`, `issue_history` (JSON before/after), `master_data_request_history`, `pm_review_reminder_history` |
| Other modules | `feedbacks`, `leaves` + `leave_history`, `work_reports`, `weekly_report_states`, `activity` (field activities), `doctors`, `master_data_requests` |

## 2. Findings that shaped the new design

| # | Legacy fact | Consequence in the new schema |
|---|---|---|
| 1 | No foreign keys anywhere | Every relation now has an FK; the migration reports orphans instead of copying them |
| 2 | Authorization = `job_role.id` lists in code (`checkRole([1,2,3])`) | Scoped RBAC tables; job role is only an HR title |
| 3 | `work_requests.project_id` actually points to `project_type` | Renamed to `project_type_id`; a real `projects` table is new and optional |
| 4 | `request_division_reference` = which creative division handles a request type | `request_type_divisions`; used to set `work_requests.handling_division_id` |
| 5 | Review state split across `status`, `review`, `review_stage`; documents carry their own `review` flag | One status per entity + immutable `review_decisions` per submission |
| 6 | Submissions overwrite task columns (`comments`, 15 metric columns) | `submissions` (immutable, numbered) + `submission_metrics` |
| 7 | Change requests (`issue_assignments`) duplicate all task columns and have their own assignees/documents | `change_requests` + a new `task_revisions` row of the **same** task |
| 8 | Three separate history tables with name/email snapshots | `status_history` + `audit_logs` with a common shape and scope anchors |
| 9 | No login, API, download, export, email-delivery or job logs | New log tables (see AUDIT_LOGGING.md) |
| 10 | `sales` is a second user table with its own password | Merged into `users` (`user_type = 'field'`) + `field_profiles` |
| 11 | Name copies stored next to ids (`master_card.division_name`, `work_reports.employee_name`) | Dropped; joined at read time |
| 12 | `leaves.day/month/year` derived columns | Dropped; derived from dates |
| 13 | Email status as free text on rows | `notifications` + `notification_deliveries` + outbox |
| 14 | Elasticsearch used for search | FULLTEXT indexes + scoped SQL (requirement 2) |
| 15 | DB timezone `+05:30` in the app layer; `TIMESTAMP` columns dumped as UTC | New schema stores UTC `DATETIME(3)`; the migration converts `DATETIME` legacy columns from IST |

## 3. Legacy workflow rules found in code (to preserve)

- Request routed to Creative Managers via `work_request_managers`; manager accepts or defers (`insufficient_details`, `incorrect_request_type`).
- Manager creates tasks and assigns creative users; delegation Manager → Manager → User exists.
- Artist accepts, the daily 00:01 job starts tasks whose `start_date <= today`.
- Manager reviews, shares with the requester (`intimate_client`), requester approves or raises a change (`issue_assignments`, V2, V3 ...).
- PM approve / reject allowed to the requester **or a colleague in the requester's division** (`canActAsRequester`).
- Status changes are guarded by current status (never backwards).
- PMT pending-review reminder 09:00 IST Mon-Sat, off in UAT, max one per requester per day.

## 4. Data quality seen while generating the master-data seed

- `change_issue_tasktype`: 1492 rows, **11 duplicate (task_type, change_type) pairs**. The new unique key keeps one copy each (1481 rows).
- `work_medium`: empty.
- All other lookup tables converted 1:1 with their original ids.
