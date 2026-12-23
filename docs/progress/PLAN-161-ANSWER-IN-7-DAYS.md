# Item 161: the requester answers shared work within 7 working days, else D-Map is paused for them

Built in 0.112.0 (2026-12-23). **Patch needed:** `database/patches/2026-12-23_review_waits.sql` (migration `033_review_waits.sql`), run AFTER `2026-12-23_change_requester_check.sql`.

User request (2026-12-23, point 3 of the suggestion list): "Once output is shared, daily reminder mail + in-system for 7 days with a disclaimer that they lose D-Map rights. After the 7th day block everything until they respond."
Answers: working days; a window on every page; only work shared after this version goes live; the manager and the admin can give extra days (with a reason).

## Rules
- Counts for a task (or change) waiting for the requester (status "Requester is checking", PMT_REVIEW).
- Start = the moment the work came to the requester (the last step into PMT_REVIEW). Steps that keep the status (an edit, a confirmation, extra days) do not restart it. Hold and resume: the time starts again from the resume.
- 7 working days (setting `review.response_days`): Monday to Friday, D-Map holidays skipped, the share day not counted. Blocked from the 8th working day.
- Only work shared in this D-Map after `review.response_start_at` (set when the patch runs). Old and migrated work waiting with the requester is never blocked suddenly.
- Answer = approve, ask for changes or put on hold (the task leaves PMT_REVIEW).
- Only the requester of the project is blocked (not the leave backup, not the managers).
- `review.block_enabled = false` turns the block off (reminders only).

## Screens
- Requester, task / change page: "Please answer within N working days (working day X of 7). After that D-Map is paused for you." Orange when 2 or fewer days are left or when overdue.
- Requester, blocked: a window "D-Map is paused for you" on every page that cannot be closed, listing the work with "Open and answer". On the page of that work the window stays away so they can answer there.
- Manager / Creative Head / covering Creative Lead / admin, task / change page: "The requester has N working days left" + **Give extra days** (1 to 30 working days, reason required).

## Reminders (existing requester reminder, Mon-Sat 09:00 + 17:00, bell + email)
- Each counting item shows "working day X of 7, N left" or "NOT ANSWERED IN TIME".
- The warning line: "shared work must be answered within 7 working days. If not, you lose access to D-Map: a window blocks every page until you answer."
- Title: "Answer within N working days or D-Map pauses your access"; once blocked: "D-Map is paused for you: answer ...".
- The first time a share blocks the requester: audit `REVIEW.ACCESS_PAUSED` (once) + the managers get a bell + email.

## Logs
- `REVIEW.EXTRA_DAYS_GIVEN` (before / after: extra days, allowed; reason, role) + timeline step `review_extra_days` ("N more working days to answer: reason") + the requester is told (bell + email).
- `REVIEW.ACCESS_PAUSED` (system, once per share).

## API
- `GET /me/review-block` -> `{ items: [{ task_id, task_public_id, task_no, title, version, request_no, project, since, passed, allowed, path }] }`; `/me/summary` has `reviewBlocked`.
- `POST /tasks/:id/review-extra-days` `{ days (1-30), reason }` (review.manager_decide on the task, not the requester) -> `{ extraDays, allowed, left, blocked }`; 422 `NOT_COUNTING` when the work is not waiting or does not count.
- `GET /tasks/:id` has `review_wait` `{ since, passed, allowed, left, extra_days, blocked, days }` or null.

## Database
- New table `review_waits` (task + share time: extra days, when the block started).
- Settings: `review.response_days` 7, `review.block_enabled` true, `review.response_start_at` (UTC, set once).
- 2 log events. Patch CHECK: `table_added = 1, waits = 0, settings = 3, start_at = <time you ran it>, events = 2, migration = 1`.

## Notes
- The block is the window in the app; the API does not refuse other calls of the requester.
- Item 160 (a change raised by the manager) has its own window right away; it is not part of the 7 days.

## Tests
- API: 1568 passed, 0 failed (13 new: working-day count, not counted before the start time / for migrated shares, blocked after 7 working days, manager never blocked, reminder job logs the block once + warning text, extra days rules + logs, answering frees the requester). Database tests: 52 passed. Patch run twice on the old build = new build.
