# Architecture

```
browser ── /digilabs/dmap  (static HTML5 + CSS3 + vanilla JS)   frontend/        (phase 4)
        └─ /api            (Node.js + Express + Sequelize)      backend/src/     (phase 2, running)
                              ├─ MariaDB  alembicdigilabs_Digi_dmap_revamp  (source of truth)
                              ├─ Worker   DB-polling outbox + cron (in API or npm run worker; D-026, no Redis)
                              └─ SMTP     Nodemailer, mail worker only (docs/WORKERS.md)
```

The API is mounted on both `/api` and `/digilabs/dmap/api`, because Passenger on cPanel may or may not strip the app path.

## Request path

```
requestContext   request id, correlation id (accepts a valid X-Correlation-Id), ip, user agent -> AsyncLocalStorage
helmet, json(1mb)
apiLogger        on finish: one api_request_logs row (route template, query KEYS only, status, ms)
routes
  /health, /auth/login (rate limited), /auth/*
  authenticate   Bearer token -> user_sessions (sha256) -> user; idle/absolute expiry; forced password change
  rate limit     per user
  idempotency    optional Idempotency-Key
  handler        records the route template, calls the service
service          ONE transaction: lock row -> rules -> business rows -> status -> status_history -> audit -> notifications + outbox
errorHandler     AppError / DB error -> JSON; writes the SECURITY.* event carried by the error (after rollback); 5xx -> error_logs
```

## Layers (`backend/src`)

| Folder | Role |
|---|---|
| `config/` | `env.js` (all settings, from `.env`), `database.js` (Sequelize, UTC, pool) |
| `utils/` | `db.js` (parameterised SQL helpers: select/one/exec/insert/tx), `context.js` (AsyncLocalStorage), `errors.js` (AppError + DB error mapping), `redact.js`, `time.js`, `handler.js` |
| `middleware/` | request context, API log, authenticate, idempotency, error handler |
| `services/` | business logic; the only place that writes to the database |
| `routes/` | thin HTTP mapping (validation of shape lives in the services for now) |
| `controllers/`, `validators/`, `models/`, `jobs/` | empty, kept for the next steps (admin CRUD will use Sequelize models; jobs = workers) |

## Key services

| Service | Job |
|---|---|
| `audit.service` | `logEvent(code, data, t)`: the code must exist in `audit_event_types`. The catalog chooses the table (audit / auth / security / data access). Context and redaction are added automatically. `logSafe` never throws. `logError` writes `error_logs`. |
| `auth.service` | login, lockout, sessions, logout, password change |
| `rbac.service` | `authorize(user, permission, record)` returns the grant that was used (role + scope go into the audit). `scopeFilter()` builds the SQL WHERE for lists. |
| `workflow.service` | generic engine: `resolve` (transition + permission + reason), `update` (status + `row_version`), `record` (history + audit + notify), `apply` (all of these) |
| `workRequest.service`, `task.service` | entity rules and the business rows for each transition |
| `notify.service` | recipients from `notify_target`; `notifications` + `outbox_jobs` with a dedupe key |
| `sequence.service` | WR- / TK- / CR- numbers from `id_sequences` (row-locked) |
| `settings.service` | `tenant_settings` with a 60 s cache |

## Rules the code keeps

- No secret is ever logged. Passwords are bcrypt-hashed. Session tokens are stored only as sha256. The redactor removes keys that look like password, token, secret or cookie.
- Every write that changes business state runs in one transaction together with its audit row. Denials and conflicts are logged **after** the rollback, so they are never lost.
- Error messages from the database (triggers) are mapped to 422, 409 or 400. Internal errors return a generic message plus the `requestId`, which is the key to find the full row in `error_logs`.
- All SQL uses `?` placeholders. Column and table names never come from user input.
