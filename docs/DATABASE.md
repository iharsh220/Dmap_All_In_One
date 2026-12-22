# Database: `alembicdigilabs_Digi_dmap_revamp`

New, normalized, multi-tenant (SaaS) schema for DMap All-in-One. It was designed from scratch, not copied from the legacy schema. The legacy database `alembicdigilabs_Digi_dmap` is only read.

| | |
|---|---|
| Engine | MariaDB 11.4 (same as legacy). Also runs on MySQL 8.0.16+ |
| Charset | `utf8mb4` / `utf8mb4_unicode_ci`, InnoDB everywhere |
| Size | 86 tables, 6 views, 40 triggers, 1 stored procedure |
| Time | All timestamps are `DATETIME(3)` in **UTC**. The tenant's `timezone` (Asia/Kolkata) is used only for display |
| Import file | `database/build/alembicdigilabs_Digi_dmap_revamp.sql` (320 KB, schema + seed data, no secrets) |

## 1. How to import

```bash
# 1. build the single file (already built; rebuild after editing any source file)
npm run db:build

# 2a. command line
mysql -u <admin_user> -p < database/build/alembicdigilabs_Digi_dmap_revamp.sql

# 2b. or phpMyAdmin -> Import -> choose the file -> Go
#     (the file creates the database itself; do not select a database first)

# 3. create your first admin (optional, before legacy users are migrated)
#    edit a COPY of database/seeders/900_bootstrap_admin.TEMPLATE.sql, then run it

# 4. least-privilege DB users (DBA)
#    edit a COPY of database/grants.TEMPLATE.sql (passwords at run time only)

# 5. check
mysql -u <user> -p alembicdigilabs_Digi_dmap_revamp < database/validation/001_schema_checks.sql
```

The file uses `DELIMITER` for triggers. The mysql CLI, phpMyAdmin, HeidiSQL and DBeaver support it. A plain Node driver does not: use the splitter in `tests/integration/database.test.js`.

## 2. Source layout

```
database/
  migrations/                     versioned schema, applied in order
    001_platform_tenants.sql      tenants, settings, feature flags, id sequences, migration ledger
    002_organization.sql          departments, divisions, locations, designations, job roles
    003_catalog.sql               request/project/task/change types + mappings, brief options, metrics, rate card
    004_identity_access.sql       users, field profiles, division members, roles, permissions, scoped grants, sessions, tokens
    005_workflow_core.sql         state machine, projects, work requests, tasks, revisions, change requests,
                                  assignments, submissions, reviews, status history, handovers
    006_collaboration.sql         comments (+versions), attachments, task feedback
    007_operations_modules.sql    imports, leaves, work reports, weekly reports, field activities, doctors, master-data requests
    008_notifications_jobs.sql    outbox, notifications, email deliveries, job runs, cron jobs
    009_audit_logging.sql         event catalog + all log tables + retention
    010_legacy_migration_support.sql  migration runs/steps, legacy id map, issue report
    011_integrity_triggers_procedures.sql  append-only/immutable triggers, stale-review guard, sp_purge_logs
    012_views.sql                 read helpers
  seeders/
    001_tenant_alembic.sql        tenant #1 + settings + modules
    002_roles_permissions.sql     9 system roles, 80 permissions, matrix
    003_audit_event_catalog.sql   183 event codes
    004_workflow_definitions.sql  26 states, 65 transitions
    005_master_data_alembic.sql   GENERATED from legacy dump (lookups, legacy ids kept)
    006_metrics_templates_jobs_retention.sql
    900_bootstrap_admin.TEMPLATE.sql   manual, not in build
  grants.TEMPLATE.sql             DB users, manual, not in build
  legacy-migration/generate-master-data-seed.js
  validation/001_schema_checks.sql
  build/alembicdigilabs_Digi_dmap_revamp.sql
```

## 3. Entity-relationship diagram (core)

```mermaid
erDiagram
  tenants ||--o{ users : has
  tenants ||--o{ divisions : has
  departments ||--o{ divisions : groups
  users ||--o{ user_role_scopes : "is granted"
  roles ||--o{ user_role_scopes : "granted as"
  roles ||--o{ role_permissions : has
  permissions ||--o{ role_permissions : in
  users ||--o{ division_members : "member of"
  divisions ||--o{ division_members : has

  divisions ||--o{ projects : owns
  projects |o--o{ work_requests : groups
  users ||--o{ work_requests : "raises (PMT)"
  divisions ||--o{ work_requests : "requester / handling division"
  work_requests ||--o{ work_request_managers : "managed by"
  work_requests ||--o{ work_request_deferrals : "deferred"
  work_requests ||--o{ tasks : contains

  tasks ||--|{ task_revisions : "R1 original, R2+ changes"
  task_revisions ||--o| change_requests : "opened by"
  task_revisions ||--o{ task_assignments : "worked by"
  task_revisions ||--o{ submissions : "hand-ins S1,S2"
  submissions ||--o{ review_decisions : "max 1 manager + 1 pmt"
  submissions ||--o{ submission_metrics : reports
  submissions ||--o{ attachments : files
  work_requests ||--o{ comments : thread
  comments ||--o{ comment_versions : "old bodies"
  tasks ||--o{ task_feedback : rated

  handovers ||--o{ handover_items : moves
  outbox_jobs ||--o{ notifications : delivers
  notifications ||--o{ notification_deliveries : attempts
```

Log tables (`audit_logs`, `auth_events`, `api_request_logs`, `data_access_logs`, `security_events`, `error_logs`, `client_events`, `job_runs`, `status_history`) have **no foreign keys on purpose**. They must outlive anything and stay cheap to insert. See [AUDIT_LOGGING.md](AUDIT_LOGGING.md).

## 4. Tables by module

| Module | Tables | Notes |
|---|---|---|
| Platform (SaaS) | `tenants`, `tenant_settings`, `tenant_features`, `id_sequences`, `schema_migrations` | Every business table has `tenant_id` |
| Organization | `departments`, `divisions`, `locations`, `designations`, `job_roles`, `designation_departments`, `designation_job_roles` | `divisions.division_kind` = creative / business / support |
| Catalog | `request_types`, `project_types`, `task_types`, `change_types`, `request_type_divisions`, `request_type_project_types`, `project_type_task_types`, `task_type_change_types`, `brief_options`, `work_mediums`, `metric_definitions`, `rate_cards` | Legacy ids preserved |
| Identity & access | `users`, `field_profiles`, `division_members`, `roles`, `permissions`, `role_permissions`, `user_role_scopes`, `user_sessions`, `user_tokens`, `password_history`, `idempotency_keys` | See [RBAC.md](RBAC.md) |
| Workflow | `workflow_states`, `workflow_transitions`, `projects`, `work_requests`, `work_request_managers`, `work_request_deferrals`, `tasks`, `task_dependencies`, `task_revisions`, `change_requests`, `change_request_types`, `task_assignments`, `submissions`, `submission_metrics`, `review_decisions`, `status_history`, `handovers`, `handover_items`, `task_templates`, `task_template_items` (item 78), `holidays` (item 88) | See [WORKFLOW.md](WORKFLOW.md) |
| Collaboration | `comments`, `comment_versions`, `attachments`, `task_feedback`, `feedback_asks` | `feedback_asks.asked_by` / `ask_note` = asked by hand (item 146). `access_covers.cover_type` `manager_away` with `starts_at` / `ends_at` (UTC) = manager Away (item 146, migration 029) |
| Operations | `data_imports`, `leaves`, `work_reports`, `weekly_reports`, `field_activities`, `doctors`, `master_data_requests` | Dashboard (item 36): weekly report state = `weekly_reports` row with `week_start` NULL; master data change requests = `master_data_requests` (status in capitals, the page shows lower case) |
| Notifications & jobs | `notification_templates`, `notification_preferences`, `outbox_jobs`, `notifications`, `notification_deliveries`, `job_runs`, `scheduled_jobs`, `scheduled_job_runs` | Outbox pattern |
| Logs & audit | `audit_event_types`, `audit_logs`, `auth_events`, `api_request_logs`, `data_access_logs`, `security_events`, `error_logs`, `client_events`, `log_retention_policies`, `log_purge_runs` | Append-only |
| Legacy migration | `migration_runs`, `migration_steps`, `legacy_id_mappings`, `migration_issues` | See [MIGRATION.md](MIGRATION.md) |

Views: `v_active_role_grants`, `v_effective_permissions`, `v_task_board`, `v_task_revision_timeline`, `v_work_request_activity`, `v_user_login_summary`. **Views do not filter by permission**; the API must add the caller's scope filter.

## 5. Cardinalities

| Relationship | Cardinality | Enforced by |
|---|---|---|
| work_request → tasks | 1 : N | FK |
| work_request → managers | 1 : N active (several managers per request) | `uq_wrm_active` on active rows only |
| task → revisions | 1 : N, revision_no unique per task | `uq_task_revisions`; R1 must be `original`, R2+ `change_request` (CHECK) |
| revision → change_request | 1 : 0..1 | `uq_change_requests_revision` |
| revision → submissions | 1 : N, submission_no unique per revision | `uq_submissions_no` |
| submission → review decisions | 1 : max 1 per stage (manager, pmt) | `uq_review_once_per_stage` |
| revision → active artist | one active row per artist per revision | `uq_task_assignments_active` |
| user → active grant | one active grant per (user, role, scope) | `uq_urs_active` |
| user → division membership | one active per (user, division) | `uq_division_members_active` |

"Active row only" uniqueness uses a STORED generated column (`active_key` = 1 when active, NULL otherwise). NULLs are not compared in a unique index, so any number of ended rows can exist next to one active row, and history is never deleted.

## 6. Conventions

- **Ids**: `INT UNSIGNED` for business rows, `BIGINT UNSIGNED` for high-volume rows (logs, submissions, attachments). Main entities also have `public_id CHAR(36)` (UUID) for URLs and APIs, so numeric ids are not guessable.
- **Readable numbers**: `request_no` (WR-2026-000123), `task_no`, `change_no` come from `id_sequences` (row locked with `SELECT ... FOR UPDATE` in the same transaction).
- **Soft delete**: `deleted_at` / `deleted_by`. Triggers refuse a hard `DELETE` on users, work requests, tasks, change requests, attachments, comments, grants, assignments and request managers.
- **Optimistic locking**: `row_version` on `work_requests`, `tasks`, `change_requests`. The API runs `UPDATE ... WHERE id = ? AND row_version = ?` and returns 409 when 0 rows change.
- **Output sharing (item 25)**: per file `attachments.shared_with_pmt` (+ `shared_with_pmt_at`, `shared_by`); link and artist note per manager approval `review_decisions.share_link` / `share_note` (NULL on old rows = shared). Submissions and decisions stay immutable. Live patch: `database/patches/2026-12-09_output_sharing.sql`.
- **Idempotency**: `idempotency_keys` (per user + `Idempotency-Key` header). `submissions` and `review_decisions` also store the key.
- **Historical identity**: actor ids (`requester_user_id`, `submitted_by`, `reviewer_user_id`, `actor_user_id` ...) are never rewritten. Who may act now (scope, responsibility) is stored separately.
- **Status columns** are ENUMs that match `workflow_states`. Allowed moves are rows in `workflow_transitions`.

## 7. Indexing strategy

1. **Scope first.** Lists are filtered by tenant + division, so composite indexes start with `(tenant_id, handling_division_id, status, ...)` or `(tenant_id, requester_division_id, status, ...)`. A new manager's "all history of my division" query is one index range scan.
2. **Queues.** `(responsible_manager_id, status)`, `(assignee_user_id, status)`, `(requester_user_id, status)` serve "my pending" dashboards.
3. **Timelines.** Every log table has `(entity..., occurred_at)` and `(actor, occurred_at)` indexes, and `correlation_id` to join all rows of one request.
4. **Search without Elasticsearch.** `FULLTEXT` indexes on `work_requests(title, brand, description)`, `tasks(title, description)`, `change_requests(reason, description)`, `comments(body)`, `projects(name, brand)`, `users(name, email)`, `doctors(name, speciality)`. Use `MATCH ... AGAINST (? IN BOOLEAN MODE)` and always combine with the scope filter.
5. **Workers.** `outbox_jobs(status, available_at, priority)` for picking jobs; `user_sessions(expires_at)` and `idempotency_keys(expires_at)` for cleanup.
6. **Pagination.** Keyset pagination (`WHERE (created_at, id) < (?, ?) ORDER BY created_at DESC, id DESC`) on the time-ordered indexes; offset pagination is fine for admin tables with filters.

## 8. Database-level guarantees (triggers)

| Guarantee | Tables |
|---|---|
| Append-only: UPDATE refused, DELETE only through `sp_purge_logs` | `audit_logs`, `auth_events`, `api_request_logs`, `data_access_logs`, `security_events`, `error_logs`, `client_events`, `job_runs`, `notification_deliveries`, `log_purge_runs` (never deleted) |
| Immutable (no UPDATE, no DELETE) | `status_history`, `review_decisions`, `submissions`, `comment_versions` |
| Soft delete only | `users`, `work_requests`, `tasks`, `change_requests`, `attachments`, `comments`, `user_role_scopes`, `task_assignments`, `work_request_managers` |
| Uploaded file identity cannot change | `attachments` (storage key, checksum, name, owner) |
| Comment edit keeps the old body | `comments` + `comment_versions` |
| Review only the **current** submission, in the right stage, PMT only after manager approval | `review_decisions` (BEFORE INSERT) |
| Reason is mandatory for reject / changes requested / change requests | CHECK constraints |

These triggers are a safety net. The API still validates everything first, so users get clear messages.
