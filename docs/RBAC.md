# RBAC: scoped roles, permissions and manager succession

Legacy DMap authorized by **job title id** (`checkRole([1,2,3])` on `job_role.id`) plus personal ownership checks. The revamp replaces that with **scoped, effective-dated role grants**. Nothing is hard-coded to a user id.

## 1. Four separate ideas

| Idea | Table | Question it answers |
|---|---|---|
| Team membership | `division_members` | Which team does this person belong to? (HR fact, effective-dated) |
| Access scope | `user_role_scopes` | What may this person **see and do**, **where**, **from when to when**? |
| Operational responsibility | `work_request_managers`, `tasks.responsible_manager_id`, `task_assignments` | Who must act on this record **now**? |
| Historical identity | actor columns + `audit_logs` + `status_history` | Who actually did it? **Never rewritten** |

Because these are separate, replacing a manager only changes grants and responsibilities. Old approvals still show the old manager's name.

## 2. Roles (system, seeded)

| Code | Allowed scopes | Legacy equivalent |
|---|---|---|
| `PLATFORM_ADMIN` | platform | none (SaaS operator) |
| `TENANT_ADMIN` | tenant | job_role 1 Super Admin |
| `MANAGER` | tenant, division, project | job_role 2 Creative Manager |
| `CREATIVE_LEAD` | division, project | job_role 3 Creative Lead |
| `CREATIVE_HEAD` | tenant | none (new, 2026-12-16) |
| `ARTIST` | division, project | job_role 4 Creative User |
| `PMT` | tenant, department, division, project | job_roles 5-22 (Marketing, Medical, Legal, CQA, CComm, BE, IBU, Leadership requesters) |
| `AUDITOR` | tenant, department, division | none (new) |
| `VIEWER` | tenant, department, division, project | none (new, e.g. leadership read-only) |
| `FIELD_USER` | division | legacy `sales` users |

Tenants can add custom roles (`roles.tenant_id` set) and give them any permissions. `job_roles.default_role_code` only **suggests** a role when an admin creates a user. It grants nothing by itself.

## 3. Permission matrix (seeded, editable by admin)

**2026-12-14 (D-041): `CREATIVE_LEAD` has every permission of `MANAGER`.** Where the table below shows a gap in the CREATIVE_LEAD column next to a ✓ for MANAGER, the lead now has it too.

**2026-12-22 (item 146, replaces part of D-041): a `CREATIVE_LEAD` has no manager decisions while a manager of the vertical is there.** Blocked for the lead: accept / defer / reject / cancel / delete requests, assign managers, create / update / assign / reassign / hold / cancel / delete tasks, manager review, accept / cancel changes, share or delete files. The lead gets the covering set back (accept, defer, task create / update / assign / reassign / hold, manager review, accept changes, share files; never delete, cancel or reject) while it covers: a manager tapped "Away" and chose this lead (`access_covers` `manager_away`), or a manager of the vertical is on leave today. A vertical without an active manager: its lead keeps every right of the role. Code: `cover.service.js` `LEAD_COVER` / `LEAD_BLOCKED`, `rbac.grants`. Covered actions carry `on_behalf_of` in `audit_logs` and `status_history`. Feedback by hand (`feedback.ask`): Super Admin, Creative Head, Manager only.

**2026-12-16 (D-042): `CREATIVE_HEAD` has every permission of `MANAGER`, in all verticals** (give the role with the scope "whole company"). It cannot change users, rights or holidays. When a Creative Head adds a task to a project that has a manager, that manager stays the project manager.

✓ = granted. `TENANT_ADMIN` has every permission except `tenant.manage`; `PLATFORM_ADMIN` has all.

| Permission | PMT | MANAGER | CREATIVE_LEAD | ARTIST | AUDITOR | VIEWER | FIELD_USER |
|---|---|---|---|---|---|---|---|
| dashboard.view, notification.view_own | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| search.global | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | |
| project.view | ✓ | ✓ | ✓ | | ✓ | ✓ | |
| project.manage | ✓ | | | | | | |
| work_request.view | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | |
| work_request.create / update_own / cancel / resubmit | ✓ | | | | | | |
| work_request.accept / defer | | ✓ | ✓ | | | | |
| work_request.reject / assign_manager | | ✓ | | | | | |
| task.view | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | |
| task.create / update / assign / reassign / hold | | ✓ | ✓ | | | | |
| task.cancel | | ✓ | | | | | |
| task.accept / decline / start / submit | | | | ✓ | | | |
| review.manager_decide | | ✓ | ✓ | | | | |
| review.pmt_decide | ✓ | | | | | | |
| change_request.create / cancel | ✓ | | | | | | |
| change_request.accept | | ✓ | ✓ | | | | |
| comment.view / create | ✓ | ✓ | ✓ | ✓ | view | view | |
| comment.view_internal | | ✓ | ✓ | ✓ | ✓ | | |
| comment.moderate | | ✓ | | | | | |
| attachment.view / download | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | |
| attachment.upload | ✓ | ✓ | ✓ | ✓ | | | |
| attachment.share_with_pmt | | ✓ | ✓ | | | | |
| feedback.create | ✓ | | | | | | |
| feedback.view | ✓ | ✓ | ✓ | | ✓ | ✓ | |
| report.view | ✓ | ✓ | ✓ | | ✓ | ✓ | |
| report.export | ✓ | ✓ | | | ✓ | | |
| user.view | | ✓ | ✓ | | ✓ | | |
| leave.view, work_report.view, weekly_report.view, rate_card.view | | ✓ | ✓ | work_report only | ✓ | | |
| weekly_report.manage | | ✓ | | | | | |
| work_report.create | | | | ✓ | | | |
| master_data_request.create | ✓ | ✓ | ✓ | ✓ | | | |
| audit.view | | ✓ (own scope) | | | ✓ | | |
| audit.export, security_log.view, settings.view, job.view, role.view | | | | | ✓ | | |
| field_activity.view, doctor.view | | | | | | | ✓ |

Sensitive permissions (`is_sensitive = 1`: user.manage, access.grant/revoke, role.manage, handover.manage, audit.*, settings.manage, org.manage, migration.run, ...) are admin-only by default.

## 4. How a permission check works (API contract)

A user may perform `P` on record `R` when there is an **active** grant (`revoked_at IS NULL`, `valid_from <= now`, `valid_to IS NULL OR > now`) whose role has `P` and whose scope covers `R`:

| Grant scope | Covers record when |
|---|---|
| tenant | `R.tenant_id` = grant tenant |
| department | division of `R` belongs to that department |
| division | `R.handling_division_id` **or** `R.requester_division_id` = scope_id (which side depends on role: manager/lead/artist → handling; PMT → requester) |
| project | `R.project_id` = scope_id |

Extra rules on top of scope:

- **Artist projects (user 2026-12-15)**: an artist sees only the projects that have a task they are / were assigned to (any division), not every project of the division (lists, search, pins, dashboard counts, brand list). On such a project page every task and change is listed, but only their own opens (`can_open`); others show "Not your task" and still answer 403. The project's Output / files list shows the project's own files + their own tasks' files.
- **Artist: files of the whole project (item 221, user 2026-12-31)**: on a project where the artist has a task, they see, preview and download the files / links of every task of it (read only; the tasks stay locked). See COLLABORATION.md > Files.
- **Artist**: sees tasks they are or were assigned to (`task_assignments`), plus records in their division scope only if the tenant enables it (default: own tasks). An assigned task opens **in any division**, even where the artist holds no ARTIST grant (item 57: legacy cross-division assignments, or the artist moved division). That reaches only that task, and only with the permissions of the ARTIST role. Being assigned before does not make someone assignable: a manager still picks only artists of the task's division.
- **Anyone who works on a task (item 194, user 2026-12-28)**: the same rule for a person of ANY role who is / was assigned to a task (e.g. a Content manager doing a task of a Graphic project, a sister-vertical task from the old D-Map). They see that task and its project (page + lists) and get only the ARTIST rights there (see, accept, start, submit, comment, files). Their own role's decisions (hold, assign, approve ...) still need their own scope: on another team's task they get 403. `/auth/me` adds `task.accept/decline/start/submit` for such a person so the work buttons show (only on tasks where they are the assignee).
- **Imported tasks**. A division manager recorded in `tasks.responsible_manager_id` can manage the imported task and open it from the project. Migration copied the project division to `TSK-LEG-` tasks. When those divisions still match and no delegation or return is recorded, use the latest artist's single active creative division for artist selection and task management. The latest assignment must be pending, accepted or completed. Item 205 (user 2026-12-29): as in the new flow, a manager who has the task herself also gets her manager rights there (assign, hold, check, approve; self approval is logged `self_approved`). A person in several teams: every team counts; for the artist list / task types the acting manager's own team is used, else the only one. Nothing found: the stored task division and existing manager permissions.
- **Team member's work (item 202, user 2026-12-28)**: a MANAGER / CREATIVE_LEAD / CREATIVE_HEAD (division or department grant) SEES a task that a creative member of their team (ARTIST / CREATIVE_LEAD / MANAGER / CREATIVE_HEAD grant in that division) is / was assigned to, in ANY division, and that task's project. Rights: `task.view`, `work_request.view`, `attachment.view`, `comment.view`, `comment.view_internal`, `comment.create` only. Without separate management rights, the task page is view only (`view_only` + `team_view`). On such a project they open their team's tasks + their own; the rest is marked "Not your task". Lists (Projects / Tasks) and My Team (team projects + a member's open tasks in any division) show this work. Checked after "my own assignment", so a manager who is assigned keeps the work buttons on their own task.
- **Artist: team projects from My Team (item 207, user 2026-12-29)**: an ARTIST (division grant) opens, read only, a project of their team (handling division = one of their creative divisions, or a creative member of those divisions is / was assigned to one of its tasks), also with no task of their own. Allowed: `work_request.view` (page + updates), project-level `attachment.view` / `attachment.download` (assets) and `comment.view`. Tasks do not open; task output files are listed by name only (`name_only`, download 403); no comment, upload, share or action. Only reached from My Team: the Projects lists / search keep the old artist rule. Grant via `team_peek`. Item 208: on a creative teammate's page (`personId`), the artist's lists also hold the teammate's tasks / changes (`can_open: false`, locked) and projects (open read only).
- **Support issues (item 213, user 2026-12-29)**: everyone signed in may report an issue (`POST /support/tickets`) and sees only their own issues (another person's issue = 404, logged `SECURITY.SCOPE_VIOLATION`). The **support team** = the people picked in Help required (`tenant_settings.help.contacts`, active users) + every user with `settings.manage` at tenant / platform level (Super Admin). Only they list every issue (`scope=all`, else 403), see the technical details D-Map added, and set the status. The person may reply and reopen their own resolved issue within 7 days. No new permission code; `/auth/me` returns `isSupport`.
- **D-Map helper (item 214, user 2026-12-29)**: everyone signed in. No new permission. Every answer is read through the existing rules: tasks = the task list (`task.view` scope, artists only their tasks, PMT without artist names), projects = `work_request.view` scope, team / leave = My Team (`team.service`), best projects = `work_request.view` scope. A project / task number the person cannot open = "could not find". Permission based: each quick button, number, how-to step and question type needs its permission (effective permissions as in `/auth/me`): requests = work_request.accept / task.create; not assigned, team, leave, best projects = task.assign; to start = task.start; sent back = task.submit; need details = work_request.create; approvals = review.*_decide / change_request.accept; "new request" steps = work_request.create / accept; hold = task.hold; reports = dashboard.view; search = search.global; Away = manager of a vertical. Role groups too: creative team / managers (Manager, Creative Lead, Creative Head, admin) / requesters.
- **PMT**: legacy rule kept: requester **or** colleague in the requester's division (`tenant_settings.workflow.pmt_scope = requester_division`).
- **Every list, search result, export and attachment download** applies the same filter server-side. Views do not.
- Denials are written to `security_events` (`SECURITY.PERMISSION_DENIED` / `SECURITY.SCOPE_VIOLATION`).

`v_effective_permissions` expands active grants into `(user, scope, permission)` rows for caching (Redis, invalidated on any grant change).

## 5. Manager succession / handover

1. Admin grants `MANAGER` on the division to the new manager (`ACCESS.GRANTED`). **From that moment** they see every current and historical record of the division (requests, tasks, revisions, attachments, reports, audit rows with `division_id`), because visibility follows the scope, not the person who did the work.
2. Admin creates a `handovers` row (`from`, `to`, scope, reason). The API lists every pending item of the old manager in that scope into `handover_items`: active `work_request_managers` rows, tasks where `responsible_manager_id` = old manager, open change requests.
3. On completion, in one transaction: each item's old row is released (`released_at`, `handover_id`), a new row is created for the successor, `tasks.responsible_manager_id` is updated, `status_history` + `ACCESS.HANDOVER_ITEM_TRANSFERRED` are written, and the handover becomes `COMPLETED` (`ACCESS.HANDOVER_COMPLETED`).
4. If `revoke_source_access = 1`, the old manager's grant for that scope is revoked (`ACCESS.REVOKED`). They keep access only through **another** still-valid grant.
5. Validation query 10 in `database/validation/001_schema_checks.sql` lists open requests with no active manager (orphaned work).

## 6. Decisions to confirm with the business

- **Creative Lead approval rights**: seeded close to manager (can accept/defer requests, create/assign tasks and approve/reject submissions) because legacy role 3 had the manager routes. Not given: reject request, add/release request managers, cancel task, moderate comments, export reports, edit weekly report, view audit. See `tenant_settings.workflow.creative_lead_can_review`.
- **PMT cross-division visibility**: seeded as legacy (own division colleagues). If PMT must see other divisions, grant additional division scopes; no code change needed.
- **Artist visibility** of colleagues' tasks in the same division: off by default.
