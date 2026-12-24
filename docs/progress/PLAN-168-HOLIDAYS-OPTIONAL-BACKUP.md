# Item 168: Yearly holiday list (regional + optional), 3 optional leaves a year, backup on a leave

Written for: the D-Map team (developer and admin). Version 0.119.0, 2026-12-24.
**Patch needed:** `database/patches/2026-12-24_holiday_kind_leave_backup.sql` (after `2026-12-23_help_contacts.sql`).

## Request (user, 2026-12-24)
- The company gives a holiday list per year (January to December), see `docs/HO HOLIDAY LIST 2027.pdf`.
- Regional holidays: already there.
- Optional holidays: a person may take only 3 a year, never more.
- Backup: a person going on leave must keep someone of their team as backup. The mail to the managers says who the backup is.
- Every year the admin uploads an Excel: regional and optional in 2 separate sheets. A demo Excel in this format is needed.
- Backup for every leave except SHL.
- In the calendar a holiday cannot be chosen, it shows that the day is a holiday; Saturday and Sunday are not counted.

## Decisions (user answers, 2026-12-24)
| Question | Answer |
|---|---|
| Which day types need no backup | Short Hours and WFH |
| Who can be the backup | active people of the same division |
| Tell the backup too | yes: bell + email |
| Optional leave rule | only a day of the optional list, at most 3 in a year |
| Upload when the year already has a list | replace the year's list; preview first, then confirm |
| Regional holiday inside a Full day leave | not counted (like Saturday and Sunday) |

## What was built
**Database** (migration `038_holiday_kind_leave_backup.sql`, patch):
- `holidays.kind` (`regional` / `optional`), every existing holiday stays regional;
- `leaves.backup_user_id` (FK users), empty for old leaves;
- log event `HOLIDAY.IMPORTED`.

**Holidays** (`backend/src/services/holiday.service.js`, Dashboard > Setup > Holidays):
- Only regional holidays are days off (lead times, task start dates, reminders, leave days). Optional ones stay working days.
- The page shows the year in two lists (Regional, Optional), "Add one day" with the kind, "Download Excel format" and "Upload Excel".
- Upload: sheets `Regional` and `Optional`, columns Date (01-01-2027) and Holiday. First a preview: added / changed / removed, mistakes (bad date, empty name, the same day twice); saved only on "Save this list". It replaces the list of that year. Optional leaves already taken on a removed optional day stay, and the preview says so.
- Demo file for the admin: `docs/Holiday_List_2027_Upload_Format.xlsx` (the 2027 list of the PDF: 10 regional, 7 optional, plus a "How to fill" sheet).

**Leaves** (`backend/src/services/leave.service.js`, Dashboard > Leaves form):
- A leave cannot start or end on a Saturday, a Sunday or a regional holiday. The calendar greys these days out and shows the holiday name; the server checks it again.
- Days count skips weekends and regional holidays.
- Optional Leave: the calendar shows only the optional holidays not taken yet; the form says "2027: 1 of 3 used". The server refuses another day and a 4th one in the year.
- Backup (all day types except Short Hours and WFH): a list of the same division, people on leave those days are shown and cannot be picked. The "Leave applied" mail says `Backup: name (email) covers the work`; the backup gets a bell + email "You are the backup for ...". Changing the backup is logged and the new backup is told.
- The Excel import of old leaves is not checked by these rules; it may have a `backup_email` column.
- Old leaves without a backup keep working; only a change of dates / day type asks for a backup.

## Logs
- `HOLIDAY.IMPORTED`: before / after of the whole year, file name, counts.
- `HOLIDAY.ADDED` / `HOLIDAY.REMOVED`: now with the kind.
- `LEAVE.CREATED` / `LEAVE.UPDATED`: `backup_user_id` in the after data / changed fields.
- Bell + email of the backup: normal notification rows (`NOTIFICATION.SENT` etc.).

## Tests
API: holiday upload (403 for others, preview, save, mistakes, replace, format download, kinds), leave rules (no backup, team list,
holiday / Saturday start, backup from another division / self / on leave, 2 days over Holi, mail + bell to the backup, backup
change, Short Hours and WFH without backup, optional list and the 3 limit, old leave edit). Patch tested twice on an old database: same as the build.

## To do (user)
1. Run the patch (CHECK: kind_column 1, backup_column 1, backup_fk 1, event 1, migration 1, optional_holidays 0).
2. Dashboard > Setup > Holidays > year 2027 > Upload Excel > `docs/Holiday_List_2027_Upload_Format.xlsx` > Save this list.
3. Check that Admin > Users has every person in their division (the backup list comes from there).

## Next
Item 169 (user, same day): the same calendar rules in the D-Map app for everyone, and "on leave" shown everywhere. See `PLAN-169-APP-HOLIDAYS-ON-LEAVE.md`.
