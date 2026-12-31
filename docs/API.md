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
| POST | /auth/login | `{ email, password, tenant?, logoutSessionId?, remember? }` | → `{ token, expiresAt, remembered, mustChangePassword, user }`. Item 170: `remember: true` ("Keep me signed in") also sets the HttpOnly cookie `dmap_rt` (refresh token, never in the JSON; SameSite=Strict, Secure on https, Max-Age = `auth.refresh_token_days` (90) days, no Path). Tenant defaults to `DEFAULT_TENANT_CODE` (alembic). Max 5 devices (D-030): the next login answers **409 `SESSION_LIMIT`** with `details: { maxSessions, sessions: [{ id, device, ip, signedInAt, lastSeenAt }] }` (only after a correct password). Repeat the login with `logoutSessionId` = one of those ids to sign that device out and get in. |
| GET | /auth/signup/options | (public, item 37) | → `{ departments, divisions: [{ id, department_id, name }], designations: [{ id, name, department_id }], locations }` for the sign-up form |
| POST | /auth/signup/start | `{ email }` (public) | Allowed domain only; 409 `ACCOUNT_EXISTS` when an account exists. Creates a `pending` user and emails a one-time link `/signup?token=` (24 h, only its sha256 stored) → `{ sent, email (masked), expiresAt }`; 422 `MAIL_NOT_SENT` if the email could not go |
| POST | /auth/signup/check | `{ token }` (public) | → `{ valid, email }`; bad / used / expired → 400 + `AUTH.TOKEN_INVALID` |
| POST | /auth/signup/complete | `{ token, firstName, lastName, phone, password, departmentId, divisionIds[], designationId, locationId }` | Account **active at once** (legacy), email verified, division member(s), role from designation → job role → `default_role_code` on each division. Admin roles are never given by sign-up (`needsAdmin: true`). → `{ ok, email, granted: [{ role, division }], needsAdmin }` |
| POST | /auth/forgot-password | `{ email }` (public) | Always `{ ok, message }` (no account leak). An active user gets the set-password link (24 h, `/set-password?token=`, then `/auth/password-link/use`). Logged `AUTH.PASSWORD_RESET_REQUESTED` |
| POST | /auth/refresh | cookie `dmap_rt` | item 170 → `{ token, expiresAt }` + a new `dmap_rt` cookie (rotation, 90 days counted again). 401 `NO_REFRESH` (no cookie, not logged), 401 `REFRESH_INVALID` (unknown / ended / signed out / inactive user / old token reused after 60 s = session closed); the cookie is then cleared. A kept session whose access token ended answers 401 `ACCESS_EXPIRED` on any call: refresh, then repeat the call. |
| GET | /auth/sessions | | my signed-in devices `{ maxSessions, items: [{ id, device, ip, signedInAt, lastSeenAt, current, remembered, keptUntil }] }` |
| DELETE | /auth/sessions/:id | | sign out one of my devices; `/auth/sessions/others` = every device except this one → `{ signedOut, current }` |
| POST | /auth/logout | bearer and / or cookie `dmap_rt` | revokes the session; item 170: works with an ended access token when the cookie is there; clears the cookie. 401 when neither is valid. |
| GET | /auth/me | | user, active roles + scopes, effective permission codes |
| POST | /auth/change-password | `{ currentPassword, newPassword }` | at least 10 characters, letters + digits, not one of the last 5; other sessions are signed out |

While `mustChangePassword` is true, only `me`, `change-password` and `logout` work.

## Work requests
| Method | Path | Body |
|---|---|---|
| GET | /work-requests?status=&mine=true&turn=mine&pinned=true&q=&sort=&limit=&offset= | scoped list, see "List order" below |
| POST | /work-requests | `{ title, description, requestTypeId, requesterDivisionId, handlingDivisionId?, projectTypeId?, projectId?, priority?, executionDate, sendOn?, dueDate?, brand?, brief?, remarks?, draft? }`. Item 144: `executionDate` = the go live date (required, except for a plain draft); `sendOn` = a later working day: saved as DRAFT and sent that morning by the job `scheduled_requests`; no `dueDate` = the tentative date is counted from the urgency. `brief = { output_devices: [], target_audience: [] }` (legacy about_project). Answer adds `team: { division, managers: [{ name, email }], ongoingWorks }` |
| POST | /work-requests/for-requester | item 105: a manager / Creative Head starts a project for a requester. Same body as POST /work-requests plus `requester`: `{ userId, divisionId? }` or, for a new person, `{ name, email, divisionId }` (account + invite mail, company e-mail only). Accepted at once. Returns also `requester: { id, name, email, division, isNew, invite? }`. 422: REQUESTER_REMOVED, REQUESTER_PENDING, REQUESTER_INACTIVE, NOT_A_REQUESTER. Needs work_request.accept |
| GET | /work-requests/name-check?title=&brand=&except= | item 215: is a project name free? `{ free, usedBy (WR-…) , suggestions: [up to 3 free names] }`. Whole company, only OPEN projects (item 220: draft, requested, sent back, accepted, in progress, on hold; not completed, cancelled, rejected or deleted), capital/small letters and extra spaces ignored. `except` = the project being edited. Needs work_request.create, .accept or .update_own. POST /work-requests, POST /work-requests/for-requester and PUT /work-requests/:id(/details) refuse a used name with **409 NAME_TAKEN**, `details: { usedBy, suggestions }` |
| GET | /me/requesters?q= | item 105: active requesters by name or e-mail (2 letters or more, 10 at most) `{ items: [{ id, name, email, divisions }], teams }`. Needs work_request.accept |
| GET | /team/calendar?month=YYYY-MM&division=&user= | item 180: My Team "Team calendar" (managers / leads: their creative divisions; admin: all; others 403). `{ month, from, to (Monday..Sunday around the month), today, divisions, people: [{ id, public_id, name, divisions }], totals: { due, overdue, done, leave_days } (this month), days: [{ date, in_month, today, off, due: [{ kind due/overdue, user_id, name, public_id, task_no, title, version, project_no, project }], done: [...kind done], leaves: [{ user_id, name, type }] }] }`. Logged DATA.REPORT_VIEWED (resource team_calendar) |
| GET | /team/forecast?days=14 | item 178: My Team "Next 2 weeks" (managers / leads: their creative divisions; admin: all; others 403). `{ from, to, days: [{ date, weekday, off (Saturday / Sunday / holiday name / null) }], groups: [{ division, members: [{ id, public_id, name, me, overdue, overdueItems, total, daysAway, cells: [{ date, due, items: [{ public_id, task_no, title, version, due }], leave (Full day / Optional Leave / Half day / Short Hours / WFH / null), clash }] }] }] }`. Due = open tasks / changes assigned to the person whose current round deadline is that day. Logged DATA.REPORT_VIEWED (resource team_forecast) |
| GET | /work-requests/my-brands | item 175: brand suggestions for the request form, only the signed-in person's own requests (requester or raised by them; drafts + deleted left out; same brand in another case counts once): `{ top: [{ brand, count, lastAt }] (5 most used), recent: [...] (the last 10 other brands) }`. Read only, not logged |
| GET | /work-requests/:id | id or public UUID; includes tasks, managers, history, `brief`, `deferral` (open one: reason, message, deferred_by_name), `can_edit`, `requester_email` + `requester_phone` (item 197) (logged as `DATA.WORK_REQUEST_VIEWED`) |
| PUT | /work-requests/:id | edit before a manager accepts (D-037): requester only, status DRAFT / REQUESTED / DEFERRED. Any of `{ title, description, brand, requestTypeId, projectTypeId, brief, priority, dueDate, executionDate, sendOn, remarks, rowVersion }` → `{ id, rowVersion, changed }`. `sendOn` only in DRAFT; `null` removes the day. 422 NOT_EDITABLE after accept. `WORK_REQUEST.UPDATED` |
| GET | /admin/email-log | item 158: every email (one row per person per step): `from, to, status (sent, failed, waiting, mail_off, bell_only, in_cc, not_sent), person, requester, project, task, change, event, sort (when, to, project, task, change, requester, status, event), dir, limit, offset`. `job.view`. Logged `DATA.REPORT_VIEWED` |
| GET | /admin/email-log/export | item 158: the same filters as .xlsx (max 20 000 rows). Logged `DATA.LIST_EXPORTED` |
| GET | /admin/email-log/:id | item 158: one email + `cc`, `attempts`, `content { subject, html, text }` (item 183: images in `html` as `data:`, not `cid:`) |
| POST | /admin/email-log/:id/resend | item 158: `{ reason }`, failed emails only (422 `NOT_FAILED`, 422 `MAIL_OFF`, 409 `STILL_TRYING`), `job.retry`, logged `JOB.RETRIED_MANUALLY` |
| PUT | /tasks/:id/details | item 153: "Edit task" (task.update on the task: CM, Creative Head, admin, CL in scope) `{ title?, taskTypeId? (team's types), quantity?, complexity?, description?, internal?, reason (required, max 500), rowVersion }`. Item 156: `internal` before approval = mark (approve panel comes ticked); false on a task approved internally = runs `send_to_requester` (response `sentToRequester: true`); true on work that went to the requester = 422 `NOT_INTERNAL`. Logs `TASK.UPDATED` (before / after), timeline `task_edited` (hidden from the requester), bell to artist + managers |
| GET | /me/help | item 162: `{ seen: [page keys], autoShow }` (help tips) |
| POST | /me/help/seen | item 162 + 196: `{ page, how: shown \| finished \| skipped }`; the app sends `shown` when the tips open (saved once); logs `HELP.TIPS_SEEN` (a second `shown` is not logged) |
| POST | /me/help/reset | item 162: Profile "Show all tips again" (logged, action reset) |
| GET | /me/push | item 163: `{ available, publicKey, devices }` (push alerts) |
| POST | /me/push/subscribe | item 163: `{ subscription: { endpoint, keys: { p256dh, auth } }, label }`; browser push services only (400), 422 `PUSH_NOT_AVAILABLE`; logs `PUSH.SUBSCRIBED` |
| POST | /me/push/unsubscribe | item 163: `{ endpoint, reason: turned_off \| signed_out }`; logs `PUSH.UNSUBSCRIBED` |
| DELETE | /me/push/devices/:id | item 163: remove one of my devices (404 for others) |
| POST | /me/push/test | item 163: test alert to my devices (422 `NO_DEVICE`); logs `PUSH.TEST_SENT` |
| GET | /me/review-block | item 161: shared work I did not answer in time (I am the requester): `{ items: [{ task_id, task_public_id, task_no, title, version, request_no, project, since, passed, allowed, path }] }`. `/me/summary` has `reviewBlocked`; `GET /tasks/:id` has `review_wait` |
| POST | /tasks/:id/review-extra-days | item 161: `{ days (1-30), reason }`, manager of the task or admin (not the requester): extra working days to answer. 422 `NOT_COUNTING` |
| GET | /me/change-checks | item 160: changes the manager raised that wait for my answer (I am the requester): `{ items: [{ id, change_no, reason, description, types, raised_by_name, raised_at, task_no, task_title, request_no, request_title, path }] }`. `/me/summary` has `changeChecks` |
| POST | /changes/:changeId/requester-check | item 160: `{ answer: genuine \| not_genuine, reason (required for not_genuine) }`, only the requester of the project (403 else, 409 ALREADY_ANSWERED). Not started + not_genuine = cancelled at once (`cancelled: true`) |
| POST | /changes/:changeId/dispute-decision | item 160: `{ decision: continue \| cancel, reason }`, creative manager of the task, only after not_genuine (422 NOT_DISPUTED, 409 ALREADY_DECIDED). cancel = withdraw_change or stop_change |
| PUT | /changes/:changeId/details | item 153: "Edit change" `{ changeReason?, description?, complexity? (item 159), reason (required) }`. Logs `TASK.UPDATED` action `update_change`, timeline `task_edited` |
| PUT | /work-requests/:id/details | item 152: the manager (accept right on the project: CM, Creative Head, admin, covering CL) corrects `{ title?, description?, brand?, priority?, requestTypeId? (same vertical), projectTypeId?, executionDate?, brief?, reason (required, max 500), rowVersion }`. Not for DRAFT / CANCELLED / REJECTED (422). Logs `WORK_REQUEST.DETAILS_CORRECTED` (before / after), timeline step `details_corrected`, bell + email to the requester |
| PUT | /work-requests/:id/brief-received | item 144: `{ received: true \| false }`: my own answer to "Did you receive the brief?" (manager, lead, creative user of the project; while it is open). Also optional as `briefReceived` in the steps `accept` and `artist_accept`. `WORK_REQUEST.BRIEF_ANSWERED` |
| GET | /reference/lead-times | "how planned" earliest needed-by dates (user 2026-12-08): `{ today, workingDays: 'Monday-Friday', note, items: [{ priority, label, days, earliest }] }`; low 7, medium 5, high 3, critical 2 working days. `dueDate` on create / edit must be on or after `earliest` (400 otherwise); missing = earliest |
| GET | /reference/turnaround-times | item 186: turnaround times per type of work `{ levels, items: [{ requestTypeId, sheet, rows: [{ task, low, medium, high, ultra }] }] }` (any signed-in user) |
| GET | /reference/brief-options | `{ output_devices: [labels], target_audience: [labels] }` for the request form checkboxes. `/reference/request-types` and `/reference/project-types` now also return `description` |
| POST | /work-requests/:id/transitions/:code | `{ rowVersion, reason?, deferReason? }`. Item 218: `cancel` by the requester (PMT side) on a finished project open again only for a change after completion -> **422 CHANGE_ONLY_REOPEN** (use `withdraw_change` on the task). `GET /work-requests/:id` gives `change_only_reopen` (true only for that requester side) |
| GET | /work-requests/:id/assignees | artists who may take tasks of this request (task.accept on its creative team, admins left out), least busy first: `{ items: [{ id, name, email, open_tasks, on_leave }] }`. Needs task.assign. With `?taskId=`: rows also get `worked_on` (did this task before) and `has_it_now`; those who worked on it come first, then not on leave, then least busy |
| POST | /work-requests/:id/tasks | `{ title, taskTypeId, assigneeUserId?, description?, deadline?, startDate?, endDate?, quantity?, link?, notifyTeam?, internal? }`. `internal: true` (item 151) = internal work: never shown to the requester |
| GET | /help/contacts | item 166: "Help required" popup: `{ message, contacts: [{ id, name, role (designation), email, phone, whatsapp (= phone) }], userIds, canEdit }` (everyone signed in; details from the user record) |
| GET | /help/contacts/people | item 166: dropdown for the admin (`settings.manage`): active users of the Digilabs department `{ department, items }` |
| PUT | /help/contacts | item 166: admin (`settings.manage`, tenant scope) saves `{ message, userIds }` (1-6 active Digilabs users; 400 with reasons). Logged `CONFIG.SETTING_CHANGED` (action `help_contacts`) |
| POST | /tasks/:id/transitions/manager_complete | item 151: "Approve only (internal)" from MANAGER_REVIEW -> COMPLETED, nothing to the requester. 422 `NOT_INTERNAL` when the task went to the requester before (item 164: a migrated manager approval does not count, only an old share). Task detail: `is_internal`, `can_complete_internal`, `legacy_closed` (item 164: 1 = "Closed in old D-Map"; also in project tasks, search, pins, My Team; `GET /work-requests` items and project / task change lists carry the project / change `legacy_closed`) |
| POST | /tasks/:id/transitions/send_to_requester | item 151: internal COMPLETED task -> PMT_REVIEW (all outputs of the last version shared), not internal any more. 422 `NOT_INTERNAL` for other tasks |

Work request codes: `submit_draft`, `accept`, `defer` (reason; `deferReason` = insufficient_details / incorrect_request_type / other), `resubmit`, `reject` (reason), `cancel` (reason; cancels open tasks).
`start`, `complete` and `reopen` are done by the system only.

## Tasks
| Method | Path | Body |
|---|---|---|
| GET | /tasks?status=&workRequestId=&mine=true&turn=mine&pinned=true&sort=&limit=&offset= | scoped (artists: only their own tasks), see "List order" below |
| GET | /tasks/:id | revisions, submissions, decisions, assignments, history (`DATA.TASK_VIEWED`) |
| POST | /tasks/:id/transitions/:code | `{ rowVersion, reason?, ... }` + optional header `Idempotency-Key`. Item 105: `submit` needs `fileIds` (files uploaded before with purpose `submission`) or `link`, otherwise 422 OUTPUT_NEEDED |
| GET | /tasks/:id/submit-form | item 29: the task's team fields `{ division, quantity: { label, required }, fields, checks, deadline, start_date }`. Submit then sends `{ quantity, metrics: { code: number or true } }`; `artist_accept` takes `{ startDate }` (today .. deadline, Mon-Fri). See docs/progress/FLOW-FIELDS.md |
| GET | /tasks/:id (dates) | item 30: `dates: { planned: { start, end, deadline }, actual: { accepted_at, started_at, first_delivered_at, approved_at }, days_late, overdue_days, on_time }`; submissions carry `metrics` (empty for the PMT) |
| GET | /work-requests/:id/task-managers | item 26: managers of other divisions of the same department who may take a task `{ items: [{ id, name, role_code, division_id, division, open_tasks, on_leave }] }`. Needs task.assign on the project |
| GET | /work-requests/:id/activity | item 32: every update of the project + its tasks, newest first `{ total, items: [{ entity_type, entity_id, task_no, task_title, from_status, to_status, transition_code, actor_user_id, actor_name, actor_role_code, reason, given_to, delegated_to, current_revision_no, occurred_at }] }` (`?limit=` up to 300, default 100). PMT: no `submit` / `manager_reject` rows, artist actors shown as Creative team |
| POST | /tasks/:id/transitions/delegate | `{ rowVersion, managerUserId, divisionId?, reason? }` give the task to that manager (task manager). See DELEGATION.md |
| GET | /qc/pending | my unanswered QC forms (item 47; creative side). Item 219: my manager + artist forms of one task = one line, `role: "both"` |
| GET | /tasks/:id/qc | questions + my form + answers (manager: both, artist: own; PMT: 404). Item 219: both my forms open -> `mine: { role: "both", roles: ["cm","cu"] }` |
| POST | /tasks/:id/qc | `{ role?, answers: { code: value }, comment? }` answer once (QC.ANSWERED). Item 219: `role: "both"`, `answers: { cm: {...}, cu: {...} }` answers both my forms in one go (all checked first; one QC.ANSWERED per form, `one_form: true`) |
| PUT | /tasks/:id/complexity | `{ complexity: low\|medium\|high\|ultra, reason? }` manager changes the asset complexity (item 46, logged) |
| POST | /tasks/:id/raw-file/answer | `{ want: true \| false }` requester answers "Do you want the raw file?" (item 49) |
| POST | /tasks/:id/raw-file/share | `{ fileIds?, link?, note? }` artist who did the work or a manager sends the raw file (files = uploads with `purpose: raw_file`) |
| POST | /tasks/:id/transitions/give_back | `{ rowVersion, reason? }` back to the project team |
| POST | /work-requests/:id/forward | item 25b: approve many at once `{ items: [{ taskId, rowVersion, share? }] }` (1-50). Each task runs `manager_approve` on its own (own transaction, log, notification); one failing does not stop the rest. Answer `{ done: [{ taskId, taskNo, to, rowVersion, shared }], failed: [{ taskId, code, message }] }`. Refusals inside are logged like normal ones (SECURITY.*) |
| POST | /tasks/:id/transitions/manager_approve | + optional `share: { fileIds: [attachmentId], link: bool, note: bool }` = what the PMT gets (item 25). No `share` = everything. Files must belong to this submission (else 400); nothing chosen -> 400. Answer + log `shared: { files, kept_back, link, note }`. PMT then sees only those files (others 404) and gets `link` / `comments` = null when not shared |

| code | who | extra body |
|---|---|---|
| assign, reassign (reason), assign_change | manager | `assigneeUserId`, `complexity` (item 159: required for a task without one in round 1, always on assign_change, on reassign in a change round when the change has none; saved on the change) |
| artist_accept, artist_decline (reason), start | assigned artist | |
| submit | assigned artist | `comment?`, `link?` → `versionLabel` R{rev}.S{n} |
| manager_approve, manager_reject (reason) | manager | |
| pmt_approve | PMT | |
| pmt_request_changes (reason), post_completion_change (reason) | PMT | `deadline?`, `description?`, `link?`, `quantity?`, `changeTypeIds?` → new revision + CR number |
| accept_change | manager | `complexity` required (item 159, the change's own difficulty) |
| manager_raise_change (reason) | manager | item 160: from PMT_REVIEW / COMPLETED, same body as pmt_request_changes; opens the next version, `requesterCheck: 'waiting'` |
| stop_change (reason) | manager | item 160: only through `/changes/:id/dispute-decision` (a change the requester said is not genuine, also after the start) |
| hold (reason), resume, cancel (reason) | manager | |

The answer to every transition is `{ from, to, transition, rowVersion, ... }`. Send the new `rowVersion` with the next action.

## One change (item 96, v0.62.0)
| Method | Path | Notes |
|---|---|---|
| GET | /changes/:id | `:id` = change public_id or number. Same access as the task. Returns `change` (+ `number`, `version` "v2", `path` = `/tasks/<task uuid>/v<n>/changes/<uuid>`), `revision`, this round's `submissions`, `decisions`, `assignments`, `history`, `chain` (Task, Change 1, Change 2 … with `selected` / `current`), `is_current`, `artist`, `task`. PMT: no artist names. |
| GET / POST | /changes/:id/comments | The change's own comment thread (the task thread = round 1). |

## First time right + Repeat (items 81, 86, v0.63.0)
| Method | Path | Notes |
|---|---|---|
| GET | /datatable/admin/first-time-right/data | Grid protocol. One row per manager-approved round; summary: rounds, ftr, ftr_pct, rework_rounds, pmt_rounds, by_artist, by_division. Admin / manager / lead (scoped); others 403. |
| GET | /datatable/admin/brand-report/data | item 176: grid protocol. One row per DONE round (new task or change with an end date, not cancelled): brand, on_time (On time / Late / No deadline), days_late, changes_asked (new tasks), deadline, end_date, division, task type, project. Summary: rounds, brands, projects, on_time, late, on_time_pct, by_brand [{ brand, projects, tasks, changes, done, on_time, late, no_deadline, on_time_pct, avg_days_late, avg_changes }] (from the filtered rows). Admin all, manager / lead scoped; others 403. Logged DATA.REPORT_VIEWED |
| GET | /datatable/admin/brand-report/export | item 176: same filters, xlsx with sheets "By brand" + "Work". Logged DATA.REPORT_EXPORTED (resource brand_report) |
| GET | /datatable/admin/change-reasons/data | item 177: grid protocol. One row per DONE change (V2+, end date, not cancelled): change_no, change_types ("A, B" or "Type not given"), asked_by (Requester review / Requester after completion / Manager), reason, brand, division, task_type, artist (whose work was changed = who did the round before), done_by, end_date. Summary: changes, tasks, by_type (each type of a change counts), by_brand, by_artist, by_division, by_asked [{ name, changes, pct }]. Admin all, manager / lead scoped; others 403. Logged DATA.REPORT_VIEWED |
| GET | /datatable/admin/change-reasons/export | item 177: same filters, xlsx: By change type, By brand, By artist, By division, By asked by, Changes. Logged DATA.REPORT_EXPORTED (resource change_reasons) |
| POST | /work-requests | Optional `repeatOf` (old project public_id or id): logged as `repeat_of` in the create audit row; 404 if the user cannot see it. |

## Task templates (item 78, v0.64.0)
| Method | Path | Notes |
|---|---|---|
| GET | /work-requests/:id/task-templates | The project team's templates with their tasks (+ suggested_deadline). Needs task.create on the project. |
| POST | /work-requests/:id/task-templates | `{ name, description?, items: [{ title, taskTypeId, complexity?, quantity?, deadlineDays?, description? }], templateId? }` (templateId = replace). 409 TEMPLATE_NAME_TAKEN. |
| POST | /work-requests/:id/tasks/from-template | `{ templateId, tasks: [{ title, taskTypeId, complexity, quantity?, deadline?, assigneeUserId?, description? }] }`: all checked first, then each made like "Add task". |
| DELETE | /task-templates/:id | Hides the template (tasks made from it stay). |
| GET | /task-templates | Item 98: templates of my teams (task.create grants; tenant scope = every creative team). `?q=` name, `?divisionId=`. Returns `{ items: [{ ..., division_name, used_count, created_by_name, updated_by_name, tasks: [] }], teams: [{ id, name }] }`. 403 without task.create. |
| GET | /task-templates/task-types?divisionId= | The task types a template of that team may use. 403 if not my team. |
| GET | /task-templates/:id | One template with its tasks (id or public_id). |
| POST | /task-templates | `{ divisionId, name, description?, items: [...] }` a template without a project (divisionId may be left out when I have one team). 409 TEMPLATE_NAME_TAKEN. |
| PUT | /task-templates/:id | `{ name, description?, items }` replaces name / description / tasks; the team stays. Logged TASK_TEMPLATE.SAVED (`updated: true`). |

## Manager reopen (item 97, v0.69.0)
`POST /work-requests/:id/transitions/manager_reopen` `{ rowVersion, reason }`: COMPLETED -> IN_PROGRESS (task.create on the project's team, reason required, PMT mailed). `POST /work-requests/:id/tasks` and `/tasks/from-template` on a COMPLETED project reopen it first (optional `reopenReason`).

## Comments peek (item 100, v0.68.0)
`GET /work-requests/:id/comments`, `/tasks/:id/comments`, `/changes/:changeId/comments` answer `unread` (comments of others after my read marker in this thread). `?peek=1` = do not mark the thread as read (used while the Comments box is closed).

## Project tracker (item 85, v0.66.0)
`GET /work-requests/:id` also returns `can_add_task` (v0.66.1: may this user add tasks / save templates on this project) and `tracker`: `{ steps: [{ key, label, done_at, expected?, note, state }], now, stopped, needed_by, expected_delivery, delivered_on, late, tasks: { total, approved, waiting_review } }`.
- Steps: `request`, `accepted`, `in_work` (first task started), `review` (first work approved by the manager, sent to the PMT), `delivered` (project completed).
- `state`: done / now / todo / stopped (sent back, on hold, cancelled, rejected, draft). Review stays "now" while work waits for the PMT.
- `expected_delivery` = latest task deadline (else the needed-by date). `late`: `past_due` or `planned_after_due`.

## List order, pins, "waiting for me" (D-031, D-032)
Both lists answer `{ items, total, limit, offset }`. Each row has `pinned`, `my_turn`, `status_label`, `waiting_on`.
Default order: **my pins → waiting for me → open → latest activity** (`updated_at`). `sort=newest` = plain newest first.
- `turn=mine`: only rows where the next step is mine (requester for DRAFT/DEFERRED; managers for REQUESTED / MANAGER_ACCEPTED / UNASSIGNED / MANAGER_REVIEW / CHANGES_REQUESTED / CHANGE_ACCEPTED; assigned artist while working; PMT for PMT_REVIEW). Admin grants do not count.
- `pinned=true`: only my pins.

| Method | Path | |
|---|---|---|
| GET | /me/summary | menu badges `{ myTurn: { workRequests, tasks }, pendingRequests, pinned, unreadNotifications }`. item 222: `pendingRequests` = projects I may see that are REQUESTED or DEFERRED (the rows of the Requests "Acceptance pending" tab); the manager Requests badge uses it |
| GET | /me/feedback-due | item 145: `{ items: [{ kind: output / project, ask_id, id, request_no, title, task_no, task_title, change_no, later_left, prompt }] }`; `id` = project, `prompt: true` = the form opens by itself now. `/me/summary` has `feedbackDue` (all) and `feedbackPrompt` |
| GET | /me/feedback | what I gave (outputs + projects), averages, what is still due |
| POST | /feedback-asks/:ask_id | feedback on one approved task or change `{ rating: 1-5, comments? }`. Requester or leave backup only. 409 `ALREADY_GIVEN` |
| POST | /work-requests/:id/feedback | project feedback `{ ratingQuality, ratingTimeliness, ratingCommunication: 1-5, qualityComment?, timelinessComment?, communicationComment?, comments? }`. 409 `ALREADY_GIVEN`, 422 `NOT_COMPLETED` |
| POST | /feedback-asks/:ask_id/later, /work-requests/:id/feedback/later | "Later": `{ later_left }`, comes back the next day (India). After 3 times 422 `NO_LATER_LEFT`. Logs `FEEDBACK.POSTPONED` |
| GET | /work-requests/:id/feedback/ask | item 146: what can be asked by hand on an old D-Map project: `{ requester: { name, active }, project: { state }, outputs: [{ revision_id, task_no, task_title, change_no, ..., state }] }`, state = given / asked / not_completed / can. Admin, Creative Head, manager of the vertical (not a Creative Lead) |
| POST | /work-requests/:id/feedback/ask | `{ project?: true, revisionIds?: [], note? }` asks the requester by hand. 403 `feedback.ask`, 409 `NOT_ASKABLE`, 422 `REQUESTER_INACTIVE`. Logs `FEEDBACK.ASKED`, bell to the requester |
| GET | /feedback/to-ask?q= | old D-Map completed projects without feedback or ask, in my scope (max 200) |
| POST | /feedback/ask | `{ workRequestIds: [] (max 50), note? }` asks project feedback for many; returns `{ asked, skipped }` |
| GET | /me/updates?afterId= | live check every 30 s (D-035): `{ summary, latestId, items }`. `items` = my in-app notifications with id > afterId (max 10, newest first); no afterId = `items: []`. Not logged when OK, does not refresh the idle timer |
| GET | /work-requests, /tasks: `phase=<key>[,<key>]` `overdue=true` `waiting=pmt\|manager\|artist\|none` | item 107: filter by the one status and the second status. Rows (and the project / task page) have `phase`, `phase_label`, `overdue`, `days_overdue` |
| GET | /me/updates?watch=<project id> | adds `watch: { id, step }`; `step` is the number of the last step of the project. Another number = something changed. Missing when the person may not see the project |
| GET | /pins | `{ workRequests: [...], tasks: [...] }` (only what I can still see, newest pin first). Tasks have `current_revision_no` (2+ = change) and `change_public_id` (item 149) |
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
| GET | /me/away | item 146: `{ canSet, divisions, leads, current, maxHours, covering, done }` (manager: own Away + leads to choose; lead: what they cover; done = what leads did for me, last 7 days) |
| POST | /me/away | manager: `{ leadUserIds: [], hours? (1-168) or untilDate? (YYYY-MM-DD, max 7 days), note? }`. Replaces a running Away. 400 invalid, 403 not a manager. Logs `ACCESS.AWAY_SET`, tells the leads |
| POST | /me/away/end | "I am back". 409 `NOT_AWAY`. Logs `ACCESS.AWAY_ENDED` |
| DELETE | /me/covers/:id | the absent PMT (or `user.manage`) removes a backup. Logs `ACCESS.COVER_REMOVED`, tells the backup |

While a cover runs, the backup's grants include `{ role_code: 'PMT', scope_type: 'requester', scope_id: <absent id>, cover: 'pmt_backup' }`. A Creative Lead covering a division where all managers are on leave gets `{ role_code: 'MANAGER', scope_type: 'division', cover: 'manager_leave' }`.

## Team projects, preview, cancel, delete (2026-12-08)

| Method | Path | Notes |
|---|---|---|
| GET | /team/projects?status=open\|all&q= | projects of my division(s) (PMT: raised from it; creative: worked on by it; admin: all) with tasks_running, changes_running, tasks_done, managers |
| GET | /tasks?kind=task\|change | Tasks (round 1) or Changes (round 2+); every list returns `kinds: { task, change, taskTurn, changeTurn }` |
| GET | /work-requests/:id | + `changes[]` (every change round: change_no, task, revision_no, reason, deadline, requested_by_name, status, current), `view_only` (a teammate's project not handed over to me), tasks `changes_count`. Tasks carry `kind` (task / change), `row_version`, `completed_at` (project page lists + PMT approve on the row) |
| GET | /tasks/:id | + `kind`, `changes` (who asked, when, reason, deadline, types, files, `current`) |
| GET | /tasks/:id | + `my_part` (`current` / `former` / null) and `now_with` (name of the artist who has it now; "Creative team" for a PMT). History rows of assign / reassign / assign_change carry `given_to`, `taken_from`, `first_by` (`{id,name}`; null for a PMT) |
| GET | /attachments/:id/download?inline=1 | preview: png, jpg, gif, webp, pdf, mp4, webm, mov, mp3, wav, ogg, m4a only (415 `NO_PREVIEW` otherwise) |
| POST | /tasks/:id/transitions/withdraw_change | `{ rowVersion, reason }`: take back a change asked after completion (before the manager accepts) |
| DELETE | /work-requests/:id | soft delete, `{ reason }` required; `work_request.delete` (manager, admin). Its tasks are soft-deleted too |
| DELETE | /tasks/:id | soft delete, `{ reason }` required; `task.delete` (manager, admin) |

PMT-only users never get artist names (task list / detail, request detail, comments, files say "Creative team").

## Other
| Method | Path | |
|---|---|---|
| GET | /workflow | states (labels, colours, whose queue) + user transitions, used to build UI buttons |
| GET | /notifications?limit= | my bell; item 163: each item has `card` { heading, sub, what, meta, extra } (same layout as the push alert; null = show title) |
| POST | /notifications/:id/read | |
| POST | /notifications/read-all | mark all my in-app notifications read → `{ marked }` |
| POST | /notifications/:id/clear | removes one from my bell → `{ cleared }` (0 when it is not mine) |
| POST | /notifications/clear-all | `{ upToId? }` clears my bell, up to this id → `{ cleared }`. Rows stay in the database (`cleared_at`) |
| GET | /reference/:type | active rows for dropdowns (divisions, request-types, task-types, change-types, departments, ...). Any signed-in user |

## Admin
Users, roles + grants, master data and manager handover: see **docs/ADMIN_API.md** (`/admin/...`).

## Comments + files
Comments on requests / tasks (internal or for all parties, edit history, hide) and file upload / download / share with PMT: see **docs/COLLABORATION.md**.

## Logs
Audit / login / security / API / error / data-access logs, export, security summary, retention (`/admin/logs/...`): see **docs/LOG_VIEWER.md**.

## Leaves
Record / edit / list leaves, team view, KPIs, export, "Leave applied" email (`/leaves...`): see **docs/LEAVES.md**.

## TAT report
| Method | Path | Notes |
|---|---|---|
| GET | /reports/tat | `from, to` (YYYY-MM-DD, max 366 days), `divisionId`, `complexity`; returns summary (+ by_complexity), byArtist, byManager, byPmt, tasks (max 500, `totalTasks`). Not for PMT (403). `format=csv` = Excel (report.export, DATA.REPORT_EXPORTED) |

## Work reports
Daily work report: own / team entries, export (`/work-reports...`): see **docs/WORK_REPORTS.md**.

## Dashboard (legacy admin panel, item 36)
Pages: `GET <app>/admin/<page>`, e.g. `/digilabs/dmap/admin/overview` (public HTML, CSP with script hashes; item 124). The old `GET <api>/datatable/admin/<page>` answers 301 to it. Data: `/datatable/admin/...` behind sign-in, PMT-only users 403. Same JSON as legacy (`data`, `recordsTotal`, `recordsFiltered`, `summary`). Roles: Super Admin (TENANT / PLATFORM_ADMIN), manager / lead, others.
| Method | Path | Notes |
|---|---|---|
| GET | /datatable/admin/filter-options, /whats-new/data, /overview/data | shared lists, What's new (docs/CHANGELOG.md), Overview |
| GET | /datatable/admin/{clients,workrequesttasks,taskdetails,issuedetails}/data | grids (`page, limit, search, sort, filters`); cost columns Super Admin only |
| GET / PUT / DELETE | /datatable/admin/... edit / cancel / delete routes | go through the normal services (rules + logs) |
| GET / POST / PUT / DELETE | /datatable/admin/leaves/{data,users,division,logs}, /leaves/data/:id | logs = Super Admin; `POST leaves/upload` 422 NOT_AVAILABLE |
| GET | /datatable/admin/work-report/{options,data,export,export-pivot} | export = xlsx; pivot = Super Admin |
| POST / PUT / DELETE | /datatable/admin/work-report/data[/:id] | `division_id: 'operational'` = operational task |
| GET | /datatable/admin/master/{meta,:key,:key/:id} | managers view only (no people setup) |
| POST / PUT / DELETE | /datatable/admin/master/:key[/:id] | Super Admin; DELETE 422 KEEP_MASTER_ROWS (set inactive) |
| GET / POST / PUT | /datatable/admin/master/requests[/:id], /master/requests/alerts | change requests (manager -> Super Admin); reject needs a reason |
| GET / POST | /datatable/admin/reports/{data,action/:action,highlight/upload,generate,download,img} | weekly report per division (Super Admin: all creative, manager: own); upload max 6 images |
| GET | /datatable/admin/feedback/data | Super Admin |
| GET / POST / PUT / DELETE | /datatable/admin/master-card/{data,financial-years,upload,:id} | rate card, Super Admin; upload csv / xlsx; progress SSE `GET /datatable/admin/master-card/upload/progress/:jobId` |

## Dashboard
Overview numbers, scope-filtered (`/dashboard`): see **docs/DASHBOARD.md**.

## Universal search (item 55)
| Method | Path | Notes |
|---|---|---|
| GET | `/search?q=&type=&limit=` | Needs `search.global`. `q`: at least 2 letters (max 100). `type`: `projects`, `tasks`, `files` or `people` (only that group). `limit`: per group, default 6, max 25. Returns `{ q, projects[], tasks[], files[], people[], total, limit }`. Same visibility as the lists: files not shared with PMT are hidden from PMT, a PMT never sees artists, `people[].canOpen` = the member page may be opened. Logs `DATA.SEARCH_PERFORMED` (counts only). |

## Comments list (item 56)
| Method | Path | Notes |
|---|---|---|
| GET | `/me/comments?view=&limit=&offset=` | `view`: `to_me` (others' comments on projects I raised, tasks given to me, threads I wrote in), `all`, `mine`. `limit` default 30, max 100; `more` = older ones exist. Items: `id, body` (first 400 chars, `long`), `visibility, createdAt, edited, mine, author{id,name,role}, requestId, requestNo, requestTitle, taskId, taskNo, taskTitle`. Same rules as the comment thread (internal only for the creative side, hidden left out, PMT sees artists as "Creative team"). Logs `DATA.REPORT_VIEWED` (`comments_feed`). |

| POST | `/me/comments/read` | Mark all comments as read (item 58). Returns `{ unread }`. Logs `COMMENT.READ` when something changed. |

Unread (item 58): items of `/me/comments` have `unread` (others' comments on my work newer than my read markers) and the response has the total `unread`. `/me/summary` has `unreadComments`. Listing a project's or task's comments (`GET /work-requests/:id/comments`, `/tasks/:id/comments`) marks that thread as read.

`GET /search` also returns `comments[]` (same item shape; `type=comments` for only that group).

## Field force
Activities, doctors, field users, uploads (`/field/...`) and the field-app login (`POST /salesusers/sales_login`, `GET /salesusers/sales_activities`): see **docs/FIELD.md**.

## Background jobs + emails
Scheduled jobs, outbox, retry, email delivery log (`/admin/jobs/...`): see **docs/WORKERS.md**.

## What's new (item 101)
| Method | Path | Notes |
|---|---|---|
| GET | /me/whats-new | `{ current, seen, popup, unseen: [release], releases: [release] }`; release = `{ version, date, title, items: [{ title, text, link }] }`, only the items for my role(s). First time: last 3 releases. |
| POST | /me/whats-new/seen | `{ version }` "Got it": kept on the user (never goes back); logged WHATS_NEW.SEEN. 400 when not x.y.z. |
| POST | /me/whats-new/shown | item 223: the window was shown now: `users.whats_new_shown_on` = today (India); `{ shownOn, changed }` (changed false = already shown today). `GET /me/whats-new` then has `popup: false, shownToday: true` for the rest of the day. Logged WHATS_NEW.SHOWN. `/me/summary` has `whatsNewDue` (1 from 09:00 India when the window is due) so an open D-Map shows it at 09:00. |

## Old files not brought over (v0.74.1)
| Method | Path | Notes |
|---|---|---|
| POST | /attachments/:publicId/reupload | multipart `file`. Only for a migrated file whose bytes are missing (`missing: true` in the file list). Anyone with `attachment.upload` on that project / task who sees the file: PMT (own project), manager / lead / admin and (item 188) the artist (own tasks + project files). Same file type as the record (400), same checks (413 / 422), 409 when the file is there. Same record gets the bytes. |
| POST | /attachments/:publicId/replace | item 226: "Change file". multipart `file` + `reason` (required, max 200). Who: the uploader, the task's manager / lead / head for an artist's file, admin; at any step. 200 `{ id, publicId, name, size, replaced, downloadPath }`. 400 no reason, 403 not allowed. |
| DELETE | /attachments/:publicId | `{ reason }` required. Item 226: same rights as replace, at any step; 409 `LAST_FILE` for the only file of a delivery with no link. File lists add `can_edit` per file. |
`GET /attachments/:publicId/download` of a missing old file: 410 `FILE_MISSING`. File lists add `missing` per file and `canReupload`.

## Who uploads where (item 193, v0.137.0; assets item 201, v0.141.0)
`POST /work-requests/:id/attachments` and `POST /tasks/:id/attachments`:
- ASSETS: a project asset (no task) or a change asset (`change_reference`). Anyone of the project adds them any time.
  - On the project: PMT `pmt_upload` / `request_brief` / `comment`; creative side `other` (project asset) / `comment`, + `request_brief` by the manager who owns the project.
  - On a task with `assetOf: 'project'`: saved as a PROJECT asset (no task): PMT -> `pmt_upload`, creative side -> `other` (or `request_brief` / `pmt_upload` given). Another `assetOf` value or a non-asset purpose: 400. Logged `after.asset_of = 'project'`, `after.from_task_id`.
  - `change_reference`: `changeRequestId` required (400) and a change of this task (400). Any person of the project (was: only the change's requester).
- PMT on a task (no `assetOf`): only `change_reference` or `comment`; else 403 `UPLOAD_BLOCKED` (reason `wrong_side_area`). The PMT adds no output.
- A creative-side asset is not shared with the requester until the manager shares it.
- Admin: no limit. Every refusal: ATTACHMENT.UPLOAD_FAILED + SECURITY.UPLOAD_BLOCKED.
- `GET /tasks/:id/attachments?with=project_assets`: the task's files + the project's assets (no task; `pmt_upload`, `request_brief`, `other`), same visibility rules.
- Item 204: `?with=project_assets` also returns the change assets (`change_reference`) of every task of the project. Every attachment row has `change_revision_no`, `change_task_title`, `change_task_no` (null when not a change asset). A change asset is checked on the project for view / download.
- Item 204: `GET /work-requests` and `GET /tasks` take `memberId` (projects / tasks / changes the user is or was assigned to). `q` also matches the requester's (PMT) name; on `/work-requests` also the project number and title. `GET /work-requests/filter-options` adds `members: [{ id, name }]` (active creative users of the divisions where I am manager / lead / head).
- Item 209: with `personId`, `GET /tasks?show=` tasks_running | changes_running | in_review | due_today | due_week | overdue (the person has the task now: pending / accepted assignment; same rule as `/team` numbers) and `GET /work-requests?show=` open_projects | waiting_projects (projects they asked for).
- Item 208: with `personId` of a creative teammate (shared team), an ARTIST's `GET /tasks` and `GET /work-requests` also list that person's tasks / projects. Every `/tasks` row has `can_open` (false = shown locked).
- Item 207: `GET /work-requests/:id` adds `team_peek` (an artist reading their team's project from My Team: `view_only` too). On such a project `GET /work-requests/:id/attachments` marks task output `name_only: true` with `downloadPath: null`, `links: []`, `canShare` / `canReupload` false.
- Item 206: `GET /work-requests` and `GET /tasks` take `personId`: projects the person asked for (requester) or works / worked on (any assignment), and the tasks / changes of those. Same visibility as the list.

## Big files in parts (item 191, v0.136.0)
Upload: start -> parts in order -> save through the NORMAL upload route with header `X-Upload-Id` (no multipart body; the form fields as JSON).
| Method | Path | Notes |
|---|---|---|
| POST | /uploads | `{ name, size, fingerprint? }` -> 201 `{ uploadId, name, size, chunkBytes (5 MB), receivedBytes, status }`. Refused before any byte: wrong type 422, over the limit 413 (logged like any refused upload). The same fingerprint (name\|size\|lastModified) of an unfinished upload of mine within 24 h = that upload again, with what the server has. At most 20 unfinished uploads a person (409 `TOO_MANY_UPLOADS`). Logged ATTACHMENT.UPLOAD_STARTED. |
| PUT | /uploads/:uploadId/chunk?offset=N | Body = raw bytes, `Content-Type: application/octet-stream`, at most `chunkBytes`. Must start at `receivedBytes` (409 `CHUNK_OFFSET`, `details.receivedBytes`); a part sent twice is fine. Last part -> `status: COMPLETE`. Someone else's upload: 404 (+ SECURITY.SCOPE_VIOLATION). Older than 24 h: 409 `UPLOAD_CLOSED`. |
| GET | /uploads/:uploadId | `{ receivedBytes, size, status }` (own uploads only). |
| DELETE | /uploads/:uploadId | Cancel: parts deleted, ATTACHMENT.UPLOAD_CANCELLED. |
| POST | (any upload route) + header `X-Upload-Id` | `/work-requests/:id/attachments`, `/tasks/:id/attachments`, `/attachments/:publicId/reupload`, `/attachments/:publicId/replace`, `/brands/assets`. Permission checked first, then the joined file goes through every check as a multipart file. 409 `UPLOAD_INCOMPLETE` (parts missing), 409 `UPLOAD_USED` (saved already). The upload log has `in_parts: true`. |

Download: `GET /attachments/:publicId/download` and `GET /brand-assets/:publicId/download` accept `Range: bytes=a-b` -> 206 + `Content-Range: bytes a-b/total` (`Accept-Ranges: bytes` on every answer); a part outside the file -> 416 `BAD_RANGE`. Logged once per download (the whole file or the part that starts at byte 0). `X-Checksum-SHA256` = the whole file.

## Pins on images (item 84)
| Method | Path | Notes |
|---|---|---|
| GET | /attachments/:publicId/annotations | `{ image, items: [{ publicId, pinNo, x, y, body, visibility, author: { id, name, side }, createdAt, resolved, resolvedAt, resolvedBy, canDelete }], canAdd, canInternal }`. Same view rules as the file; internal pins only for the creative side; the PMT sees an artist as "Creative team". Not an image -> `image: false`. |
| POST | /attachments/:publicId/annotations | `{ x, y, body, visibility? }` x / y = 0-100 (% of the image), body max 1000, visibility `all_parties` (default) / `internal` (creative side). Needs comment.create on the task / project. Images only (400). 201 `{ publicId, pinNo, visibility }`. Bell: ANNOTATION.CREATED (no email). |
| POST | /annotations/:pinId/resolve, /annotations/:pinId/reopen | Mark done / open again (comment.create). 409 when already so. |
| DELETE | /annotations/:pinId | The author, or a comment moderator (403 otherwise). Soft delete. |
File lists (`GET /tasks/:id/attachments`, `/work-requests/:id/attachments`) add `pins` and `openPins` per file (the pins the caller can see).

## Brand library (item 87)
| Method | Path | Notes |
|---|---|---|
| GET | /brands?q= | `{ items: [{ brand, assets, projects, lastAt }], canUpload }`: brands of the projects I can see + every brand with files; brands with files first. |
| GET | /brands/assets?brand= | `{ brand, items: [{ public_id, category, title, description, original_name, mime_type, size_bytes, uploaded_at, uploaded_by_name, downloadPath, canEdit }], canUpload, categories }` (brand matched without case). |
| POST | /brands/assets | multipart: `file` + `brand`, `category` (logo, font, guideline, template, image, other), `title?` (file name when empty), `description?`. PMT + managers / leads only (403 before any byte is received). Same checks as project files (413 / 422). |
| PATCH | /brand-assets/:publicId | `{ title?, category?, description? }` uploader, manager / lead or admin. 409 when nothing changed. |
| DELETE | /brand-assets/:publicId | `{ reason? }` uploader, manager / lead or admin. Soft delete. |
| GET | /brand-assets/:publicId/download | `?inline=1` = preview (images, PDF, video, audio). Logged in data_access_logs (resource brand_asset). Never expires. |

## Artist on a project (item 102, v0.75.0)
- `GET /work-requests` for an artist: only projects with a task they are / were assigned to (any division).
- `GET /work-requests/:id`: `artist_view` (true for an artist), `tasks[].can_open`, `changes[].can_open` (false = another person's task; its page answers 403).
- `GET /work-requests/:id/attachments` for an artist: project files + own tasks' files.

## Holidays, optional leaves, leave backup (item 168, v0.119.0)
- `GET /holidays?year=&kind=` (everyone), `POST /holidays` `{ date, name, kind: regional|optional }`, `DELETE /holidays/:id` (Super Admin).
- `POST /holidays/import` (multipart `file`, sheets Regional + Optional; `?apply=1` saves, else a preview) and `GET /holidays/template?year=` (Super Admin).
- Only regional holidays are days off (lead times, start dates, reminders, leave days). Optional ones: any 3 a year per person.
- Leaves: `backupUserId` in `POST /leaves` / `PATCH /leaves/:id`; `GET /leaves/backups`, `GET /leaves/optional-days`. Details: **docs/LEAVES.md**.
- Item 169: `GET /leaves/today` (anyone signed in) → `{ date, items: [{ userId, name, dayType, from, to, away }] }`: who is on leave / WFH / short hours today (India date); `away` false for WFH and Short Hours. No reason or remark.
- Item 169: every NEW or CHANGED work date must be a working day (not Saturday, Sunday or a regional holiday): task / change `deadline` (create, assign, accept change, `PUT /tasks/:id/deadline`, templates), `expectedDeadline` (sister vertical), `executionDate` (go live) and the manager's `dueDate` on `/work-requests`, and the dates of `/admin/correct/*`. Else 400 with the day named ("6 Mar 2027 is a Saturday. Choose a working day, for example 8 Mar 2027."). A date already saved and sent again unchanged is accepted. The assign list (`/work-requests/:id/people`-style lists) also gives `leave_type` and `leave_today`; `/team` members give `leave_today`.

## Item 172
- `GET /reference/project-types` items have `taskTypes: [name]` (Master data link project type → task types).
- `GET /admin/users/export?q=&role=&divisionId=&status=` → xlsx of the Users list (same filters, max 5000), logged `DATA.LIST_EXPORTED`.

## Item 179: monthly summary
No new endpoint. New job `monthly_summary` (Dashboard > Jobs, "Run now" works like the other jobs) and event `DIGEST.MONTHLY`.

## Support: report an issue (item 213, v0.149.0)
Everyone signed in. The support team = Help required people + Super Admin.
- `GET /support/me` → `{ isSupport, maxFiles: 3, maxFileMb: 10, types }`.
- `POST /support/tickets` (multipart): `description` (10-3000 chars, required), `urgency` (`normal` | `blocked`), `pagePath`, `pageTitle`, `context` (JSON text; only a fixed list of keys is kept: browser, screen, viewport, url (secrets in the link hidden), last error id / code / status / path ...; the server adds `appVersion` and `roles`), `files` (0-3 pictures: png, jpg, jpeg, webp, 10 MB each, real-content check). → 201 `{ publicId, ticketNo: 'SUP-2026-000001', status, message }`. 400 / 413 / 422 `UPLOAD_BLOCKED` / 429 `TOO_MANY_ISSUES` (5 an hour per person).
- `GET /support/tickets?scope=mine|all&status=OPEN|IN_PROGRESS|RESOLVED|not_resolved&urgency=&q=&limit=&offset=` → `{ items, total, counts, isSupport }`. `scope=all` only for the support team (403), logged `DATA.REPORT_VIEWED` (resource `support_tickets`).
- `GET /support/tickets/:publicId` → issue + `replies` (messages and status steps) + `screenshots` (`downloadPath`) + `context` (support team only) + `can { reply, setStatus, reopen }`. Not your issue and not support → 404.
- `POST /support/tickets/:publicId/replies { body }` → 201. A support reply on an OPEN issue makes it IN_PROGRESS.
- `POST /support/tickets/:publicId/status { status, note }`: support team any status (RESOLVED needs a note); the person only RESOLVED → OPEN within 7 days, with a note (else 403 / 422 `REOPEN_TOO_LATE`).
- `GET /support/files/:publicId/download[?inline=1]`: the person + support team (logged `DATA.ATTACHMENT_DOWNLOADED`, resource `support_file`).
- Dashboard page `/admin/support` (Support issues) for the support team; a row opens the issue in D-Map (`/support/<publicId>`).


## D-Map helper: chat bot (item 214, v0.150.0)
Everyone signed in. Rule-based, read only; every answer uses the same visibility rules as the lists (a PMT never sees artist names).
- `GET /assistant/hello` → `{ name, kind: artist | manager | pmt, line, stats: [{ label, n, tone, q }] (4 per role, only those the person has the permission for), counts: { waiting, overdue, dueToday, dueSoon }, cards (top 4), chips (role + permission) }`.
- `POST /assistant/ask { q }` (1-300 characters, English or Hinglish words) → `{ intent, text, stats, cards: [{ type, title, sub, meta, tone, link, rank? }], chips: [{ label, q }], link: { label, href } | null, action: 'report-issue' | null }`. 400 when empty / too long.
  - intents: `today`, `overdue`, `due_today`, `soon`, `to_start`, `sent_back`, `review`, `requests`, `not_assigned`, `need_details`, `my_tasks`, `projects`, `done`, `team`, `leave`, `best`, `holidays`, `manager_of_me`, `profile`, `contacts` (action `help-contacts`), `notifications`, `pinned`, `whatsnew`, `status`, `code` (a WR- / TK- / TSK- / CR- number), `how`, `issue`, `greet`, `thanks`, `search`. Typing mistakes: "I think you mean …". Role + permission gate: another role's question → "That is for …"; missing permission → "You do not have access to that" (no data).
  - `best`: projects with tasks completed in the last 90 days; score 0-100 = 25% on time (completed on or before the deadline, the Dashboard rule) + 25% fewest changes + 25% most work (work count) + 25% fastest requester approval after the manager approval; top 5.
- Both logged `DATA.REPORT_VIEWED` (data_access_logs, resource `assistant`, filters `{ intent, question }`).
