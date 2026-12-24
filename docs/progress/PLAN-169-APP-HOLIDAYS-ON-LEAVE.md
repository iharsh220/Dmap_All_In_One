# Item 169: Holidays and weekends blocked in the whole D-Map app; "On leave" shown everywhere

Written for: the D-Map team (developer). Status: LISTED, not started (user asked to do it after item 168).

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
