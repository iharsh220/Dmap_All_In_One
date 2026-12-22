# Item 145: feedback per output, cleaner request form, own items on Home, old timestamps, CM Away button

Built in 0.101.1 and 0.102.0 (2026-12-21). **Patch: `database/patches/2026-12-21_output_feedback.sql`, before the new version starts.**
Sections 5 and 6 are proposals. Nothing of them is built.

## 1. Screen changes
- "Ask for changes" window: the notice "Your delivery date will move" is orange.
- Request form: no working days on the urgency cards and no tentative date below them. The note that the timeline is tentative stays. The warning for a very close go live date stays, without a date.

## 2. Feedback
- **After each approval of a task or change:** "How happy are you with the output?" 1 to 5 stars and a comment.
- **When the project is complete:** quality, delivered on time, communication, 1 to 5 stars each, with a comment for each.
- Below 3 stars the comment box opens by itself. From 3 stars "Add a comment" opens it. The comment is optional in every case.
- **Later:** 3 times per feedback. It comes back at the start of the next day (India). The button shows how many are left, and the message after a tap says it too. After the 3rd time the form has no Later. Other work is not blocked.
- The 0 to 10 "would you recommend" question is gone. Old answers stay. The Net Promoter Score on the Dashboard therefore counts old answers only.
- Work approved before 0.102.0, and projects finished in the old D-Map, are not asked.
- Managers get a bell message and see the feedback on the project page. Creative users do not see it (as before).
- Dashboard > Client feedback: new columns Feedback For, Change No. and Happy With Output.
- Data: table `feedback_asks` (migration 028). `task_feedback.recommendation_score` may be empty. The legacy migration needs no change: the 410 old feedbacks still go to `task_feedback`.

## 3. Home of the requester
Before, "Tasks / Changes to approve" had the items of every requester of the same division, although only the owner can approve them. Now: own projects, and projects of a colleague whose leave the person covers. List, count and badge use the same rule.

## 4. Home of the creative side (checked, not changed)
| Role | What Home shows today |
|---|---|
| CM | Everything that waits in their vertical, also when another CM of the vertical accepted the project |
| CL | The same as the CM, because the CL has the same rights as the CM |
| CU | Only tasks and changes given to them |

## 5. Old timestamps (checked on the 2 December data, every date column of every old table)
- **From July 2026 on, the old history tables have the time of every step.** October to December: project accepts 408 old and 408 new, project completions 371 and 371, requester approvals of tasks and changes 639 (230 + 409) old and 639 new, manager accepts of changes 415 old and 416 new.
- History starts on 1 July 2026 (projects, tasks) and 7 July 2026 (changes). The review table starts on 1 April 2026.
- For older work these columns can stand in. The match was measured on newer items that have both times:

| Missing step | Column found | Within 5 minutes | Old items it would fill |
|---|---|---|---|
| Task submitted | first `task_documents.uploaded_at` | 1,303 of 1,337 | 821 of 964 |
| Change submitted | first `issue_documents.uploaded_at` (creative user's files) | 1,072 of 1,092 | 530 of 583 |
| Change accepted and given to a creative user | `issue_user_assignments.created_at` | 1,145 of 1,190 | 624 of 629 |
| Project accepted | first `tasks.created_at` of the project | 1,125 of 1,180 | 858 of 890 |
| Task approved by the requester | `task_review_history` (approved, project_manager) | exact table for this step | 176 |

- **Not found anywhere:** when the creative user accepted a task or change before July 2026. Also the requester's approval of most older work that has no review row: only `updated_at` (last edit) exists.

## 6. CM Away button (proposal)
Today the CL has all rights of the CM, always. When every CM of a vertical is on leave today, the CL also gets the CM's notifications.
- CL without an away CM: sees everything and comments, cannot act.
- CM taps **Away**, chooses the CL and an end time (today, or a date up to 7 days). It ends by itself or with "I am back". Leave in D-Map switches it on by itself.
- While away the CL can: accept requests, make and assign tasks, accept changes, approve or send back outputs, set deadlines.
- The CL cannot: delete, cancel, send a request to another vertical, or change master data.
- Every step is logged as "CL, for CM". Both see a banner. The CM gets a list of what was done on return.
- The access table (`access_covers`) already does this for requesters, so it can be extended.
