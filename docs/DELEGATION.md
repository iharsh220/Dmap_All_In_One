# Task to another division's manager (items 26-28)

User's words (2026-12-08): a project can need work from two divisions (e.g. Design & Graphics + Web Application).
The manager who accepted the request is the **project manager**. They can give a task to the manager of another
division, who becomes the **task manager** and gives it to one of their own artists. A project can have several managers.

## Who does what

| Step | Project manager (project's division) | Task manager (task's division) |
|---|---|---|
| See the task, its files, comments, project | yes | yes |
| Give the task to another team (`delegate`) | yes | no |
| Give it back (`give_back`) | yes | yes |
| Assign / change the artist, accept a change, hold / resume | no (once given) | yes |
| Approve or send back the artist's work | yes | yes - **one approval is enough** (item 18) |
| Cancel / delete the task | yes | yes |

- Only a MANAGER / CREATIVE_LEAD with `task.assign` on **another division of the same department** can take it.
- The task's artist must belong to the task's division (`task.accept` there).
- The PMT side is unchanged: the PMT sees manager names (not artists) and approves as usual.

## Steps and states

| Step | From | To |
|---|---|---|
| `delegate` | UNASSIGNED / ASSIGNED / CHANGE_ACCEPTED | UNASSIGNED (the artist, if any, is taken off) / CHANGE_ACCEPTED |
| `give_back` | same | same |

`delegate` sets `tasks.handling_division_id` = the task manager's division and `responsible_manager_id` = the task
manager, and adds a `work_request_managers` row with that `division_id`. `give_back` puts both back to the project's
division and project manager; the task manager leaves the manager list when they handle no other task of the project.

## How access works (code)

- `wrs.taskScope(wr, task, projectSide)`: the scope record lists the task's division and, when `projectSide`, the
  project's division too (`rbac` checks any of them). `TASK_SIDE_ONLY` in task.service = steps only the task's side may do.
- `wrs.viewScope(wr)`: the project counts for every division that handles one of its tasks (task manager opens the project).
- Lists: `rbac.scopeFilter(..., { taskAlias: 't' })` (tasks of my division or of my projects), `{ taskOnly: true }` for
  "my turn" on assign / accept change, `{ wrDelegated: 'wr' }` for project lists.
- Task detail returns `delegated`, `handling_division`, `project_division`, `task_manager_name`, `can_delegate`, `can_assign`
  (buttons only; the server checks every step again).

## Logs (item 28)

- `status_history` + `audit_logs` rows `TASK.DELEGATED` / `TASK.GIVEN_BACK` with metadata
  `delegated_to {id, name, division}`, `delegated_by`, `from_division`, `to_division` / `given_back_by`, `task_manager`, `back_to`.
- Timeline line: "To Neha Kapoor · Shoot team · from Graphic"; give back: "From the Shoot team · back to Manoj Gupta".
- Notifications: the task manager when given the task; the project manager + task manager when it is given back.

## API

- `GET /work-requests/:id/task-managers` -> `{ items: [{ id, name, role_code, division_id, division, open_tasks, on_leave }] }`
- `POST /tasks/:id/transitions/delegate` `{ rowVersion, managerUserId, divisionId?, reason? }`
- `POST /tasks/:id/transitions/give_back` `{ rowVersion, reason? }`
- `GET /work-requests/:id`: `managers[]` now has `division`, `role` ('project' | 'task'); task rows have `delegated`,
  `handling_division`, `task_manager_name`.

## Live database

`database/patches/2026-12-09_task_delegation.sql` (2 event codes + 6 workflow steps, no table change).
