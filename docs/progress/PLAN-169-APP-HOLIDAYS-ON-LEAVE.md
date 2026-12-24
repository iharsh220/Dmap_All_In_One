# Item 169: Holidays and weekends blocked in the whole D-Map app; "On leave" shown everywhere

Written for: the D-Map team (developer). Status: BUILT 2026-12-24 (0.121.0), no database change, no patch.

## Request (user, 2026-12-24)
"dmap me bhi yaad rakhna holiday and weekend select na kar sake koi bhi na managers na pmt and if koi optional leave par ya
leave par hai to dmap me dikhna chahiye ke ye leave par hai sare jaghe easy padega to understand everyone.. iske baad ke list me dalo"

## Meaning
1. In the D-Map app (not only the Dashboard leave form) no one, neither managers nor PMT, can choose a Saturday, a Sunday or a
   regional holiday in any date box (deadlines, start / end dates, go-live dates, ...). The calendar greys them out and shows the
   holiday name; the server refuses them too.
2. When a person is on leave or on an optional leave, D-Map shows it everywhere the person appears (for example task lists, the
   assign list, My Team, project and task pages), so everyone understands at once.

## Ready from item 168
- `frontend/assets/js/datePick.js`: an `<input type="date">` takes `data-holidays`, `data-strict` and `data-only`.
- `GET /holidays?kind=regional&year=` (everyone).
- `GET /leaves/backups` already returns `onLeave` per person.

## Questions to ask before starting
- Which date boxes (all, or some, such as filters, stay free)?
- Old data with a weekend date: keep as it is?
- "On leave" for today only, or also for the dates of a task (for example the assign list for a task due next week)?
- Who sees the leave type (optional / full day): everyone, or only managers?

## Decisions (user, 2026-12-24)
| Question | Answer |
|---|---|
| Which date boxes | Work dates only (deadline, start / end, go-live, hold extension ...). Filter and report dates stay free. |
| Old data on a weekend / holiday | Kept as it is; only a CHANGED date must be a working day. |
| When "On leave" shows | Today everywhere + in the assign lists also a leave inside the task dates (e.g. "On leave 26-28 Dec"). |
| Who sees the leave type | Everyone ("On leave (Half day)"); Short Hours / WFH show as "WFH" / "Short hours", not "On leave". |
| Go live date (request form, Edit details) | Blocked too (was "any day" before; changed by the user 2026-12-24). |
| Super Admin "Correct data" dates | Blocked too. |

## Built (0.121.0)
### Work dates: no Saturday, Sunday or regional holiday (everyone, also managers and the Super Admin)
- Server (the real rule): `deadline.service.assertDate` (task / change deadline on create, assign, reassign, accept change,
  "Change the deadline", templates, sister vertical wished date), `workRequest.service` (go live date, tentative date by the
  manager), `admin/correct.service` (start, end, deadline, tentative, go live). Message names the day and the next working day.
- Only a NEW or CHANGED date is checked: a weekend date already saved (old data) stays and does not block other edits.
- Artist "When will you start?" already refused weekends + holidays (item 88). Leaves: item 168.
- Calendar: `datePick.js` `data-work` attribute = weekends + regional holidays grey (holiday name shown);
  `DMapDate.setWorkHolidays()` is filled once after sign-in (app: `core/session.js`, Dashboard: `admin-app.js`).
  App boxes: task deadline (person + deadline), template rows, sister vertical, change deadline, artist start date,
  Edit details go live, Correct data dates; request form go live is strict now. Dashboard: task / change Edit deadline.
- Left free (not work dates): filters and report ranges, field activity dates, "Away until" / cover dates, work report date.
- Old rule C13 ("manager may pick a weekend, warned") replaced; old tests changed to expect 400.

### "On leave" everywhere (today) + in the assign list (dates of the task)
- `GET /leaves/today` (anyone signed in): `{ date, items: [{ userId, name, dayType, from, to, away }] }`; no reason / remarks.
- Optional Leave now counts as on leave (with Full day / Half day) also for the Creative Lead cover rule (`cover.ON_LEAVE`).
- Tag text: "On leave (Full day)", "On leave (Half day)", "On leave (Optional)", "WFH", "Short hours" (WFH / Short hours are
  blue and not "on leave"). Shown on: "With" column + cards + the people window, task page (Artist), change page (Artist),
  project page (Requested by, each task's person), My Team, a team member's page, sister vertical manager list, assign list
  (leave inside the task dates with its type; WFH / Short hours today).
- The app loads the list after sign-in and every 5 minutes (`components/onLeave.js`).
- Not done: Dashboard (admin) tables do not show the tag.
