# Item 180: My Team > Team calendar (month)

Written for: the D-Map team (developer). Status: BUILT 2026-12-24 (0.130.0), no database change, no patch.

## Request (user, 2026-12-24)
"Next 2 weeks dala hai na usko proper calendar hi kardo, easy padega, all time rahega, manager dekh sakte hai aaram se."
Decisions:
- a month calendar (Mon-Sun, like Google Calendar), previous / next month, filters division + person
- open + done work: future days = due work; past days = work done that day (tick) and open work still overdue (red)
- click a day = popup with that day's full list

## Rules
- Who: managers / Creative Leads (their creative divisions), admin (every division). Artists, PMTs: no tab, API 403.
- Due = open tasks / changes assigned to an artist (pending / accepted) whose CURRENT round deadline is that day
  (same deadline as everywhere). A passed day = "overdue", today or later = "due".
- Done = a round (new task or change) whose end date is that day, not cancelled; person = the last artist of that round.
- Leaves = every leave covering the day (Full day / Optional / Half day / Short hours / WFH).
- Weekends grey; regional holidays grey with their name. Today outlined. Days of the next / previous month faded.
- Totals (this month only): due, overdue, done, leave days.

## Built
- `GET /team/calendar?month=YYYY-MM&division=&user=` (`team.service.calendar`), logged DATA.REPORT_VIEWED (resource team_calendar).
  A wrong month = this month.
- `frontend/pages/team.js`: tab "Team calendar" (`?view=plan`, replaces "Next 2 weeks"); per day one line per person with
  red (overdue), blue (due), green ✓ (done) counts and leave lines; at most 4 lines, "+N more"; click = day popup with
  Overdue / Due / Done / On leave lists (each task opens). Phone: one day per row, only this month's days.
- CSS `.cal-*` in `app.css` (the old `.plan-*` table styles removed).
- `GET /team/forecast` (item 178) stays for the API, the page no longer uses it.

## Tests
- API: item 180 block (whole weeks + today + weekends, leave, overdue vs due, open + done per person = database, other
  month + one person, wrong month, manager scope, artist 403, log).

## 0.130.1 (user 2026-12-24: "custom year and month bhi select option do")
- Month box (January..December) and Year box (5 years back to next year, plus the shown year) next to the arrows; no API change.
