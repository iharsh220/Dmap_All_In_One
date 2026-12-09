# Workflow and state machine

> **Item 45 (v0.37.0) hold with limits:** work request `hold` (MANAGER_ACCEPTED / IN_PROGRESS → ON_HOLD, reason, holds every open task, ids kept in the log metadata `held_task_ids`), `resume` (→ status_before_hold, resumes only those tasks), `keep_hold` (ON_HOLD → ON_HOLD, reason, max `workflow.hold_max_extensions` = 3 per item, counted from status_history), `cancel` from ON_HOLD. Task: `hold` also from MANAGER_REVIEW / PMT_REVIEW / CHANGES_REQUESTED, `keep_hold`; `resume` refused while the project is on hold. Permission `task.hold`.

PMT → Manager → Artist → Manager → PMT, repeated until final approval. The allowed moves are **data** (`workflow_states`, `workflow_transitions`, seeder 004). The API refuses anything not listed and logs `SECURITY.INVALID_TRANSITION`.

## 1. Identity model: one task, many revisions, many submissions

```
Task TSK-2026-000456  (id never changes)
 ├─ Revision R1  origin=original
 │    ├─ Submission R1.S1  -> manager REJECTED (reason)        -> rework
 │    └─ Submission R1.S2  -> manager APPROVED -> PMT CHANGES_REQUESTED (reason)
 ├─ Revision R2  origin=change_request  (CR-2026-000078, reason, change types)
 │    └─ Submission R2.S1  -> manager APPROVED -> PMT APPROVED  => task COMPLETED
```

- Legacy `tasks.version` V1 and `issue_assignments.version` V2, V3... become `task_revisions.revision_no` 1, 2, 3.
- Nothing is overwritten: submissions, decisions and comment bodies are immutable (triggers).
- Original work and change requests are told apart by `task_revisions.origin`.
- Each revision can have different artists (`task_assignments.revision_id`).

## 2. Task states

| State | Waiting on | Meaning |
|---|---|---|
| UNASSIGNED | manager | Task exists, no active artist (created empty, or artist declined) |
| ASSIGNED | artist | Artist must accept |
| ARTIST_ACCEPTED | artist | Accepted; starts manually or by the 00:01 job when `start_date <= today` |
| IN_PROGRESS | artist | Working |
| MANAGER_REVIEW | manager | Submission waiting for manager |
| MANAGER_REWORK | artist | Manager rejected with reason |
| PMT_REVIEW | pmt | Manager approved; PMT decides |
| CHANGES_REQUESTED | manager | PMT asked for changes (new revision opened) |
| CHANGE_ACCEPTED | manager | Manager accepted the change; must assign |
| ON_HOLD | none | Paused; `status_before_hold` restores |
| COMPLETED | none | PMT final approval (a later change request can reopen) |
| CANCELLED | none | Terminal |

```mermaid
stateDiagram-v2
  [*] --> UNASSIGNED: create_unassigned
  [*] --> ASSIGNED: create_assign
  UNASSIGNED --> ASSIGNED: assign
  ASSIGNED --> ARTIST_ACCEPTED: artist_accept
  ASSIGNED --> UNASSIGNED: artist_decline (reason)
  ARTIST_ACCEPTED --> IN_PROGRESS: start / auto_start
  IN_PROGRESS --> MANAGER_REVIEW: submit
  MANAGER_REVIEW --> MANAGER_REWORK: manager_reject (reason)
  MANAGER_REWORK --> MANAGER_REVIEW: submit (next S#)
  MANAGER_REVIEW --> PMT_REVIEW: manager_approve
  PMT_REVIEW --> COMPLETED: pmt_approve
  PMT_REVIEW --> CHANGES_REQUESTED: pmt_request_changes (reason)
  COMPLETED --> CHANGES_REQUESTED: post_completion_change (reason)
  CHANGES_REQUESTED --> COMPLETED: withdraw_change (reason; only a change asked after completion, 2026-12-08)
  CHANGES_REQUESTED --> CHANGE_ACCEPTED: accept_change
  CHANGE_ACCEPTED --> ASSIGNED: assign_change
  ASSIGNED --> ASSIGNED: reassign (reason)
  COMPLETED --> [*]
```

`hold` / `resume` are allowed from every active state; `cancel` (reason) from every non-terminal state. `reassign` is allowed from ASSIGNED, ARTIST_ACCEPTED, IN_PROGRESS, MANAGER_REWORK.

## 3. Work request states

DRAFT → REQUESTED → (DEFERRED ↔ REQUESTED) → MANAGER_ACCEPTED → IN_PROGRESS (first task) → COMPLETED (all live tasks completed). REJECTED and CANCELLED are terminal. A change on a completed task moves the request `COMPLETED → IN_PROGRESS` (`reopen`, system).

## 4. Change request states

OPEN → ACCEPTED → IN_PROGRESS → RESOLVED; OPEN → REJECTED; OPEN/ACCEPTED/IN_PROGRESS → CANCELLED. The reason is mandatory (CHECK constraint).

## 5. What every transition must do (API contract)

In **one DB transaction**:

1. Load the row `FOR UPDATE`; compare `row_version` with the client's (409 if different).
2. Find the `workflow_transitions` row for (entity, code, current state). Missing → 422 + `SECURITY.INVALID_TRANSITION`.
3. Check `permission_code` against the caller's **scoped** grants (see [RBAC.md](RBAC.md)). Missing → 403 + `SECURITY.PERMISSION_DENIED`.
4. Check prerequisites (reason present if `requires_reason`; current submission; assignment exists ...).
5. Write the business rows (submission, review decision, change request, assignment ...).
6. Update status, `row_version = row_version + 1`.
7. Insert `status_history` and `audit_logs` (`audit_event_code` of the transition) with the same `correlation_id`.
8. Insert `notifications` + `outbox_jobs` for `notify_target` (dedupe key = event + entity + revision + recipient).
9. Store the idempotency key result.

After commit, a dispatcher pushes outbox rows to Redis. If Redis is down they stay `PENDING` and the `outbox_dispatch_sweep` cron sends them later, so no notification is lost.

## 6. Guards enforced by the database itself

| Risk | Guard |
|---|---|
| Two managers approve the same submission | `UNIQUE (submission_id, stage)` on `review_decisions` |
| Approving an old submission | trigger: `submission_id` must equal `tasks.current_submission_id` |
| PMT decides before manager | trigger: needs an `approved` manager decision on that submission and task in `PMT_REVIEW` |
| Wrong decision for a stage | CHECK: manager → approved/rejected; PMT → approved/changes_requested |
| Reject / change request without reason | CHECK on `review_decisions.reason` and `change_requests.reason` |
| Editing history | triggers on `submissions`, `review_decisions`, `status_history` |
| Duplicate notifications / jobs | `UNIQUE (tenant_id, dedupe_key)` |
| Double submit | `UNIQUE (task_id, idempotency_key)` on submissions |

## 7. Legacy status mapping (for the migration tool, to verify on real data)

| Legacy | New |
|---|---|
| work_requests `draft / pending / accepted / assigned / in_progress / completed / rejected / deferred / cancelled` | DRAFT / REQUESTED / MANAGER_ACCEPTED / IN_PROGRESS / IN_PROGRESS / COMPLETED / REJECTED / DEFERRED / CANCELLED |
| tasks `pending` or `assigned` | ASSIGNED |
| tasks `accepted` | ARTIST_ACCEPTED |
| tasks `in_progress` + review_stage `not_started` | IN_PROGRESS |
| tasks any + review_stage `manager_review` | MANAGER_REVIEW |
| tasks any + review_stage `pm_review` | PMT_REVIEW |
| tasks any + review_stage `change_requested` | CHANGES_REQUESTED |
| tasks `completed` or review_stage `final_approved` | COMPLETED |
| tasks `deferred` | ON_HOLD |
| tasks `rejected` | MANAGER_REWORK if a later submission exists, otherwise UNASSIGNED (**verify**) |
| tasks `cancelled` | CANCELLED |
| issue_assignments `m_pending` / `m_accepted` / `u_pending` / `u_accepted` / `in_progress` / `completed` / `rejected` / `on_hold` / `cancelled` | change request OPEN / ACCEPTED / ACCEPTED / IN_PROGRESS / IN_PROGRESS / RESOLVED / REJECTED / (task ON_HOLD) / CANCELLED |
| task_review_history `manager approved / change_request` | review_decisions manager approved / rejected |
| task_review_history `project_manager approved / change_request` | review_decisions pmt approved / changes_requested |


## Cancel and take back (2026-12-08, D-040)
- Project: PMT **or manager** cancels (reason required); open tasks and their open changes are cancelled too.
- Task: manager cancels (reason required); its open change request becomes CANCELLED with the same reason.
- Change asked after completion: the PMT (or manager) can take it back (`withdraw_change`, reason required) while the manager has not accepted it yet; the task is COMPLETED again on its previous round. A change asked during review cannot be taken back this way: the manager cancels the task instead.
- Live patch: `database/patches/2026-12-08_cancel_rights.sql`.

## Flow rule on every screen (user 2026-12-08, item 17)
PMT -> manager -> artist -> manager -> PMT. Enforced in the API:
- PMT never assigns (no task.assign) and never sees artist names (`rbac.hidesArtists`, "Creative team").
- PMT task detail: `submissions` = only those the manager approved (forwarded); manager `rejected` decisions and the `manager_reject` reason are left out.
- Artist comments are always `internal`; internal comments never notify the PMT side (requester + leave backups).
- Notifications per step follow `workflow_transitions.notify_target` (submit -> manager, manager_approve -> PMT, ...).
- A colleague PMT without a handover may only view + comment (see 0.23.0).

## Task to another division's manager (2026-12-09, items 26-28)
Steps `delegate` / `give_back` (UNASSIGNED, ASSIGNED -> UNASSIGNED; CHANGE_ACCEPTED -> CHANGE_ACCEPTED). The task manager
(other division) assigns the artist, accepts changes, holds; the project manager keeps view, approve, cancel, take back.
One manager approval is enough. Details: [DELEGATION.md](DELEGATION.md).
