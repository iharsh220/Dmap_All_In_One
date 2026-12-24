# Item 185: Request form, the urgency is picked from the go live date

Written for: the D-Map team (developer). Status: BUILT 2026-12-24 (0.132.0), frontend only, no database change, no patch.

## Request (user, 2026-12-24)
"New project request me 'How urgent is your request?' nai dikhana hai. Direct 'When do you want to go live?' dikhega, jo date select
karega uske hisab se konsa request hai niche dikhega aur wahi auto select ho jayega. 24 hours baad wala date select kar sakte hai,
weekends + holidays count nai honge (holiday list hai). Database me changes nai aayenge."

## What changed (`frontend/pages/requestNew.js`, `frontend/assets/css/app.css`)
- The question "How urgent is your request?" is gone. "When do you want to go live?" comes first.
- Go live date: at the earliest the next working day after the day the request is sent (today, or the "send on a later day" date).
  Weekends and regional holidays (holiday list) are grey and cannot be chosen.
- Urgency = working days from the send day to the go live date (weekends + regional holidays not counted), with the lead days of
  `backend/src/utils/leadTime.js`:

  | Working days | Urgency |
  |---|---|
  | 7 or more | Planned early (Visionary) |
  | 5-6 | Normal (Well-timed) |
  | 3-4 | Urgent (Rushed) |
  | 1-2 | Very late (Delayed) |

- Under the date: "Urgency (picked from the go live date)" with the 4 cards, read only; the picked one is marked, the others faded,
  plus a line "<urgency> was picked from your go live date (N working days from today)" and the tentative-timeline note.
- Editing a request already with the manager: while the go live date is not changed, the urgency stays as it was.
- The request still sends `priority` (same API), so Dashboard, reports, Excel, emails and the manager screens work as before.

## Not changed
- Backend + database: the API still accepts any working day from today (older clients); only the form asks for tomorrow or later.
- The manager's "Edit details" keeps its own urgency field.

## Logging
Unchanged: the request is logged as before (WORK_REQUEST.CREATED with its priority and go live date).

## Migration / patch
None.

## Tests
Lint OK. Mapping checked with a small script (Thu 24 Dec + a holiday on 25 Dec: first day Mon 28 Dec; 28-29 Delayed, 30-31 Rushed,
1-4 Jan Well-timed, 5 Jan Visionary). No API change, API tests not rerun. The user checks the form.
