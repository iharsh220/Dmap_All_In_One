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
| POST | /auth/login | `{ email, password, tenant?, logoutSessionId? }` | → `{ token, expiresAt, mustChangePassword, user }`. Tenant defaults to `DEFAULT_TENANT_CODE` (alembic). Max 5 devices (D-030): the next login answers **409 `SESSION_LIMIT`** with `details: { maxSessions, sessions: [{ id, device, ip, signedInAt, lastSeenAt }] }` (only after a correct password). Repeat the login with `logoutSessionId` = one of those ids to sign that device out and get in. |
| GET | /auth/sessions | | my signed-in devices `{ maxSessions, items: [{ id, device, ip, signedInAt, lastSeenAt, current }] }` |
| DELETE | /auth/sessions/:id | | sign out one of my devices; `/auth/sessions/others` = every device except this one → `{ signedOut, current }` |
| POST | /auth/logout | | revokes the session |
| GET | /auth/me | | user, active roles + scopes, effective permission codes |
| POST | /auth/change-password | `{ currentPassword, newPassword }` | at least 10 characters, letters + digits, not one of the last 5; other sessions are signed out |

While `mustChangePassword` is true, only `me`, `change-password` and `logout` work.

## Work requests
| Method | Path | Body |
|---|---|---|
| GET | /work-requests?status=&mine=true&turn=mine&pinned=true&q=&sort=&limit=&offset= | scoped list, see "List order" below |
| POST | /work-requests | `{ title, description, requestTypeId, requesterDivisionId, handlingDivisionId?, projectTypeId?, projectId?, priority?, dueDate?, brand?, brief?, remarks?, draft? }`. `brief = { output_devices: [], target_audience: [] }` (legacy about_project). Answer adds `team: { division, managers: [{ name, email }], ongoingWorks }` |
| GET | /work-requests/:id | id or public UUID; includes tasks, managers, history, `brief`, `deferral` (open one: reason, message, deferred_by_name), `can_edit` (logged as `DATA.WORK_REQUEST_VIEWED`) |
| PUT | /work-requests/:id | edit before a manager accepts (D-037): requester only, status DRAFT / REQUESTED / DEFERRED. Any of `{ title, description, brand, requestTypeId, projectTypeId, brief, priority, dueDate, remarks, rowVersion }` → `{ id, rowVersion, changed }`. 422 NOT_EDITABLE after accept. `WORK_REQUEST.UPDATED` |
| GET | /reference/lead-times | "how planned" earliest needed-by dates (user 2026-12-08): `{ today, workingDays: 'Monday-Friday', note, items: [{ priority, label, days, earliest }] }`; low 7, medium 5, high 3, critical 2 working days. `dueDate` on create / edit must be on or after `earliest` (400 otherwise); missing = earliest |
| GET | /reference/brief-options | `{ output_devices: [labels], target_audience: [labels] }` for the request form checkboxes. `/reference/request-types` and `/reference/project-types` now also return `description` |
| POST | /work-requests/:id/transitions/:code | `{ rowVersion, reason?, deferReason? }` |
| GET | /work-requests/:id/assignees | artists who may take tasks of this request (task.accept on its creative team, admins left out), least busy first: `{ items: [{ id, name, email, open_tasks }] }`. Needs task.assign |
| POST | /work-requests/:id/tasks | `{ title, taskTypeId, assigneeUserId?, description?, deadline?, startDate?, endDate?, quantity?, link?, notifyTeam? }` |

Work request codes: `submit_draft`, `accept`, `defer` (reason; `deferReason` = insufficient_details / incorrect_request_type / other), `resubmit`, `reject` (reason), `cancel` (reason; cancels open tasks).
`start`, `complete` and `reopen` are done by the system only.

## Tasks
| Method | Path | Body |
|---|---|---|
| GET | /tasks?status=&workRequestId=&mine=true&turn=mine&pinned=true&sort=&limit=&offset= | scoped (artists: only their own tasks), see "List order" below |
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

## List order, pins, "waiting for me" (D-031, D-032)
Both lists answer `{ items, total, limit, offset }`. Each row has `pinned`, `my_turn`, `status_label`, `waiting_on`.
Default order: **my pins → waiting for me → open → latest activity** (`updated_at`). `sort=newest` = plain newest first.
- `turn=mine`: only rows where the next step is mine (requester for DRAFT/DEFERRED; managers for REQUESTED / MANAGER_ACCEPTED / UNASSIGNED / MANAGER_REVIEW / CHANGES_REQUESTED / CHANGE_ACCEPTED; assigned artist while working; PMT for PMT_REVIEW). Admin grants do not count.
- `pinned=true`: only my pins.

| Method | Path | |
|---|---|---|
| GET | /me/summary | menu badges `{ myTurn: { workRequests, tasks }, pinned, unreadNotifications }` |
| GET | /me/updates?afterId= | live check every 30 s (D-035): `{ summary, latestId, items }`. `items` = my in-app notifications with id > afterId (max 10, newest first); no afterId = `items: []`. Not logged when OK, does not refresh the idle timer |
| GET | /pins | `{ workRequests: [...], tasks: [...] }` (only what I can still see) |
| PUT | /pins/:type/:id | type `work-requests` or `tasks`, id or public UUID; pin again = no change; max 50; 404 if you cannot see it |
| DELETE | /pins/:type/:id | unpin |

Events: `USER.PIN_ADDED`, `USER.PIN_REMOVED` (audit_logs); `AUTH.SESSION_LIMIT_REACHED`, `AUTH.SESSION_REVOKED` (auth_events).

## Profile, My Team, leave cover (D-038, D-039)

| Method | Path | Notes |
|---|---|---|
| GET | /me/profile | my details (designation, job role, phone, joined, last login), roles with division, divisions, managers, my workload numbers |
| GET | /team?q= | `{ groups: [{ division, side: creative\|requester, myRoles, totals, members }] }`. Member: roles, on_leave, backup, open_tasks, in_review, changes, overdue, open_projects, waiting_projects, load (available / balanced / overloaded), me. Admin roles are not team members |
| GET | /team/members/:id | one member of my teams: contact, roles, numbers, open `tasks`, open `projects`; 404 when not in my team |
| GET | /me/covers | `{ canSet, mine, forMe }`: backups I set (as the absent PMT) and covers where I am the backup; ended ones left out |
| GET | /me/cover-candidates | PMT colleagues who can be my backup (`same_division`, `on_leave`) |
| POST | /me/covers | `{ coverUserId, startsOn, endsOn, note? }` (YYYY-MM-DD, India dates, max 90 days, not in the past). Up to 2 backups at the same time. 400 invalid, 403 not a PMT, 409 `COVER_OVERLAP` (same person again) / `COVER_LIMIT` (3rd backup). Logs `ACCESS.COVER_SET`, tells the backup |
| DELETE | /me/covers/:id | the absent PMT (or `user.manage`) removes a backup. Logs `ACCESS.COVER_REMOVED`, tells the backup |

While a cover runs, the backup's grants include `{ role_code: 'PMT', scope_type: 'requester', scope_id: <absent id>, cover: 'pmt_backup' }`. A Creative Lead covering a division where all managers are on leave gets `{ role_code: 'MANAGER', scope_type: 'division', cover: 'manager_leave' }`.

## Team projects, preview, cancel, delete (2026-12-08)

| Method | Path | Notes |
|---|---|---|
| GET | /team/projects?status=open\|all&q= | projects of my division(s) (PMT: raised from it; creative: worked on by it; admin: all) with tasks_running, changes_running, tasks_done, managers |
| GET | /tasks?kind=task\|change | Tasks (round 1) or Changes (round 2+); every list returns `kinds: { task, change, taskTurn, changeTurn }` |
| GET | /work-requests/:id | + `changes[]` (every change round: change_no, task, revision_no, reason, deadline, requested_by_name, status, current), `view_only` (a teammate's project not handed over to me), tasks `changes_count`. Tasks carry `kind` (task / change), `row_version`, `completed_at` (project page lists + PMT approve on the row) |
| GET | /tasks/:id | + `kind`, `changes` (who asked, when, reason, deadline, types, files, `current`) |
| GET | /attachments/:id/download?inline=1 | preview: png, jpg, gif, webp, pdf, mp4, webm, mov, mp3, wav, ogg, m4a only (415 `NO_PREVIEW` otherwise) |
| POST | /tasks/:id/transitions/withdraw_change | `{ rowVersion, reason }`: take back a change asked after completion (before the manager accepts) |
| DELETE | /work-requests/:id | soft delete, `{ reason }` required; `work_request.delete` (manager, admin). Its tasks are soft-deleted too |
| DELETE | /tasks/:id | soft delete, `{ reason }` required; `task.delete` (manager, admin) |

PMT-only users never get artist names (task list / detail, request detail, comments, files say "Creative team").

## Other
| Method | Path | |
|---|---|---|
| GET | /workflow | states (labels, colours, whose queue) + user transitions, used to build UI buttons |
| GET | /notifications?limit= | my bell |
| POST | /notifications/:id/read | |
| POST | /notifications/read-all | mark all my in-app notifications read → `{ marked }` |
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
