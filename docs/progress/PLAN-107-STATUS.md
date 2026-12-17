# Item 107: one status and a second status (user, 2026-12-17)

User (pasted list): "We previously used the below single status ... modify the status accordingly, also add filter based on both primary and secondary status as per user roles ... when excel is downloaded mention explicitly so identification is possible through pivots and dropdowns."

**Status: built, version 0.79.0. No database change, no patch.** Decisions: D-044.

## 1. The status (one word set for projects, tasks and changes)
The workflow steps stay as they are; the screens only name them.

| Status | Project | Task / change |
|---|---|---|
| Acceptance pending | Sent, the manager has not accepted it | Nobody chosen yet, given but not accepted, change asked and not taken |
| More details needed | Sent back to the requester for details | – |
| Accepted | Accepted by the manager | Accepted by the artist (start today or earlier), change taken |
| Upcoming | Every open task is Upcoming | Accepted by the artist, start date after today (India date) |
| In progress | Work going on | Work going on, or being fixed after the manager's check |
| Under review | Every open task is under review | The manager or the requester is checking it |
| Completed | Completed | Completed |
| Cancelled | Cancelled. The "Do not accept" button was removed (item 109): the manager uses "Cancel request". Old rejected requests say "Not accepted by the manager" | Cancelled |
| On hold | On hold | On hold |

A draft keeps the word "Draft". New drafts are no longer possible: "Save as draft" was removed (user: "Draft is not required as of now").

## 2. Second status
- **Your turn:** whoever must do the next step: requester, Creative Manager, Creative Head, Creative Lead or artist.
- **Waiting on: Manager / Requester / Artist:** for the admin, who does not act on work.
- **Overdue:** the deadline (project: needed-by date) has passed and it is not completed, cancelled or on hold. The number of days is shown when the mouse is on it.

## 3. Filters
- Main D-Map, lists of projects, tasks and changes: "All statuses" (the 9) and "Any second status" (Your turn, Overdue; admin: Overdue, Waiting on ...).
- API: `GET /work-requests` and `GET /tasks` take `phase=<key>[,<key>]`, `overdue=true`, `waiting=pmt|manager|artist|none`. Every row has `phase`, `phase_label`, `overdue`, `days_overdue`. Project and task pages too.
- Dashboard: Client requests, Projects, Tasks and Changes have the columns **Status**, **Waiting on**, **Overdue** (Yes / No) and **Days overdue**, with filters, and the breakdown bar uses the 9 statuses. Raw data has Project / Task / Change Status, Waiting on and Overdue. The old Dashboard words stay only behind the cards (not shown, not in Excel).
- Excel: every Dashboard download has these columns, so pivots and dropdowns work by status, by who it waits for and by overdue.

## 4. Where the rules are
`backend/src/utils/phase.js` (SQL + JS) and `frontend/assets/js/core/phase.js` (names, colours, filters). They must stay equal.

## 5. Tests
- API tests: 1261 passed, 0 failed (new: 15 checks for item 107, including "the list and the page give the same status").
- Not run by me: E2E and a look in the browser (the user tests). New browser test for the next run: `SRC-02b` in `tests/e2e/08-src.spec.js`.
- To check by hand: the two filters on Requests and Tasks (also as admin: "Waiting on"), the badges on the project, task and change pages, the Dashboard columns, the breakdown bar and an Excel download.
