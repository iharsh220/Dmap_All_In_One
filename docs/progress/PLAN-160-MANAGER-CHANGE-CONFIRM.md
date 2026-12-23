# Item 160: the manager raises a change; the requester confirms it is genuine

Built in 0.111.0 (2026-12-23). **Patch needed:** `database/patches/2026-12-23_change_requester_check.sql` (migration `032_change_requester_check.sql`), run AFTER `2026-12-23_change_complexity.sql`.

User request (2026-12-23, point 1 of the suggestion list): "CM to be able to raise change request on the output shared with requester. Requester must confirm genuineness mandatorily, blocked otherwise (pop-up)."
Answers:
- When: any time after the work went to the requester. The version they saw closes like today and the next version (V2, V3 ...) opens: the old logic.
- Work can start at once; the requester confirms in parallel.
- Block: a window on every page that cannot be closed until they answer.
- Who answers: only the requester of the project.
- Form: the same as the requester's "Ask for changes" form (what to change, kind of change, reference files); the text is the reason the requester reads.
- "Not genuine": change closed + manager told. If the artist already started: the manager (and Creative Head) decide to continue or cancel.

## Flow
1. Task / change page > **Raise a change** (manager, Creative Head, covering Creative Lead, admin; not the requester). Allowed while the work waits for the requester's check (PMT_REVIEW) or after completion (COMPLETED).
   - Same as a requester change: new version, `change_requests.origin = 'manager_initiated'`, status "Change asked"; the manager accepts / assigns it as usual (difficulty required, item 159).
   - `requester_check = 'waiting'`. Internal work that never went to the requester: no check needed (NULL).
2. The requester gets a bell + email and, on every page, the window **Please confirm a change**: project, task, change, who asked it and why. Buttons: Open the work / No, not needed / Yes, it is needed. On the page of that change the window stays away and the page shows the same question.
3. **Yes** -> `genuine`; logged; the managers get a bell.
4. **No** (reason required) -> `not_genuine`:
   - Nobody started the change yet -> cancelled at once (same step as "Cancel this change"): the task goes back to how it was (the requester's review of the old version, or completed).
   - The work started -> the managers + Creative Heads + the one who raised it get a bell + email. The change page shows the requester's reason with **Continue the change** / **Cancel the change** (reason required).
     - Continue: the work goes on; the requester is told with the reason.
     - Cancel: new step `stop_change` (also after the start): the artist is told to stop, the task goes back to how it was.
5. Answer twice / decide twice -> 409.

## Logs (everything in audit + task timeline)
- `CHANGE_REQUEST.RAISED_BY_MANAGER` (step `manager_raise_change`, metadata `raised_from`, `requester_check`).
- `CHANGE_REQUEST.REQUESTER_CONFIRMED` / `CHANGE_REQUEST.REQUESTER_DISPUTED` (reason, `auto_cancelled`), timeline `requester_confirmed` / `requester_disputed`.
- `CHANGE_REQUEST.DISPUTE_DECIDED` (before / after, reason), timeline `dispute_decided`; a cancel also writes `CHANGE_REQUEST.CANCELLED` (`withdraw_change` or `stop_change`).
- Emails to the requester: raised by the manager, the manager's decision (added to the requester's email list `PMT_EMAIL_EVENTS`). If the tenant setting `mail.pmt_email_events` is set on live, add the two codes there too, else the requester gets only the bell.

## API
- `POST /tasks/:id/transitions/manager_raise_change` `{ rowVersion, reason, changeTypeIds?, description? }` -> `requesterCheck`.
- `GET /me/change-checks` -> `{ items: [{ id, change_no, reason, description, types, raised_by_name, raised_at, task_no, task_title, request_no, request_title, path }] }`; `/me/summary` has `changeChecks`.
- `POST /changes/:changeId/requester-check` `{ answer: 'genuine' | 'not_genuine', reason }` (only the requester of the project) -> `{ cancelled }`.
- `POST /changes/:changeId/dispute-decision` `{ decision: 'continue' | 'cancel', reason }` (creative manager of the task).
- `GET /changes/:id` adds `can_answer_check`, `can_decide_dispute`; changes carry `requester_check`, `requester_check_at`, `requester_check_note`, `dispute_decision`, `dispute_decided_at`, `dispute_note`.

## Database
- `change_requests`: `requester_check`, `requester_check_by`, `requester_check_at`, `requester_check_note`, `dispute_decision`, `dispute_decided_by`, `dispute_decided_at`, `dispute_note` (+ index). Old (migrated) changes: all NULL, nothing to confirm.
- 4 log events, 8 workflow steps (`manager_raise_change` x2, `stop_change` x6).
- Patch CHECK: `columns_added = 8, changes_waiting = 0, steps = 8, events = 4, migration = 1`.

## Notes
- The block is the window in the app. The API itself does not refuse other actions of the requester.
- A change waiting for the answer is not cancelled automatically after some days (that is point 3 of the list, still to discuss).

## Tests
- API: 1555 passed, 0 failed (22 new: who may raise / answer / decide, reasons required, not started -> cancelled at once, started -> manager decides, cancel after start (stop_change), continue, confirm, twice -> 409, logs + bells). Database tests: 52 passed.
