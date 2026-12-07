# API (phase 2, session 1)

Postman: see [POSTMAN.md](POSTMAN.md).

Base: `/api` (also `/digilabs/dmap/api`). JSON in and out. Sign-in gives a bearer token: send it as `Authorization: Bearer dms_...`.

Errors always look like:
```json
{ "error": { "code": "STALE_VERSION", "message": "...", "details": [...], "requestId": "uuid" } }
```
| HTTP | code | When |
|---|---|---|
| 400 | VALIDATION_FAILED, BAD_JSON | bad input, missing reason |
| 401 | UNAUTHENTICATED, INVALID_CREDENTIALS, ACCOUNT_LOCKED, SESSION_INVALID, SESSION_EXPIRED | |
| 403 | FORBIDDEN, ACCOUNT_INACTIVE, PASSWORD_CHANGE_REQUIRED | no permission / outside scope / not the assignee |
| 404 | NOT_FOUND | |
| 409 | STALE_VERSION, DUPLICATE, IN_PROGRESS, RETRY | someone else changed the record; double submit |
| 422 | INVALID_TRANSITION, RULE_VIOLATION, IDEMPOTENCY_KEY_REUSED | action not allowed in this state; DB rule |
| 429 | RATE_LIMITED | |
| 500 | INTERNAL | details only in `error_logs` (look up the `requestId`) |

Every response carries `X-Request-Id` and `X-Correlation-Id`.

## Health
`GET /health` → `{ status, db, migrations, version }` (503 when the DB is down). Not written to the API log.

## Auth
| Method | Path | Body | Notes |
|---|---|---|---|
| POST | /auth/login | `{ email, password, tenant? }` | → `{ token, expiresAt, mustChangePassword, user }`. Tenant defaults to `DEFAULT_TENANT_CODE` (alembic). |
| POST | /auth/logout | | revokes the session |
| GET | /auth/me | | user, active roles + scopes, effective permission codes |
| POST | /auth/change-password | `{ currentPassword, newPassword }` | at least 10 characters, letters + digits, not one of the last 5; other sessions are signed out |

While `mustChangePassword` is true, only `me`, `change-password` and `logout` work.

## Work requests
| Method | Path | Body |
|---|---|---|
| GET | /work-requests?status=&mine=true&q=&limit=&offset= | scoped list |
| POST | /work-requests | `{ title, description, requestTypeId, requesterDivisionId, handlingDivisionId?, projectTypeId?, projectId?, priority?, dueDate?, brand?, brief?, remarks?, draft? }` |
| GET | /work-requests/:id | id or public UUID; includes tasks, managers, history (logged as `DATA.WORK_REQUEST_VIEWED`) |
| POST | /work-requests/:id/transitions/:code | `{ rowVersion, reason?, deferReason? }` |
| POST | /work-requests/:id/tasks | `{ title, taskTypeId, assigneeUserId?, description?, deadline?, startDate?, endDate?, quantity?, link?, notifyTeam? }` |

Work request codes: `submit_draft`, `accept`, `defer` (reason; `deferReason` = insufficient_details / incorrect_request_type / other), `resubmit`, `reject` (reason), `cancel` (reason; cancels open tasks).
`start`, `complete` and `reopen` are done by the system only.

## Tasks
| Method | Path | Body |
|---|---|---|
| GET | /tasks?status=&workRequestId=&mine=true | scoped (artists: only their own tasks) |
| GET | /tasks/:id | revisions, submissions, decisions, assignments, history (`DATA.TASK_VIEWED`) |
| POST | /tasks/:id/transitions/:code | `{ rowVersion, reason?, ... }` + optional header `Idempotency-Key` |

| code | who | extra body |
|---|---|---|
| assign, reassign (reason), assign_change | manager | `assigneeUserId` |
| artist_accept, artist_decline (reason), start | assigned artist | |
| submit | assigned artist | `comment?`, `link?` → `versionLabel` R{rev}.S{n} |
| manager_approve, manager_reject (reason) | manager | |
| pmt_approve | PMT | |
| pmt_request_changes (reason), post_completion_change (reason) | PMT | `deadline?`, `description?`, `link?`, `quantity?`, `changeTypeIds?` → new revision + CR number |
| accept_change | manager | |
| hold (reason), resume, cancel (reason) | manager | |

The answer to every transition is `{ from, to, transition, rowVersion, ... }`. Send the new `rowVersion` with the next action.

## Other
| Method | Path | |
|---|---|---|
| GET | /workflow | states (labels, colours, whose queue) + user transitions, used to build UI buttons |
| GET | /notifications?limit= | my bell |
| POST | /notifications/:id/read | |
| GET | /reference/:type | active rows for dropdowns (divisions, request-types, task-types, change-types, departments, ...). Any signed-in user |

## Admin
Users, roles + grants, master data and manager handover: see **docs/ADMIN_API.md** (`/admin/...`).

## Comments + files
Comments on requests / tasks (internal or for all parties, edit history, hide) and file upload / download / share with PMT: see **docs/COLLABORATION.md**.

## Logs
Audit / login / security / API / error / data-access logs, export, security summary, retention (`/admin/logs/...`): see **docs/LOG_VIEWER.md**.

## Leaves
Record / edit / list leaves, team view, KPIs, export, "Leave applied" email (`/leaves...`): see **docs/LEAVES.md**.

## Work reports
Daily work report: own / team entries, export (`/work-reports...`): see **docs/WORK_REPORTS.md**.

## Dashboard
Overview numbers, scope-filtered (`/dashboard`): see **docs/DASHBOARD.md**.

## Field force
Activities, doctors, field users (`/field/...`): see **docs/FIELD.md**.

## Background jobs + emails
Scheduled jobs, outbox, retry, email delivery log (`/admin/jobs/...`): see **docs/WORKERS.md**.
