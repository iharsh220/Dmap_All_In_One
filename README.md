# DMap All-in-One

Revamp of D-Map (Digilabs work-request / task / change tracking) as a multi-tenant SaaS product.
Stack: HTML5 + CSS3 + vanilla JS (frontend at `/digilabs/dmap`), Node.js + Express + Sequelize (API at `/api`), MariaDB, Redis, Nodemailer.

## Status

| Phase | State |
|---|---|
| 1. Database `alembicdigilabs_Digi_dmap_revamp` | **Done**: 86 tables, 52/52 tests, imported and validated on the real MariaDB |
| 2. Backend API | **In progress**: auth, logging, RBAC, workflow engine, work requests + tasks (72/72 API tests). See docs/progress/PHASE-02-BACKEND.md |
| 3. Legacy data import tool | Bookkeeping tables + master data done |
| 4. Frontend + admin panel | Not started |

## Use the database now

```bash
# import (creates the database itself)
mysql -u <admin> -p < database/build/alembicdigilabs_Digi_dmap_revamp.sql
# or phpMyAdmin -> Import -> database/build/alembicdigilabs_Digi_dmap_revamp.sql

# check it
mysql -u <admin> -p alembicdigilabs_Digi_dmap_revamp < database/validation/001_schema_checks.sql
```

Developer commands:

```bash
npm install
npm run db:build      # rebuild the import file from migrations + seeders
npm run test:db       # import + 52 behaviour checks on a temporary MySQL
npm run test:api      # 72 API checks (full workflow over HTTP) on a temporary MySQL
npm test              # both
npm start             # API (needs .env)
npm run db:seed:master -- <legacy_dump.sql>   # regenerate lookup seed from a legacy dump
```

## Folder structure

```
frontend/        pages, components, assets/{css,js,img}          (phase 4)
backend/src/     config, routes, controllers, services, models,
                 middleware, validators, jobs, utils             (phase 2)
database/        migrations, seeders, legacy-migration, validation, build
tests/           unit, integration, e2e
docs/            documentation (one file per topic)
scripts/         build and maintenance scripts
```

## Documentation

| File | Content |
|---|---|
| [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) | Requirements and status per section |
| [docs/LEGACY_INVENTORY.md](docs/LEGACY_INVENTORY.md) | What the old system has and what changed |
| [docs/DATABASE.md](docs/DATABASE.md) | Schema, ERD, cardinalities, indexing, import |
| [docs/AUDIT_LOGGING.md](docs/AUDIT_LOGGING.md) | Every log table, event catalog, redaction, retention |
| [docs/RBAC.md](docs/RBAC.md) | Roles, permission matrix, scopes, manager handover |
| [docs/WORKFLOW.md](docs/WORKFLOW.md) | States, transitions, revisions, guards, legacy mapping |
| [docs/MIGRATION.md](docs/MIGRATION.md) | Legacy → new mapping and import tool plan |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | API layers, request path, services |
| [docs/API.md](docs/API.md) | Endpoints, errors, transition codes |
| [docs/POSTMAN.md](docs/POSTMAN.md) | Postman collection: import, folders, scenarios |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Design decisions + open business questions |
| [docs/TEST_REPORT.md](docs/TEST_REPORT.md) | Actual test results |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | How to deploy |
| [docs/CHANGELOG.md](docs/CHANGELOG.md) | Changes per version |
| [docs/progress/](docs/progress/) | Work log per phase |

No secrets are stored in this repository. Copy `.env.example` to `.env` for local values.
