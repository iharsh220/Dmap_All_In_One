# Phase 1: database (2026-12-04)

## Goal
Read the requirements and legacy code, then deliver the new database `alembicdigilabs_Digi_dmap_revamp` as an importable file, SaaS-ready, with logs for every event.

## What was done, in order
1. Read `DMap_Master_Prompt.md` and `DMap_Revamp_Requirements.pdf` (identical, 10 sections).
2. Inspected the legacy dump (48 tables, MariaDB 11.4) and the backend's architecture notes, role checks and catalog semantics. Findings: LEGACY_INVENTORY.md.
3. Created the folder structure from requirement §8.
4. Wrote 12 migrations (platform → organization → catalog → identity/RBAC → workflow → collaboration → operations → notifications → logging → migration support → triggers/procedure → views).
5. Wrote seeders: tenant, roles/permissions, event catalog, workflow, metrics/templates/cron/retention.
6. Wrote a generator that converts legacy lookup tables from the dump into seeder 005 (ids kept). Found 11 duplicate rows in `change_issue_tasktype`.
7. Wrote `scripts/build-database.js` → `database/build/alembicdigilabs_Digi_dmap_revamp.sql`.
8. Ran the build + 52 behaviour tests on a throwaway MySQL 8.4.9: all passed (TEST_REPORT.md).
9. Wrote the docs.

## Files created
```
package.json, .env.example, README.md
database/migrations/001..012_*.sql
database/seeders/001..006_*.sql, 900_bootstrap_admin.TEMPLATE.sql
database/grants.TEMPLATE.sql
database/legacy-migration/generate-master-data-seed.js
database/validation/001_schema_checks.sql
database/build/alembicdigilabs_Digi_dmap_revamp.sql
scripts/build-database.js
tests/integration/database.test.js
docs/*.md, docs/progress/PHASE-01-DATABASE.md
```

## Commands
```bash
cd Dmap_ReGenrate/dmap_allinone
npm install                 # only test dependencies for now
npm run db:seed:master -- ../../Dmap_Database/alembicdigilabs_Digi_dmap_2nd_dec_2026.sql   # regenerate seeder 005
npm run db:build            # regenerate the import file
npm run test:db             # 52 checks on a temporary MySQL
```

## Blockers / caveats
- No MariaDB available locally, so the tests ran on MySQL 8.4.9. Import on MariaDB 11.4 is still to be confirmed.
- Business questions Q1-Q7 in DECISIONS.md.

## Next phase
1. Backend skeleton (`backend/src`): config, Sequelize models for all 86 tables, migration runner, audit/log service (catalog-checked, redaction), RBAC middleware, workflow service implementing WORKFLOW.md §5, outbox dispatcher + mail worker.
2. Legacy batch import tool (MIGRATION.md §3) with dry-run first.
