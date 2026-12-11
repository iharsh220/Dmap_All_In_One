# Items 61-72: user feedback round (2026-12-10)

The user's list from testing, in the user's order. **State: ✅ ALL DONE (61-72), v0.53.0 + v0.54.0, 2026-12-11.** Patch `2026-12-11_task_others_transfer.sql` to run on live.
For each item: what the user said, what it means, and what to check in the code first (some parts may already exist, e.g. item 26 task delegation, the defer reasons and the notify rules).

---

## 61. "Add task": Self or Others (cross-division work) ✅ DONE v0.54.0 (2026-12-11)
User: "add task ke click par puchega self or others. If self kiya to khud ki team and khud ke hi task type dikhenge. If others kiya to task type nai select karega sirf manager select honge, means different division jo digilabs department ke ho unko hi ... fir vo manager decide karega apne konse artist ko kaam du."
- Clicking **Add task** first asks: **Self** or **Others**.
- **Self:** only my own team's artists and **my division's task types**.
- **Others:** no task type and no artist. Only a **manager** is picked: managers of the **other divisions of the Digilabs department**. The task goes to that manager, who picks the task type and their own artist.
- Check first: item 26 delegation (`task.delegate`, `forwardMany`, `taskManagers()`) already sends a task to another division's manager. This item is mainly the new "Self / Others" step in the form and its filters (task types per division, managers per department).

## 62. Emails along the flow ✅ DONE v0.54.0 (2026-12-11)
User: "pmt ne work request bheja, manager ne accept kiya, manager ne task artist ko diya: ye email nai aa rahe ... pmt ko sare mail nai jane chahiye, sirf manager ke accept ka jana chahiye. Manager ko update rehna chahiye: jab submit kare tab manager ko mail. Manager approve karke aage bheje tab pmt ko."

| Step | Email to |
|---|---|
| PMT raises a request | manager (handling division) |
| Manager accepts | **PMT** (the only "status" mail the PMT gets, besides the review one below) |
| Manager assigns a task | artist |
| Artist submits | **manager** |
| Manager approves and forwards | **PMT** |
- Every other step sends **no** email to the PMT.
- Check first: are the mails really not sent (event catalog `notify` flags, `notify.service`, outbox / mail worker, `NOTIFICATION.SKIPPED` "non-prod" rule, the SMTP settings on the user's server)? Fix the cause, then set exactly the table above.

## 63. Client feedback is compulsory when the PMT approves ✅ DONE v0.54.0 (2026-12-11)
User: "jab pmt ne approve kiya, project complete hua, to feedback aana chahiye, compulsory hai, vo for client."
- When the PMT's approval completes the project, a **client feedback form** opens and **must** be filled (it cannot be skipped).
- Check first: `feedback.create` (PMT), the feedback / NPS table used by the Dashboard "Feedback" page, and the QC questions of item 47 (those are for the manager / artist, not the client). Decide with the user: the questions (rating, NPS, comment?) and whether "compulsory" blocks the PMT's other work until it is given.

## 64. "Reopen" is gone for the PMT ✅ DONE v0.54.0 (2026-12-11)
User: "reopen nai dikh raha, changes pmt ko gayab ho gaya."
- The PMT no longer sees **Reopen / Ask changes** on a completed project (rule from 2026-12-08: the PMT can reopen a completed project for changes).
- Check first: the PMT actions on COMPLETED projects and tasks (workflow transitions, `actionBar`), and whether item 53 or 58 hid the button. **Bug: fix first.**

## 65. "Send back for details": reasons + "wrong kind of work" -> pick another manager ✅ DONE v0.54.0 (2026-12-11)
User: "send back for details me why me 'details are missing' me reason dala. But 'wrong kind of work selected' me niche manager ka list aayega, jisme department Digilabs ke hisab se division ke manager dikhenge. Usko select karenge to vo task vo manager ko assigned ho jayega and mail jayega pmt ko and manager ko."
- **"Details are missing":** the manager types the reason, as today.
- **"Wrong kind of work selected":** a list of **managers of the other Digilabs divisions** appears. Picking one **moves the request to that manager / division**, and both the **PMT** and the **new manager** get an email ("this request is now with X").
- Check first: today's defer reasons (`insufficient_details`, `incorrect_request_type`, `other`) and whether a request can change its handling division. This needs a "transfer" action with a log entry.

## 66. PMT "Ask changes": file upload + deadline ✅ DONE v0.54.0 (2026-12-11)
User: "jab pmt changes dete hai tab bhi document upload option aana chahiye ... also usme jo new deadline hai vo project ka deadline tha vo hi dikhega, apne hisab se change kar sakte hai."
- The PMT's **Ask changes** dialog gets a **file upload** (references for the artist).
- Its **new deadline** field is **filled with the project's deadline**, and the PMT may change it.
- Check first: the change-request dialog (`actions.js`) and `attachments.purpose = 'change_reference'` (the DB already allows it).

## 67. Admin panel: project end date is missing ✅ DONE v0.54.0 (2026-12-11)
User: "admin panel par project end date nai dikh rahi, project jab ki end ho gaya hai."
- In the Dashboard (admin panel) projects grid, a finished project shows **no end date**.
- Check first: which column the Dashboard reads (legacy `end_date`) vs the new `work_requests.completed_at`; map it in `legacyAdmin` projects data. **Bug.**

## 68. Task / change dates are empty ✅ DONE v0.53.0 (2026-12-10)
User: "task and change par dekha: task ka start date hai, end date nai, and changes ka to na start hai na end date hai."
- Tasks show a start date but **no end date**. Changes show **neither**.
- Check first: where the dates come from (planned `start_date` / `deadline` vs actual), on the task page, in the lists and in the Dashboard grids (Tasks, Changes). Fill them using the rule in item 69. **Bug.**
- **Found 2026-12-10 (code read, nothing changed yet):**
  - `tasks.end_date` is written only once, when the task is made, and only if the request sends `endDate`; the Add task form does not, so it stays empty. Nothing fills it on submit.
  - `tasks.start_date` = the planned start typed in the form, not the real start.
  - A change round (`task_revisions` with origin `change_request`) gets only a `deadline`; its `start_date` / `end_date` are never written.
  - The admin panel Tasks / Changes grids read exactly these columns (`legacyAdmin/work.service.js`), so they show empty.
  - The real times ARE recorded already: Start press (`status_history` 'start' / 'auto_start'), each submission (`submissions.submitted_at`), approval (`tasks.completed_at`, `task_revisions.closed_at`, `change_requests.resolved_at`).
- **Fix:** on Start of a round write the actual start; on that round's submission write its end (task = round 1, each change = its own round); keep the planned dates in their own fields. One-time fill for old rows from `status_history` + `submissions`.

## 69. Rule: actual start = when work started, actual end = submission ✅ DONE v0.53.0 (2026-12-10)
User: "maine start date to dala tha 23 ko but maine start kar diya 10 ko, to start date 10 ka hoga na, and end date jab submit kiya tab ka hoga, task and change ka submission date, right?"
- **Yes, that is the rule to build.**
  - **Actual start** = when the artist really started (pressed Start), even if the planned start was later (planned 23rd, started 10th -> start = 10th).
  - **Actual end** = when the work was submitted. For a change, its own submission.
- Planned dates stay visible next to them as "Planned" (the task page already has "Planned / Actual", item 22).
- **ANSWERED 2026-12-10** (user: "task ka start date end date jab task end hoga tab aproval aaye ya na aaye end ho gaya vo task and changes; vo dusre changes denge tab jake uska bhi start date end date dalenge"):
  - The **task** ends when the artist **submits** it. The end date is fixed then, **approved or not**. Waiting for approval does not move it.
  - Every **change** is its **own round** with its own start and end:
    change start = when the artist starts work on that change; change end = when that change is submitted (approval does not matter).
  - A new change later does **not** change the task's dates or older changes' dates; it only gets its own dates.
  - So: task row = first round (start -> first submission); change 1, change 2 ... each = start -> its submission.
  - Show this in the task page, lists, Dashboard Tasks + Changes grids and the TAT report.

## 70. "Task not found" on the first sign-in when there is no data ✅ DONE v0.54.0 (2026-12-11)
User: "user if data nai and login karta to error aata hai ... dusre baar login kiya to error nai aaya, vo bhi dekhna hai."
- Seen after the DB was emptied (reset patch). First sign-in shows `{"error":{"code":"NOT_FOUND","message":"Task not found"}}`.
  Second sign-in: no error.
- Guess (check first, not confirmed): after sign-in the app goes back to the **last page saved in the browser**
  (e.g. an old `/tasks/<id>` link, the "return to" address, or a saved pin / last-opened item), and that task no longer exists.
  The raw JSON means the error was shown as plain text instead of the normal "not found" screen.
- To do: (1) after sign-in, if the saved page gives 404, go to My work instead; (2) a missing task / project
  shows the friendly "This item no longer exists" page, never raw JSON; (3) empty DB: every page shows a clean
  "nothing here yet" state for all 4 roles (Chrome check on an empty DB). **Bug.**

## 71. PMT opens changes again on a COMPLETED project (on the project page itself) ✅ DONE v0.54.0 (2026-12-11)
User: "pmt project completed hoga to project par hi fir se changes open kar sakte."
- On a **completed** project, the PMT sees an **Ask changes / Reopen** button **on the project page** (not only on a task).
- The project goes back to work for the changes; the old submissions and history stay.
- Build together with item 64 (Reopen is gone for the PMT) and item 66 (file upload + prefilled deadline in Ask changes).
- Check first: today's reopen rule (PMT reopen of a completed project, 2026-12-08) and which tasks reopen
  (all tasks of the project, or the PMT picks the tasks). Ask the user when building.

## 72. Change request approval shows on the project ✅ DONE v0.54.0 (2026-12-11)
User: "jo request change ka aproval aaya project par dikhega."
- When a change request is **approved** (or rejected), it shows **on the project page**: in the project's
  Updates / timeline and on the Changes list of the project (who approved, when, which change, status).
- Check first: where change approvals are logged today (`change_requests` status, `status_history`, project
  Updates tab from item 32) and add the missing rows / badges.

---
Order suggestion for building: bugs first (70, 64 + 71, 67, 62), then 72, 66, 65, 61, 63. (68 + 69 done 2026-12-10.)

### Update from the user (2026-12-10, after 68 + 69)
1. "The date when a creative user submits or resubmits their output should be taken as an end date for the task." -> already so (v0.53.0): every submit incl. re-submit sets the round's end date.
2. "The date which the creative manager approves the task whenever the output is submitted, how many times repeated, should be recorded. It should be retrievable." -> stored already (review_decisions, one row per approved version, decided_at); now returned as `dates.actual.manager_approvals` and shown on the task page (v0.53.1). ✅

### Log 68 + 69 (2026-12-10)
- `task.service.js`: `roundStarted()` (Start + auto start: today's India date on the round, the task row for round 1; the first start of a round stays; the planned start is kept in the start event as `planned_start`), `roundSubmitted()` (end = submit day; start pulled back if after the end).
- `artist_accept`: the planned start goes on the current round; the task row only for round 1.
- `worker/jobs/index.js`: auto start is due by the planned start of the CURRENT round, and writes the real start.
- `GET /tasks/:id`: `dates.actual.start_date / end_date`, `dates.planned.start` from the start event; `revisions` + `changes` carry `start_date / end_date`.
- `taskDetail.js`: Dates box + change box show them.
- Patch `2026-12-10_fill_task_dates.sql` (old rows, optional). Tests: 11 new, API 894/894, DB 52/52.

**Plan: start on Monday 2026-12-14** (user: "sab monday karenge").

### Log 61-67, 70-72 (2026-12-11, v0.54.0)
- 70: `login.js` remembers the page after sign-in; `main.js` on 404 -> My work + note, or a "no longer here" card.
- 64 + 71 + 66: `actions.js` `askChanges()` (pick tasks, reason, change types, deadline = project due date, reference files); `requestDetail.js` reopen bar for the PMT; `GET /tasks/:id` adds `request_due_date`.
- 67: `legacyAdmin/work.service.js` + `raw.service.js` end date fallback = completed day.
- 62: `worker/notifications.js` `pmtInAppOnly()`: the PMT (and backup) get mail only for ACCEPTED, MANAGER_APPROVED, TRANSFERRED. Locally mails are skipped (`mail_disabled`) because `MAIL_DELIVERY_ENABLED` is not true.
- 72: changes query adds accepted by / at, manager approved at, PMT approved at; chips on the project Changes list.
- 65: `workRequest.service.js` `transfer()`, route `POST /work-requests/:id/transfer`, event `WORK_REQUEST.TRANSFERRED` (seeder 003); defer dialog shows the manager list for "Wrong kind of work".
- 61: migration `018_task_type_later.sql` (task type may be empty); `divisionTaskTypes()`, `GET /work-requests/:id/task-types`; Add task -> Self / Others; assign dialog asks the type when it is empty.
- 63: new `feedback.service.js`, `components/feedback.js` (locked modal: no close, no Escape), banner + My work card. **Defaults chosen (tell the user, change if wanted):** legacy questions (quality, on time, communication 1-5, recommend 0-10, comments); compulsory = the form cannot be closed, but other work is not blocked; one feedback per completion (a reopen + new completion asks again).
- Tests: API 920/920, DB 52/52. Chrome (1366 + 390): gone70, reopen71, ui61, ui53 full regression, no errors.

### Follow-up to 61 (user 2026-12-11): task types only of the own division ✅ v0.56.1
- "jab manager task assign karta hai ya add task karta hai ... apni team ke related task type chahiye, sare nai".
- Found: the old chain (request_type_divisions -> request_type_project_types -> project_type_task_types) gives all 101 types to every division.
- Fix: a division's types = its rate card (rate_cards, from legacy master_card; 101 rows). `task.service.divisionTaskTypes()`. Seeder 007 + patch `2026-12-11_division_task_types.sql` (tested twice). 2 new tests.

### Item 74 (user 2026-12-11): manager assigns to anyone of the team or to themself ✅ v0.57.0
- "jo manager hai vo task self assign bhi kar sakte hai and apni team ko sab ko de sakte hai chahe vo manager ho ya lead ho".
- Cause: only the ARTIST role had task.accept/start/submit/decline, and the picker lists people with task.accept.
- Fix: those 4 rights also for MANAGER + CREATIVE_LEAD (seeder 002 + patch `2026-12-11_assign_to_team.sql`); the "only the assignee" check stays. `assignees()` returns `role_code` + `is_me`; picker tags You / Manager / Lead. 4 tests, Chrome `assignteam.js`.
