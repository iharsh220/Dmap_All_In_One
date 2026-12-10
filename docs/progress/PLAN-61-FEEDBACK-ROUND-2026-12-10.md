# Items 61-69: user feedback round (2026-12-10)

The user's list from testing, in the user's order. **State: ⏳ ALL TO DO, not started.** Saved to the list only; build when the user says so.
For each item: what the user said, what it means, and what to check in the code first (some parts may already exist, e.g. item 26 task delegation, the defer reasons and the notify rules).

---

## 61. "Add task": Self or Others (cross-division work)
User: "add task ke click par puchega self or others. If self kiya to khud ki team and khud ke hi task type dikhenge. If others kiya to task type nai select karega sirf manager select honge, means different division jo digilabs department ke ho unko hi ... fir vo manager decide karega apne konse artist ko kaam du."
- Clicking **Add task** first asks: **Self** or **Others**.
- **Self:** only my own team's artists and **my division's task types**.
- **Others:** no task type and no artist. Only a **manager** is picked: managers of the **other divisions of the Digilabs department**. The task goes to that manager, who picks the task type and their own artist.
- Check first: item 26 delegation (`task.delegate`, `forwardMany`, `taskManagers()`) already sends a task to another division's manager. This item is mainly the new "Self / Others" step in the form and its filters (task types per division, managers per department).

## 62. Emails along the flow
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

## 63. Client feedback is compulsory when the PMT approves
User: "jab pmt ne approve kiya, project complete hua, to feedback aana chahiye, compulsory hai, vo for client."
- When the PMT's approval completes the project, a **client feedback form** opens and **must** be filled (it cannot be skipped).
- Check first: `feedback.create` (PMT), the feedback / NPS table used by the Dashboard "Feedback" page, and the QC questions of item 47 (those are for the manager / artist, not the client). Decide with the user: the questions (rating, NPS, comment?) and whether "compulsory" blocks the PMT's other work until it is given.

## 64. "Reopen" is gone for the PMT
User: "reopen nai dikh raha, changes pmt ko gayab ho gaya."
- The PMT no longer sees **Reopen / Ask changes** on a completed project (rule from 2026-12-08: the PMT can reopen a completed project for changes).
- Check first: the PMT actions on COMPLETED projects and tasks (workflow transitions, `actionBar`), and whether item 53 or 58 hid the button. **Bug: fix first.**

## 65. "Send back for details": reasons + "wrong kind of work" -> pick another manager
User: "send back for details me why me 'details are missing' me reason dala. But 'wrong kind of work selected' me niche manager ka list aayega, jisme department Digilabs ke hisab se division ke manager dikhenge. Usko select karenge to vo task vo manager ko assigned ho jayega and mail jayega pmt ko and manager ko."
- **"Details are missing":** the manager types the reason, as today.
- **"Wrong kind of work selected":** a list of **managers of the other Digilabs divisions** appears. Picking one **moves the request to that manager / division**, and both the **PMT** and the **new manager** get an email ("this request is now with X").
- Check first: today's defer reasons (`insufficient_details`, `incorrect_request_type`, `other`) and whether a request can change its handling division. This needs a "transfer" action with a log entry.

## 66. PMT "Ask changes": file upload + deadline
User: "jab pmt changes dete hai tab bhi document upload option aana chahiye ... also usme jo new deadline hai vo project ka deadline tha vo hi dikhega, apne hisab se change kar sakte hai."
- The PMT's **Ask changes** dialog gets a **file upload** (references for the artist).
- Its **new deadline** field is **filled with the project's deadline**, and the PMT may change it.
- Check first: the change-request dialog (`actions.js`) and `attachments.purpose = 'change_reference'` (the DB already allows it).

## 67. Admin panel: project end date is missing
User: "admin panel par project end date nai dikh rahi, project jab ki end ho gaya hai."
- In the Dashboard (admin panel) projects grid, a finished project shows **no end date**.
- Check first: which column the Dashboard reads (legacy `end_date`) vs the new `work_requests.completed_at`; map it in `legacyAdmin` projects data. **Bug.**

## 68. Task / change dates are empty
User: "task and change par dekha: task ka start date hai, end date nai, and changes ka to na start hai na end date hai."
- Tasks show a start date but **no end date**. Changes show **neither**.
- Check first: where the dates come from (planned `start_date` / `deadline` vs actual), on the task page, in the lists and in the Dashboard grids (Tasks, Changes). Fill them using the rule in item 69. **Bug.**

## 69. Rule: actual start = when work started, actual end = submission
User: "maine start date to dala tha 23 ko but maine start kar diya 10 ko, to start date 10 ka hoga na, and end date jab submit kiya tab ka hoga, task and change ka submission date, right?"
- **Yes, that is the rule to build.**
  - **Actual start** = when the artist really started (pressed Start), even if the planned start was later (planned 23rd, started 10th -> start = 10th).
  - **Actual end** = when the work was submitted. For a change, its own submission.
- Planned dates stay visible next to them as "Planned" (the task page already has "Planned / Actual", item 22).
- Check first: which submission counts as "end" when there are several. Probably the last one before approval. Confirm with the user when building.

---
Order suggestion for building: bugs first (64, 67, 68 + 69, 62), then 66, 65, 61, 63.
