# Admin API (phase 2, session 3, 2026-12-07)

Everything an organization admin needs to run DMap: users, roles and grants, master data, and manager handover.
All paths below sit under the API base (`/api` or `/digilabs/dmap/api`) and need `Authorization: Bearer <token>`.

**Rules for every admin write**
- The permission must be held at **tenant scope** (D-022). A division-scoped grant is not enough: a manager with `user.view` can list the users of their own divisions, but cannot create or change anyone. A refusal is `403` + a `SECURITY.PERMISSION_DENIED` / `SECURITY.SCOPE_VIOLATION` row.
- Nothing is hard-deleted. Users are soft-deleted, master rows are deactivated, and grants are revoked with a reason.
- Every change writes an `audit_logs` row with actor, role and scope, before/after values, changed fields and reason.
- Errors use the same shape as the rest of the API: `{ error: { code, message, details[], requestId } }`.

Code: `backend/src/routes/admin.routes.js`, `backend/src/services/admin/*.service.js`.

## Users (`user.view`, `user.manage`, `user.unlock`, `user.reset_password`)

| Method | Path | Body / query | Notes | Event |
|---|---|---|---|---|
| GET | `/admin/users` | `q, status, role, divisionId, limit (≤200), offset` | Tenant scope: everyone. Division scope (managers): members of their divisions only. Answers `{ items, total }`. | - |
| GET | `/admin/users/:id` | | Profile + active grants + current divisions + active session count | `DATA.USER_VIEWED` |
| POST | `/admin/users` | `name*, email*, phone, userType, departmentId, jobRoleId, designationId, locationId, temporaryPassword, divisionIds[], grants[{role, scopeType, scopeId, validFrom, validTo, reason}]` | Email must match `auth.allowed_email_domains` (@alembic.co.in). Without `temporaryPassword`, one is generated and returned **once** as `temporaryPassword` (D-023). The user must change it at first login. | `USER.CREATED` (+ `ACCESS.GRANTED`, `USER.DIVISION_MEMBER_ADDED`) |
| PATCH | `/admin/users/:id` | any profile field | Answers `{ changed: [...] }`. An email change is checked against the allowed domains. | `USER.UPDATED` |
| POST | `/admin/users/:id/deactivate` | `reason*` | Signs the user out everywhere. Refused for yourself and for the last active Admin. | `USER.DEACTIVATED` |
| POST | `/admin/users/:id/activate` | `reason` | Also clears the lockout. | `USER.ACTIVATED` |
| DELETE | `/admin/users/:id` | `reason*` | Soft delete: revokes every grant, ends memberships, signs out. Refused for yourself and for the last Admin. | `USER.DELETED`, `ACCESS.REVOKED` |
| POST | `/admin/users/:id/unlock` | | Clears failed logins and the lock. Answers `409` if the user is not locked. | `AUTH.ACCOUNT_UNLOCKED` |
| POST | `/admin/users/:id/reset-password` | `temporaryPassword, reason` | Sets a new temporary password (returned once if generated) and signs the user out everywhere. Not for yourself: use change password. | `USER.PASSWORD_RESET_BY_ADMIN` |
| POST | `/admin/users/:id/revoke-sessions` | `reason` | Signs the user out on every device. | `AUTH.SESSION_REVOKED` |
| POST | `/admin/users/:id/divisions` | `divisionId*, isPrimary` | Team membership (HR fact). This is not access: access comes from grants. | `USER.DIVISION_MEMBER_ADDED` |
| DELETE | `/admin/users/:id/divisions/:divisionId` | `reason*` | | `USER.DIVISION_MEMBER_REMOVED` |

## Roles and grants (`role.view`, `access.grant`, `access.revoke`)

| Method | Path | Body | Notes | Event |
|---|---|---|---|---|
| GET | `/admin/roles` | | System roles and tenant roles, with allowed scopes and permission codes | - |
| GET | `/admin/permissions` | | Permission catalog | - |
| GET | `/admin/users/:id/grants` | `?history=true` | Active grants; with `history`, revoked ones too (who, when, why) | - |
| POST | `/admin/users/:id/grants` | `role*, scopeType*, scopeId, validFrom, validTo, reason` | `scopeType`: tenant, department, division, project. The role must allow that scope (for example, ARTIST only at division or project). A duplicate active grant gives `409`. Only a platform admin can grant platform access. | `ACCESS.GRANTED` |
| POST | `/admin/grants/:grantId/revoke` | `reason*` | The last active Admin grant cannot be revoked (`422 LAST_ADMIN`, D-024). | `ACCESS.REVOKED` |

Permissions are checked live on every request, so a grant or revoke takes effect on the user's next call. They do not need to sign in again.

## Master data (`org.manage`, `catalog.manage`)

`:type` is one of the following.

| `:type` | Fields (`*` = required on create) | Permission | Events |
|---|---|---|---|
| `departments` | `name*, description, sortOrder` | org.manage | `ORG.DEPARTMENT_CREATED / _UPDATED` |
| `divisions` | `departmentId*, name*, code, description, divisionKind (creative/business/support), sortOrder` | org.manage | `ORG.DIVISION_CREATED / _UPDATED / _DEACTIVATED` |
| `locations` | `name*, locationType (HO/HQ/Field/Other), description` | org.manage | `ORG.LOCATION_CHANGED` |
| `designations` | `name*, category*` | org.manage | `ORG.DESIGNATION_CHANGED` |
| `job-roles` | `title*, departmentId, level, description, defaultRoleCode` | org.manage | `ORG.JOB_ROLE_CHANGED` |
| `request-types` | `name*, description, sortOrder` | catalog.manage | `CATALOG.REQUEST_TYPE_CHANGED` |
| `project-types`, `task-types`, `change-types` | `name*, description, quantification` | catalog.manage | `CATALOG.*_TYPE_CHANGED` |

| Method | Path | Notes |
|---|---|---|
| GET | `/admin/master/:type` | `?status=active|inactive&q=` (all rows, for the admin screens) |
| POST | `/admin/master/:type` | `201`. A duplicate name gives `409` (task type names may repeat, as in legacy). |
| PATCH | `/admin/master/:type/:id` | Only the changed fields are written and logged. |
| POST | `/admin/master/:type/:id/deactivate` | `reason*`. Old records keep their link. |
| POST | `/admin/master/:type/:id/activate` | |
| PUT | `/admin/master/request-types/:id/divisions` | `{ divisionIds: [...] }` replaces the creative divisions that handle the request type (routing of new requests). Event: `CATALOG.MAPPING_CHANGED` with the added and removed ids. |
| GET | `/reference/:type` | **Any signed-in user.** Active rows only (`id, name` + a few fields) for dropdowns. For `request-types` each row also has `divisionIds`. |

## Manager handover (`handover.manage`), RBAC.md §5

1. Grant the new manager `MANAGER` (or another role with `work_request.accept`) on the scope first. Without it the draft is refused with `422 SUCCESSOR_NO_ACCESS`.
2. `POST /admin/handovers` `{ fromUserId*, toUserId*, scopeType (default division), scopeId*, reason*, revokeSourceAccess (default true) }` creates a **DRAFT** and lists every pending item of the old manager in that scope:
   - `work_request_manager`: active manager rows on open requests;
   - `task_responsibility`: open tasks where the old manager is `responsible_manager_id`;
   - `change_request`: open change requests on those tasks (they follow the task).

   Only one draft may exist per manager and scope (`409`). Event: `ACCESS.HANDOVER_STARTED`.
3. `GET /admin/handovers/:id` shows the draft with its items (request no / task no / CR no).
4. `POST /admin/handovers/:id/complete` runs as one transaction:
   - The item list is refreshed: work finished since the draft becomes `SKIPPED`, and new work is added.
   - Old manager rows are released (`released_at`, `handover_id`) and new rows are created for the successor. `tasks.responsible_manager_id` moves to the successor (`row_version` + 1).
   - Each item writes `status_history` (entity `handover`) and `ACCESS.HANDOVER_ITEM_TRANSFERRED`.
   - If `revokeSourceAccess`, the old manager's grants on **exactly** that scope are revoked (`ACCESS.REVOKED` with `handover_id`). They keep any other grant.
   - Both managers get a notification (plus an outbox row for mail). Event: `ACCESS.HANDOVER_COMPLETED`.
5. `POST /admin/handovers/:id/cancel` `{ reason* }` works on a DRAFT only. Event: `ACCESS.HANDOVER_CANCELLED`.
6. `GET /admin/handovers?status=&userId=` lists handovers.
7. Item 99 (Dashboard > Setup > Handover page):
   - `GET /admin/handovers/overview`: `items` (per person + team: projects / tasks / changes still open, `active`, `still_manager`, `needs_handover`), `teams` (per team: `managers` who can take over now, `others` of the team who would get a role first), `history` (last 50).
   - `GET /admin/handovers/preview?fromUserId=&divisionId=`: what would move (nothing is written), with request / task / change numbers.
   - `POST /admin/handovers/run` `{ fromUserId*, toUserId*, divisionId*, reason*, revokeSourceAccess (default true), grantRole? (MANAGER | CREATIVE_LEAD) }`: gives the role first when the new person has none on that team (`ACCESS.GRANTED`), then draft + complete in one go (a failed complete cancels the draft). The PMT of every moved project gets `WORK_REQUEST.MANAGER_CHANGED`; the new person's mail lists the moved items.
   - Division scope: tasks and changes follow the task's team (`tasks.handling_division_id`).

History is never rewritten. Who did a past action stays the old manager. Visibility follows the scope, so the successor sees all past records of the division from the moment of the grant.

## Tests
- `npm run test:api`: 138 checks in total, 61 of them for this API. The checks cover: email domain, temporary password never logged, scope refusals, duplicate 409, platform guard, last-Admin guard, self-action guard, reset signs out, inactive login refused, unlock, soft delete, master CRUD + routing + reference lists, and the full handover with refresh, revoke, notifications and status_history.
- Postman: folder `07 Admin` (single requests), scenarios **E** (user lifecycle, grants, master data) and **F** (handover). Both clean up after themselves. newman: 80 requests / 107 assertions / 0 failures.

## Invite / set-password links (D-029, 2026-12-07)
- `POST /admin/users` with `"sendInvite": true`: no `temporaryPassword` in the answer. Instead `invite: { sent, reason?, purpose, expiresAt }`. The user gets a one-time link by email (7 days).
- `POST /admin/users/:id/send-password-link { reason? }` (`user.reset_password`):
  - sends `invite` (never signed in) or `password_reset` (24 h);
  - closes older links;
  - the current password keeps working until the link is used.
- Public, rate limited:
  - `POST /auth/password-link/check { token }` answers `{ valid, purpose, name, email (masked), expiresAt }`;
  - `POST /auth/password-link/use { token, newPassword }` sets the password and signs out every session.
- `sent: false` + `reason` when mail is off (`mail_disabled`), the address is not in the allow list, `FRONTEND_URL` is missing, or there is an SMTP error. Send a new link once fixed.
