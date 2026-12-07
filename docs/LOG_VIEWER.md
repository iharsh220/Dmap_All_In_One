# Admin log viewer API (phase 2e, 2026-12-07)

Read-only API over the log tables, for the admin / auditor "Logs" screens. Code:
- `backend/src/services/admin/logs.service.js`;
- routes in `backend/src/routes/admin.routes.js`.

What each table holds: docs/AUDIT_LOGGING.md.

## Rules
- **Reading logs is itself logged.** Every list, detail and summary writes one `data_access_logs` row: `DATA.AUDIT_LOG_VIEWED` (audit log) or `DATA.SECURITY_LOG_VIEWED` (the others). Exports write `DATA.AUDIT_LOG_EXPORTED`. Each row holds the filters, the row count, the role used and the IP.
- If that row cannot be written, the request fails and no logs are shown.
- **Tenant isolation:** only rows of your own tenant. A platform admin also sees rows without a tenant (process start, platform jobs).
- **Times** in and out are UTC. Default window: last 7 days; at most 366 days per request. `from` / `to` accept `YYYY-MM-DD` (a date-only `to` means the end of that day) or an ISO time.
- Lists: `limit` (max 200) and `offset`, newest first, plus `total`, `from` and `to`. Every row also carries `user_name` / `user_email` of the user it is about.
- Filters accept a comma list (`eventCode=TASK.ASSIGNED,TASK.ACCEPTED`). A bad filter answers `400` with the details.
- Logs are never changed here. DB triggers make them append-only anyway.

## Who sees what

| Log | Path `kind` | Permission | Scope |
|---|---|---|---|
| Business actions (`audit_logs`) | `audit` | `audit.view` | Tenant: everything. Division (manager): only rows of their divisions, and **no sensitive events** (role grants, user views …, `audit_event_types.is_sensitive`). |
| Logins (`auth_events`) | `auth` | `security_log.view` | tenant scope only (admin, auditor) |
| Security (`security_events`) | `security` | 〃 | 〃 |
| API calls (`api_request_logs`) | `api` | 〃 | 〃 |
| Server errors (`error_logs`) | `errors` | 〃 | 〃 |
| Reads / downloads / exports (`data_access_logs`) | `data-access` | 〃 | 〃 |
| Browser events (`client_events`) | `client` | 〃 | 〃 (written by the frontend later) |

Default roles:
- TENANT_ADMIN: everything.
- AUDITOR: everything except changing the retention.
- MANAGER: audit log of their own divisions only.

PMT and artists have no access.

## Endpoints

| Method | Path | Notes |
|---|---|---|
| GET | `/admin/logs/:kind` | List. Filters below. |
| GET | `/admin/logs/:kind/:id` | One row, all columns. JSON fields as objects. `errors` includes the redacted stack. `audit` adds `related`: other rows written by the same request or job (same `correlation_id`). |
| GET | `/admin/logs/audit/export?format=csv\|json` | `audit.export` (tenant scope), same filters, max 10 000 rows. Headers `X-Export-Rows` and `X-Export-Truncated`. The CSV has a UTF-8 BOM for Excel, and values starting with `= + - @` get a leading `'` so Excel never runs them as formulas. |
| GET | `/admin/logs/summary?hours=24` | Security dashboard (1–744 h): logins ok / failed / locked + top failed emails, security events per code, API total / 4xx / 5xx / average + 5 slowest routes, top 10 errors (grouped by fingerprint), outbox PENDING / FAILED / DEAD, failed scheduled runs. |
| GET | `/admin/logs/event-types` | Event catalog for the filter dropdown (managers do not get sensitive codes). |
| GET | `/admin/logs/retention` | Retention per log table + last purge result. |
| PATCH | `/admin/logs/retention/:table` | `{ retainDays (30–3650), legalHold (true/false), reason* }` with `audit.retention_manage`. Writes `AUDIT.RETENTION_CHANGED` / `AUDIT.LEGAL_HOLD_CHANGED` (before / after). With a legal hold, the nightly purge skips that table (`SKIPPED_LEGAL_HOLD`). |
| GET | `/admin/logs/purge-runs?table=` | Every purge run (permanent proof of what was deleted). |

### Filters per log
- **audit:** `eventCode`, `category`, `outcome`, `severity`, `actorType`, `actorUserId`, `entityType`, `entityId`, `workRequestId`, `taskId`, `divisionId`, `projectId`, `correlationId`, `errorCode`, `q` (entity label / reason / actor name).
- **auth:** `eventCode`, `outcome`, `userId`, `failureReason`, `ip`, `authMethod`, `correlationId`, `q` (typed email).
- **security:** `eventCode`, `severity`, `userId`, `ip`, `permissionCode`, `resourceType`, `resourceId`, `route`, `correlationId`.
- **api:** `method`, `route` (template, e.g. `/api/tasks/:id`), `status`, `statusClass` (`4xx`, `5xx` …), `minMs`, `userId`, `ip`, `errorCode`, `requestId`, `correlationId`, `q` (path).
- **errors:** `level`, `source`, `errorCode`, `errorClass`, `fingerprint`, `userId`, `route`, `requestId`, `correlationId`, `q` (message).
- **data-access:** `eventCode`, `accessType`, `outcome`, `userId`, `resourceType`, `resourceId`, `workRequestId`, `taskId`, `divisionId`, `correlationId`.
- **client:** `eventName`, `userId`, `q` (page).

`q` is plain text: `%` and `_` are searched literally.

## Typical questions
- *Who approved this task?* `audit?taskId=…&category=REVIEW`
- *Why did this user get locked?* `auth?userId=…`
- *What went wrong on this request id from the error screen?* `api?requestId=…`, then `errors?correlationId=…`, then `audit?correlationId=…`
- *Who downloaded this file?* `data-access?resourceType=attachment&resourceId=…`
- *Who looked at the audit log last week?* `data-access?eventCode=DATA.AUDIT_LOG_VIEWED,DATA.AUDIT_LOG_EXPORTED&from=…`

## Tests
`npm run test:api`: 292 checks in total, 52 of them for the log viewer.

What is checked:
- lists, filters, search (with literal `%`), time windows and bad input;
- every view / export logged with filters and count;
- division manager: own division only, no sensitive rows, 404 on other entries;
- PMT / manager refused for security logs;
- tenant isolation;
- detail with related rows;
- auth / security / api / errors / data-access / client lists;
- error stack only in detail;
- summary numbers;
- catalog;
- CSV export (formula neutralised, quoting), JSON export by the auditor;
- retention change with before / after and reason;
- legal hold respected by the purge;
- 400 / 403 / 404 / 409 cases.

Postman: folder `10 Logs`.
