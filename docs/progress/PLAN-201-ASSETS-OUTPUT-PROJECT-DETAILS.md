# PLAN-201: Assets on every page, project details on the task page, Output by version

Written for: the D-Map team.

## Ask (user, 2026-12-28)
1. Assets uploaded by the requester are visible to every stakeholder on the project, task and change pages. The requester, the creative manager and the creative user add assets any time. Assets are tagged Project or Change.
2. (point 10) The project details are on each task page, because they are needed to do the task.
3. (point 11) Output, below Assets: per task, the latest version visible, earlier versions on click, in a list with useful information.

Decisions (user answers):
- A team asset reaches the requester only when the manager shares it.
- An asset is a project asset or a change asset. Task page: project assets. Change page: project + change assets.
- Task page: the full project details.
- Output on the project, task and change pages.

## Rules
| Asset | Stored as | Added from |
|---|---|---|
| Project asset | `task_id` NULL, purpose `pmt_upload` (requester), `request_brief` (manager's own project brief) or `other` (creative team) | project page, or a task page (`assetOf: 'project'`) |
| Change asset | purpose `change_reference` + `change_request_id` | change page (any person of the project), ask-for-changes dialog |

- The requester still cannot add output (work files) on a task.
- Visibility unchanged: the requester sees requester files + files the manager shared; an artist sees the project's files + their tasks' files.

## Backend
- `attachment.service.upload`: `assetOf` (only `project`), creative side may add `other` on the project, any person of the project adds change assets; logs `asset_of` / `from_task_id` / `change_request_id`.
- `attachment.service.list`: `?with=project_assets` on a task adds the project's assets.

## Frontend
- New `frontend/components/assetsOutput.js` (Assets card with tags + drop zone; Output card per task / version).
- New `frontend/components/projectInfo.js` (requester block, moved from the project page; `projectInfoCard`).
- Project, task and change pages use them. Change page: one Assets card instead of two.

## Migration data
No change needed: old project briefs are `request_brief` with no task (project assets); old PMT change files are `change_reference` (change assets); old deliveries are `submission` per revision (output versions).

## Tests
- "193/201": the team adds project assets; the PMT still cannot add files on a task.
- "201": change assets by requester, manager and artist; a task page adds project assets (no task; artist = not shared, requester = shared); `?with=project_assets` lists them; the requester does not see an unshared team asset.

## Not done here (ask)
- The change page has no separate "Project details" card (only the task page has it).
