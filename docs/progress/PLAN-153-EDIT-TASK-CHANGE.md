# Item 153 + 154: managers edit a task or a change; internal work is chosen at approval; "Done internally" tag everywhere

Built in 0.108.0 (2026-12-22). **No database change, no patch** (uses the existing `TASK.UPDATED` event and `tasks.is_internal` from item 151).

User request (2026-12-22):
- "Manager ne task diya to task and changes ko editing option do, kyonki maine task de diya but bhul gaya internal mark karna. Editing me fir se kar sakta hu sara details jab task or changes assign karte vaise hi."
- "Jo internal hai vo dikhna chahiye task par, outside task list hai, udhr jitni jagah hoti udhr."
- "Jab task assign karta hai tab upar hi de do, 'Who will do it' ke upar internal work wala, and highlighted hona chahiye taki samjhe ki ye click kar sakte hai."

## A. Edit task (task page, next to Pin)
- Who: everyone with "edit task" on that task = the task's Manager, Creative Head, admin, a Creative Lead in scope. Not the requester, not the artist. Not on a cancelled task, not on an earlier version page.
- Fields: **Internal work** (on top, see item 156 below), task name, task type (the team's types), how many, difficulty, instructions.
- **Reason required** (max 500).
- Person and deadline keep their own buttons ("Give to someone else", "Change deadline"), each with its own reason and log, as before.

## B. Edit change (change page, current change only)
- Fields: what has to change, instructions. Reason required. Not for cancelled / rejected changes.

## C. Logs (every edit)
- Audit `TASK.UPDATED` with before / after of each changed field, changed fields, reason, who, role (change edit: action `update_change`).
- Task timeline step `task_edited` ("Details changed by the manager"): reason + one line per field ("How many: 1 → 3").
- Bell to the artist and the managers. The requester gets nothing, and never sees `task_edited` steps (task timeline, project Updates).
- An old open page cannot overwrite a newer change (409).

## D. Item 154 (user 2026-12-22): internal work is chosen when the manager approves
User: "Manager ko chahiye ke bhale PMT ko task dikhe, but jab manager approve kare tab usko dena chahiye internal hai ki nahi. Task banane par nahi dena." Answers: after an internal approval the requester still sees the task ("Done internally"); the choice is only at approval (not on create, not in Edit task).
- New task form: no "Internal work" box (Edit task has it again: item 156). Every new task starts as normal work (`is_internal = 0`; an `internal` field sent by an old page is ignored).
- The requester sees every task while it runs (project page, lists, search, pins, comments, Updates), as any other task.
- Manager review: one button **"Approve & send to requester"**. Item 155 (user 2026-12-22, "Approve as internal button nai dena, panel open hoga tab internal check mark de do"): the panel that opens has a tick **"Internal work"** at the top (only while the task never went to the requester). Ticked: the file choice is hidden, a "Done internally" note shows, the button reads "Approve as internal" and sends `manager_complete`. Not ticked: normal approval with the chosen files. The bulk approve on the project page has no tick (open the task for internal work).
- "Approve as internal": task COMPLETED, `is_internal = 1`, no review / feedback for the requester. The requester gets a bell "Done internally: <task>. Nothing for you to check." (event `REVIEW.APPROVED_INTERNAL`, bell only, no email). On the requester's task page: a "Done internally" note, no deliveries, no decisions, no files.
- "Send to requester" stays for an internal approval pressed by mistake (item 151).
- Tag (grey lock chip): "Internal" for a marked task before approval (creative team only), "Done internally" after the internal approval (everyone). On: task page, change page, project page task and change rows, My work / Tasks lists, Home "On hold by you", pinned rows, team member page, top search. Dashboard: "Internal Work" column (item 151).

## E. Item 156 (user 2026-12-22): the internal tick in "Edit task"
User: "Manager ke edit par bhi internal nikal sakte ho ya add kar sakte ho, vo bhi update kar do."
- Before the approval: tick = a mark (`is_internal = 1`); the approve panel then opens with "Internal work" already ticked. Untick = normal work again. The requester sees the task either way; the mark is shown only to the creative team.
- Approved without the tick ("Approve and send"): the mark is cleared (`is_internal = 0`).
- Approved internally ("Done internally"): untick = the "Send to requester" step after the save (same reason, its own log `REVIEW.SENT_TO_REQUESTER`, requester review with every file of the last version).
- Work that went to the requester: the tick is greyed ("already went to the requester"); the API answers 422 `NOT_INTERNAL`.
- Logged as every edit: `TASK.UPDATED` (is_internal before / after) + timeline "Internal work: no → yes".

## API
- `PUT /tasks/:id/details` `{ title?, taskTypeId?, quantity?, complexity?, description?, internal?, reason (required), rowVersion }` -> `{ changed, rowVersion, sentToRequester? }`.
- `PUT /changes/:changeId/details` `{ changeReason?, description?, reason (required) }`.
- `GET /tasks/:id` adds `can_edit` and `internal_switch` (`ok` | `send` | `sent`; null for the requester).
- `/pins`, `/team/members/:id`, `/search` task rows carry `is_internal`.

## Migration
Nothing to migrate: old tasks have `is_internal = 0`. Tasks made with the old "Internal work" box and not yet approved count as marked: the approve panel comes ticked; nothing to fix.
