# Item 146: required comment below 3 stars, NPS hidden, ask old work for feedback, old step times, manager "Away"

Built in 0.103.0 (2026-12-22). **Patch: `database/patches/2026-12-22_feedback_ask_manager_away.sql`. Run it after `2026-12-21_output_feedback.sql` (0.102.0) and before the new version starts.**

User request (2026-12-21), on the 5 points of item 145:
- 3: "below 3 stars the comment box should be mandatory, otherwise optional. NPS abhi kidhar dikhana nahi hai. Old migrated data: admin and CM get rights to send feedback to requesters by hand."
- 4: "jiska mila nahi woh mila nahi karke batao" (old step times: use what exists, say "Not found" for the rest).
- 6: build the CM Away button; the Creative Lead can also send work to another vertical while covering.

## 1. Feedback comment
- 1 or 2 stars: the comment of that question is **required**. The box opens by itself and shows "(required)". Send stays blocked with a message until it is filled.
- 3 to 5 stars: the comment is optional ("Add a comment").
- Same rule on the server: 400 "`<field>` is required below 3 stars" for the output form (`comments`) and for each project question (`qualityComment`, `timelinessComment`, `communicationComment`).

## 2. NPS hidden
- The 0 to 10 answer and the Net Promoter Score are shown nowhere: not on the Overview, not on Dashboard > Client feedback (KPI, quick filter and column removed), not on the project page.
- Old answers stay in the database (`task_feedback.recommendation_score`). Nothing is deleted.
- Overview KPI is now "Client feedback": how many, with the average quality and timeline below.

## 3. Ask old work for feedback by hand
- Who: Super Admin, Creative Head and Managers (CM) of the project's vertical. **Not** a Creative Lead, also not while covering.
- What: projects and approved outputs that came from the old D-Map and were never asked.
- Where:
  - Project page > Feedback card > **Ask for feedback**: tick the project and / or its approved tasks and changes, optional note, Send.
  - Dashboard > Client feedback > **Ask for feedback**: search the completed old projects without feedback, tick up to 50, optional note, Send. This asks for the project feedback.
- An "approved output" of old work = the current version of a completed task, or a version the requester approved in D-Map.
- The requester gets a bell message and the normal feedback form (stars, comments, Later 3 times).
- Refused: requester no longer active (422), already given or already asked (409), not allowed (403).
- Logged: `FEEDBACK.ASKED` (who asked, what, note). New columns `feedback_asks.asked_by`, `feedback_asks.ask_note`.
- No email is sent while `MAIL_DELIVERY_ENABLED=false`.

## 4. Old step times (migration)
Work from before July 2026 has no step rows in the old D-Map. Where another old column holds the time of a step, the migration now uses it. Measured on newer work that has both:

| Step | Old column used | Match on newer work | Steps filled (2 Dec dump) |
|---|---|---|---|
| Project accepted | first task created (`tasks.created_at`) | 1,125 of 1,180 within 5 minutes | 863 |
| Task submitted (round 1) | first file of the task (`task_documents.uploaded_at`) | 1,303 of 1,337 | 843 |
| Task approved by manager (round 1) | first `task_review_history` manager / approved | same table as the new rows | 1,027 |
| Task approved by requester (last round) | last `task_review_history` requester / approved, completed tasks only | same table | 208 |
| Change given to a creative user | `issue_user_assignments.created_at` (not the requester's own row) | 1,145 of 1,190 | 622 |
| Change submitted | first file of the creative user (`issue_documents.uploaded_at`) | 1,072 of 1,092 | 530 |

- All these old columns are TIMESTAMP (real instants), so they are copied without the -5:30 shift.
- A filled step is only added when that round has no such step yet. A file uploaded after the manager already decided is not taken as the submit.
- Each row says where it came from: reason "Time from the old D-Map: <column>", `metadata.stand_in = true`, `metadata.legacy_field`. The run summary has `stand_in_steps`.
- **Not found:** steps without any old column stay empty and the Dashboard tables and Excel show "Not found": creative user's accept before July 2026, most older requester answers, and projects without a task. `task_review_history` "change_request" rows are not used (a task has many of them and they would inflate the counts).
- Checks on the migrated copy: no filled step before its request, none in the future, no submit before accept, no manager approval before the submit, no new duplicate rows. Admin tables and Excel downloads still match cell by cell (projects 140,075 cells, tasks 170,500, changes 109,920, 0 different).

## 5. Manager "Away"
### Default for a Creative Lead (CL)
- Sees everything of the vertical, comments, does their own tasks.
- **No manager decisions** (accept, assign, approve, change deadlines and so on) while the manager is there.
- A vertical without any active manager keeps the old rule: its CL has every right of the role.

### When the CL covers
1. The manager taps **Away** on Home, chooses the CL(s) and until when: 2 hours, 4 hours, rest of today, or a date (at most 7 days), with an optional note. "I am back" ends it early. Change replaces the running one.
2. A manager of the vertical is on leave today in D-Map (Full day or Half day): all CLs of that vertical cover by themselves.

### What a covering CL can do
Accept or send back requests, send work to another vertical, make and assign tasks, change deadlines, hold, approve or send back outputs, accept changes, share files with the requester.
**Never:** delete, cancel, reject, assign the project manager, ask feedback by hand.

### What people see
- Banner for the manager ("You are away until ... Covering: ...") and for the CL ("You are covering for ... until ...").
- The CL gets the manager's bell messages while covering.
- Every action says "by <CL> for <manager> (away)" on the project timeline and in the logs (`on_behalf_of` in `audit_logs` and `status_history`).
- Home of the manager: "Done for you in the last 7 days".
- Logged: `ACCESS.AWAY_SET`, `ACCESS.AWAY_ENDED`.
- Data: `access_covers.cover_type` gets `manager_away`, with `starts_at` / `ends_at` (exact times, UTC).

### Assumptions (please confirm)
- Any one manager of the vertical on leave turns cover on for all CLs of that vertical.
- A CL whose role is given for a whole department (not one vertical) gets no cover rights.
- Covering CL may not ask feedback by hand.

## 6. Files
- Database: `database/migrations/029_feedback_ask_manager_away.sql`, seeder `003_audit_event_catalog.sql` (3 events), build file, patch `database/patches/2026-12-22_feedback_ask_manager_away.sql` (tested twice on the 0.101.0 build + 0.102.0 patch: same tables as a new build), reset script empties `feedback_asks`, `brief_receipts`, `submission_corrections`.
- Migration: `database/legacy-migration/sql/03_tasks.sql`, `07_history.sql`.
- Backend: `feedback.service.js`, `cover.service.js`, `rbac.service.js`, `workflow.service.js`, `audit.service.js`, `task.service.js`, `brief.service.js`, `pin.service.js`, `workRequest.service.js`, `legacyAdmin/*` (NPS out, "Not found"), routes `workflow`, `me`, `auth`.
- Frontend: `components/feedback.js`, `components/away.js` (new), `components/shell.js`, `components/timeline.js`, `pages/home.js`, `pages/requestDetail.js`, `assets/js/main.js`, `admin/feedback.html`, `admin/overview.html`, CSS.

## 7. Tests
- API tests: 1454 passed, 0 failed. Database tests: 52 passed.
- New tests: comment required below 3 stars; NPS not in summaries; ask by hand (403 for CL, 201 for manager, 409 twice, list); CL blocked until Away / leave; leave cover; Away validation, banners, accept for the manager, done list, I am back, reject still 403.
- Migration on a copy of the 2 Dec dump: succeeded, 4,093 filled steps.
- Browser checks: not run (user tests).
