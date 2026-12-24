# Item 178: My Team > "Next 2 weeks" (workload forecast)

Written for: the D-Map team (developer). Status: BUILT 2026-12-24 (0.128.0), no database change, no patch. REPLACED in the page by the Team calendar (item 180, 0.130.0); the API stays.

## Request (user, 2026-12-24)
Idea E of the management list: managers see the next 2 weeks of work of each person, with leaves and holidays.
Decision: in the app, on My Team, as a new tab "Next 2 weeks".

## Rules
- Who: managers and Creative Leads (their creative divisions), the admin (every division). Artists and PMTs: no tab, API 403.
- Days: today + the next 13 days (India date). Saturday, Sunday and regional holidays are grey (holiday name on hover).
- Due on a day = open tasks / changes assigned to the person (pending or accepted) whose CURRENT round deadline is that day
  (same deadline as everywhere in the app). "Overdue" = that deadline is before today.
- Leave on a day = the person's leave covering it: Full day / Optional Leave / Half day / Short Hours / WFH
  (Full day, Optional, Half day = away: yellow cell, counted in "days away").
- Red border = work due on a weekend / holiday or while the person is away.
- People sorted by most work (due + overdue) first.

## Built
- `GET /team/forecast` (`team.service.forecast`), logged DATA.REPORT_VIEWED (resource team_forecast).
- `frontend/pages/team.js`: tab "Next 2 weeks" (`?view=plan`), one table per division: Member, Overdue, 14 day columns;
  click a number = list of the tasks (open a task from there); name opens the team member page; search filters names.
  Phone / tablet: the table scrolls sideways with the name column fixed.
- CSS `.plan-*` in `app.css`.

## Tests
- API: item 178 block (14 days + weekends, sums per person = database, a leave on its day, artist 403, log).
