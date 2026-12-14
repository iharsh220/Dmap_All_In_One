# PLAN-91: Mail to another division goes to all its managers + leads (CC)

Status: ✅ DONE v0.60.0 (2026-12-14). Defaults: CC people get no bell (mail CC only); only the hand-over mails carry the CC; PMT mails unchanged.

## What the user asked
When a project, task or change is given to a division, today the mail goes only to the one manager who was picked.
Example: Video has 2 managers (Mohan Patil, Prashant Khade) and 1 Creative Lead (Prathamesh Shengale).
The picked person gets the mail; the other two get nothing.

Wanted:
- **ONE mail** (not one mail per person).
- **To:** the person who was picked = the main responsible person.
- **CC:** all the other managers of that division + all Creative Leads of that division.
- The picked person stays the only one responsible (accept / assign / approve stays with them, see the 2026-12-11 answer: only the assignee accepts).

## Where it applies
1. A task is given to another division (Others / delegation to a division manager).
2. A change is given to a division / its manager.
3. A project (work request) comes to a division (new request, transfer to another team).
4. Reassign to another manager of the division (the new person is To, the rest CC).

## How (draft)
- The mail worker already sends CC (`payload.cc` in `notify.service.js`, used by `worker/notifications.js`). No new mail code is needed.
- New helper `notify.divisionCc(divisionId, exceptUserId)`: active users with MANAGER or CREATIVE_LEAD in that division, minus the picked person, minus users without email.
- Build one notification for the picked person with `payload.cc = [emails]`.
- In-app (bell): the picked person gets it as now. Open question: do the CC people also get an in-app "FYI" item?
- Audit: the event log records the recipient and the CC list (emails masked as the worker does now).
- Tests: Video with 2 managers + 1 lead → 1 outbox mail, To = picked, CC = 2; inactive user not in CC; picked person not repeated in CC.

## Open questions (ask Monday)
1. Do the CC people also get the in-app bell notification, or only the mail?
2. Should the PMT's own mails (approval etc.) also CC the leads? (Assumed: no, only the division hand-over mails.)
3. Should later mails on the same task (submitted, approved, overdue) also CC the team, or only the first hand-over mail? (Assumed: only the hand-over.)

## Log
- 2026-12-11: listed from the user's request. The user checked on the current DMap: the picked Video manager got the mail, the other manager and the lead were not in CC.
