# Requirements and traceability

Source: `Dmap_ReGenrate/DMap_Master_Prompt.md` and `DMap_Revamp_Requirements.pdf` (same content, 10 sections; a copy of the PDF is in this folder). Additional instructions from the owner (2026-12-04):

- Build inside `Dmap_ReGenrate/` with the new folder structure.
- **Database first**, named `alembicdigilabs_Digi_dmap_revamp`, delivered as a file to import.
- **Logs for every event**.
- Build it like a **SaaS product**.
- Document each piece of work in its own `.md` file.

## Status per requirement section

| § | Requirement | Status | Where |
|---|---|---|---|
| 1 | Inspect legacy, inventory before changing | Done for database; backend/frontend inventory continues in later phases | LEGACY_INVENTORY.md |
| 2 | Same SQL dialect, new DB name, no Elasticsearch, indexed SQL search | Done (DB side): MariaDB, FULLTEXT indexes | DATABASE.md §7 |
| 2 | Express/Sequelize/Nodemailer/Redis, `/digilabs/dmap` + `/api` | Pending (backend phase); paths stored in tenant settings | |
| 3 | Explicit states/transitions, permissions, transactions, concurrency, idempotency, every transition recorded, no duplicate/stale approvals | Done (DB side): state tables, row_version, idempotency_keys, unique decision per stage, current-submission trigger, status_history | WORKFLOW.md |
| 3 | Keep task identity, separate revision/submission versions, never overwrite | Done: task_revisions, immutable submissions/decisions/comment versions | WORKFLOW.md §1 |
| 4 | Scoped RBAC, effective-dated, multiple managers/leads, configurable roles | Done: roles, permissions, user_role_scopes | RBAC.md |
| 4 | Separate access scope / responsibility / historical actor; audited handover; no orphaned work | Done (DB side): handovers, handover_items, validation query 10 | RBAC.md §5 |
| 5 | Normalized schema, FKs, unique constraints, timestamps, indexes; ERD, cardinalities, status rules, indexing | Done | DATABASE.md |
| 5 | Idempotent migration with dry-run, mapping, batches, reconciliation, orphan/duplicate reports, rollback | Bookkeeping tables + master data done; batch tool pending | MIGRATION.md |
| 6 | Frontend and admin panel | Pending | |
| 7 | Audit every meaningful action with actor, role/scope, entity, outcome, correlation id, redacted before/after; append-only; search/export/retention; never log secrets | Done (DB side): 10 log tables, 183-event catalog, triggers, retention procedure | AUDIT_LOGGING.md |
| 7 | Nodemailer + Redis jobs with retries, dedupe, failure tracking; outbox | Done (DB side): outbox_jobs, notifications, deliveries, job_runs | WORKFLOW.md §5 |
| 8 | Folder structure and living docs | Structure created; docs started | README.md |
| 9 | Real tests, report pass/fail | DB tests: 52/52 pass on MySQL 8.4.9 | TEST_REPORT.md |
| 10 | Confirm ambiguities | Listed as Q1-Q7 | DECISIONS.md |
