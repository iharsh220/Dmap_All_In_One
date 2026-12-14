# PLAN-96: Own page for every change (/changes/<public_id>) + the chain of changes

Status: **DONE v0.62.0 (2026-12-14)**. No DB patch. API 981/981, Chrome 1366 + 390.

## What the user asked (2026-12-14, Hinglish)
"Work request me task and changes hai. Task open par proper task open hota hai jisme uske related changes dikhte hai.
Vaise hi changes ke click par bhi task open ho raha. Mujhe chahiye: task ke open par task, uska details, task me kitne
changes uska list. Jo change par click kiya vo change open hona chahiye, uska details, uske aaghe kitne changes aaye,
fir uske aaghe ... kitna tree hai vaise chahiye. Browser par aana chahiye /change/public_id.
Abhi task ke click par pura details aa raha, but personal changes par dekhna to nai dekhne mil raha."

## Today (v0.61.2)
- Project page, tab Changes: a click on a change opens the TASK page (`/tasks/<uuid>`), which shows all rounds together.
- There is no page for ONE change; you cannot see just that change's details.

## Wanted
1. **Task page** (`/tasks/<uuid>`): the task's own details (round 1) + a list "Changes on this task (N)": change no., what was asked,
   by whom, when, status, who did it; each row opens the change page.
2. **Change page** (`/changes/<uuid>`, change_requests.public_id) for ONE change:
   - what was asked (reason, change types, reference files, deadline), by whom (PMT / manager), when;
   - who did it (artist), start / end date, work pages, its submissions + files, manager / PMT decisions, its comments;
   - status and the action bar for that change (accept, assign, submit, approve ... as today);
   - **the chain:** the change before it and every change after it, as a tree:
     Task → Change 1 → Change 2 → Change 3 ... (where you are is marked; each step opens its page);
   - a link back to the task and the project.
3. Project page Changes tab: a click opens `/changes/<uuid>` (not the task).
4. Bell / email links of change steps point to the change page.
5. The browser always shows the UUID (rule of 2026-12-14).

## How (draft)
- Data is there: change_requests (public_id, revision_id, parent_change_request_id for legacy chains), task_revisions (one per round:
  start / end date, deadline), submissions + review_decisions by revision_id, attachments with change_request_id / submission_id.
- API: `GET /changes/:id` (public_id or number) -> the change + its revision's submissions, decisions, files, dates, assignment, comments,
  and `chain` (all changes of the task in order: revision 2, 3, ... with the current one marked). Same access rules as the task
  (rbac task.view on the task scope; PMT never sees artist names).
- The chain is the task's rounds in order (R2, R3 ...); for legacy data parent_change_request_id is used when it is set.
- Frontend: new page `pages/changeDetail.js`, route `/changes/:id`; task page lists its changes; project Changes tab links to it.
- Actions on the change page = the task's transitions while that change is the current round (older changes are read-only).
- Tests (API: access, chain order, PMT hides artist names, numeric id -> works) + Chrome 1366 + 390, docs.

## Decided by the user (2026-12-14)
1. **URL = `/tasks/<task uuid>/<version>/changes/<change uuid>`** ("task/uuid/{change ka version}/changes/uuid"):
   the task's UUID, the version of that change (e.g. `v2`, `v3` = the task round it opened), then the change's UUID.
   Example: `/tasks/690dc05b-.../v3/changes/1f2e...`. The task page stays `/tasks/<task uuid>`.
   An old / short link (`/changes/<uuid>` or a number) opens the change and swaps the address bar to the full URL.
2. **Comments: every change has its OWN thread** ("comment me har ek ka individual rahega, keep this into mind").
   The task page thread = the task (round 1) only; each change page = that change's comments only.
   The table comments already has change_request_id + revision_id, so no DB change is needed for this; old comments written
   during a change round are shown on that change (by revision / time), the rest stay on the task.

## Log
- 2026-12-14: listed from the user's request.
- 2026-12-14: user decided the URL (/tasks/<uuid>/<version>/changes/<uuid>) and one comment thread per change.
- 2026-12-14 (afternoon): BUILT v0.62.0.
  - backend: `services/change.service.js` (get / find / pathOf), route `GET /changes/:changeId`; comment.service: `/changes/:changeId/comments`
    (change thread = change_request_id OR same round without a change id; task thread = round 1; new task comments get round 1);
    notify.publicLink: `/changes/<id>` and task links of a change round -> full change URL (#parts stay on the task);
    task get: changes carry public_id; tasks list: change_public_id; project changes: public_id.
  - frontend: `pages/changeDetail.js` (routes `/tasks/:id/:version/changes/:changeId` + `/changes/:changeId`), task page "Changes on this task (N)",
    "Open this change" in the orange box, project Changes tab + Tasks / My work lists link to the change page; CSS in app.css.
  - tests: 10 API checks (item 96). Chrome: chg96.js at 1366 + 390 (manager + PMT).
  - Note: legacy chains (parent_change_request_id) follow round order; fine as every legacy change has its own round.
