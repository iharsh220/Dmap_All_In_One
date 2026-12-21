# Item 144: own projects, tentative dates, scheduled requests, brief received

Status: built, version 0.101.0 (2026-12-21). **Needs a database patch** before the new version starts:
`database/patches/2026-12-21_execution_schedule_brief.sql` (safe to run twice; its last query is a check).

## What the user asked, and what was built

| # | Request | Built |
|---|---------|-------|
| 1 | Requesters filter their own projects, tasks and changes | Projects page: "Everyone's projects / Only my projects", for all three tabs and their counts (`?owner=me`) |
| 2 | Links are not deleted; file deletion stays as it is | The job only ever deleted files. The page and the warning mail now say that links stay. A test proves it |
| 3 | Tell requesters they can add files later | Note at the files box and on the "request sent" screen |
| 4 | Tentative timeline, go live date | "How urgent is your request?" with a note that the date is tentative and the manager decides, and "When do you want to go live?" (required). They replace the two old questions |
| 5 | Ask if the brief was received | Asked when a manager or lead accepts the project and when a creative user accepts a task. Can be left empty and ticked later on the project, task or change page |
| 6 | Schedule a request | "When should we send this request?": Now, or on a later working day |
| 7 | Complexity in the details | Shown in the details of a task and of a change |
| 8 | Scenes and voice over for video | Two ticks on the video form, each with its number |

## Rules

- **Final deadline of a project** = the latest deadline of its tasks and changes (cancelled ones left out). Before a task has a deadline, the project shows the tentative date. "Overdue" and the deadline alerts follow the same date.
- **Tentative date** = 7 / 5 / 3 / 2 working days by urgency, counted by the server (`due_date`).
- **Go live date** (`execution_date`) can be any day from the day the request is sent. If it is before the tentative date the form warns, but the request can be sent.
- **Scheduled request** = a draft with `send_on`. The job `scheduled_requests` runs daily at 08:00 India time. A day missed because the app was off is sent at the next run. If the requester is not active any more, it is not sent and is listed in the job run.
- **Who sees a request before it is sent:** the requester, the person covering for them, and the admin. Nobody else, also not by link, search, files, comments, My Team or the Dashboard.
- **Brief received** = one answer per person and project (`brief_receipts`). Every change of the answer is logged. The requester sees the answers, without the names of creative users.

## Old (migrated) projects

- They have no go live date and no brief answers. The Dashboard shows "N/A" or an empty cell. The brief can be ticked on projects that are still open.
- Their deadline is now the latest task or change deadline, so the number of overdue projects can change after the update.
- An old request that was sent back and is edited again needs the go live date.

## Data and API

- Migration `027_execution_schedule_brief.sql`, 4 metrics, 2 log events, 1 job. The build file for a new database has them all.
- `POST /work-requests` and `/work-requests/for-requester`: `executionDate` (required), `sendOn` (optional). `PUT /work-requests/:id`: both; `sendOn: null` removes the day.
- `PUT /work-requests/:id/brief-received { received: true | false }`; `briefReceived` is optional in the `accept` and `artist_accept` steps.
- Dashboard columns: Final Deadline, Go Live Date, Brief Received by Manager, Brief Received by CU, No. of Scenes, No. of Voice Overs.

## Checks

- API tests: 1399 passed, 0 failed. Database tests: 52 passed.
- The patch was run twice on a database of version 0.100.1: tables, metrics, events and jobs are the same as in a new database.
- The 2 December data was migrated into the new version: 0 of 840,990 cells differ between the Projects, Tasks and Changes tables and their Excel files.
- Browser (E2E) tests were not run. The steps for the new form questions are updated.
