# Item 151: internal work (approved by the manager, not for the requester)


> **Changed by item 154 (0.108.0, 2026-12-22):** there is no "Internal work" box on create any more, and the requester sees every task. The manager chooses at review: "Approve & send to requester" or "Approve as internal". After "Approve as internal" the requester sees the task as "Done internally" (bell, no files). See `PLAN-153-EDIT-TASK-CHANGE.md` part D. The text below is the first version.

Built in 0.106.0 (2026-12-22). **Patch: `database/patches/2026-12-22_internal_tasks.sql`, after `2026-12-22_feedback_ask_manager_away.sql`, before the new version starts.**

User request (2026-12-22): a project (for example "Video Framer": HTML, Node.js backend, MySQL database) has several tasks, but the requester only needs one output (the website URL). Internal work should be approved by the manager and completed without the requester; changes come on the final task. "Kardo implement jaisa thik lage."

## What the team does
- **Add task > My team:** new tick **"Internal work"** (the requester does not see this task).
- **Manager review** of a task that never went to the requester: new button **"Approve only (internal)"**. The task is approved and **Completed**. For a task ticked "Internal work" this button comes first; "Check and approve" (send to the requester) stays as the other choice.
- **"Send to requester"** on a completed internal task: if the requester should see it after all, their normal review starts with every file and the link of the last version. The task is not internal any more.
- Who: everyone with the manager review right (Manager, Creative Head, admin, Creative Lead while covering, item 146). The creative user submits as usual.

## What the requester sees
- Nothing of internal work: not on the project page, not in task lists, search, comments or files, no bell and no mail. Opening its link gives "not found".
- No feedback and no QC questions are asked for internal work.
- The final task goes to them as before; changes come on that task.

## Rules
- "Approve only" only for work that never went to the requester (no earlier "Check and approve", no requester decision, no change asked). Else 422 `NOT_INTERNAL`.
- The project completes when every task is done, internal ones included (so it waits for open internal work).
- Every step is logged: `status_history` `manager_complete` / `send_to_requester`, audit `REVIEW.APPROVED_INTERNAL` / `REVIEW.SENT_TO_REQUESTER`, a manager decision row (nothing shared).

## Dashboard
- Tasks table + Excel: new column **Internal Work** (Yes / No).
- For internal tasks: "Task Output Shared with Client" and "Task Output Response by Client" = **Not needed**; CM response = the internal approval; whole TAT ends there; internal TAT empty.
- Project completion date counts the internal approval like a requester approval.

## Data
- Migration 030: `tasks.is_internal` (0 for every existing and migrated task). Seeders: 2 workflow steps, 2 events. Build file, patch (tested twice on the 0.105.1 build: same as a new build).
- Legacy migration: nothing changes (old tasks are never internal).

## Files
Backend: `task.service.js`, `workRequest.service.js`, `notify.service.js`, `collabAccess.service.js`, `commentFeed.service.js`, `search.service.js`, `legacyAdmin/model.js`, `legacyAdmin/work.service.js`, `legacyAdmin/grid.js`, `legacyAdmin/gridColumns.js`.
Frontend: `components/actions.js`, `components/list.js` (Internal chip), `pages/requestDetail.js` (tick), `admin/taskdetails.html`, CSS.

## Tests
API: 1476 passed, 0 failed (19 new for item 151). Database: 52 passed. Lint clean. Not opened in a browser (user tests).
