# Item 186: Turnaround times on the request form

Written for: the D-Map team (developer). Status: BUILT 2026-12-24 (0.133.0). PATCH NEEDED `database/patches/2026-12-24_turnaround_times.sql`.

## Request (user, 2026-12-24)
"Digilabs Turnaround Times.xlsx: jab requester 'What type of project do you need' select karta hai, 'What type of work' ke hisab se
table dikhega, project ke niche. PC me table, mobile me cards. Database me dalna, link kara hua rakhoge to better."
Later: "view hide show (open / close) ke hisab se rakhna, bada table hua to problem hogi."

## Decisions (user, 2026-12-24)
- Excel sheet -> type of work: Artwork -> Design & Graphics (1), Video -> Video & Animation (2), Web Application -> Web & Digital
  Solutions (4), Content Writing -> Content Writing (3), Shoot -> Photo, Video & Audio Shoot (5). Consulting & Advisory (6): no table.
- Shown after a project type is chosen. Only the table (the "Please note" points of the Excel are not shown).
- Data in the database now; a new Excel = run the generator again + patch (no admin screen yet).
- Open / close box, OPEN at first (first build was closed; user 2026-12-24: "by default open rahega, table dikhna chahiye").

## What changed
- Migration `040_turnaround_times.sql`: table `turnaround_times` (request_type_id FK -> request_types, sheet_name, sort_order,
  task_label, low_text, medium_text, high_text, ultra_text, status).
- `scripts/generate-turnaround-seed.js`: reads `docs/Digilabs Turnaround Times.xlsx` -> seeder `008_turnaround_times.sql` (fresh DB)
  + patch `2026-12-24_turnaround_times.sql` (live DB: table when missing, rows upserted, rows not in the Excel set inactive). 18 rows:
  Artwork 4, Video 3, Web Application 5, Content Writing 2, Shoot 4.
- API `GET /reference/turnaround-times` (any signed-in user): `{ levels: [Low, Medium, High, Ultra], items: [{ requestTypeId, sheet,
  rows: [{ task, low, medium, high, ultra }] }] }`. A query error (e.g. before the patch) is written to error_logs and an empty list comes back.
- Request form (`frontend/pages/requestNew.js`): under "What type of project do you need?", an open box "Typical turnaround times:
  <sheet>" with Show / Hide; open = a table on a computer (Task type | Low | Medium | High | Ultra), cards on a phone (<= 768 px).
  It changes when the type of work or project changes; no box for a type without rows.
- CSS `.tat-*` in `frontend/assets/css/app.css`; icon `chevron-down` in `frontend/assets/js/core/dom.js`.

## Logging
Reading reference data is not logged (same as the other dropdown lists). Errors go to error_logs (source reference.turnaround_times).

## Migration / patch
- `npm run -s db:build` done (40 migrations, 8 seeders).
- Patch tested twice on old-build-033 + all patches up to 2026-12-24_monthly_summary.sql: CHECK table 1, active_rows 18, types 5,
  migration 1; rows, table and schema_migrations the same as a fresh build.
- The legacy migration keeps master data, so it does not touch this table.

## Tests
API test "186": rows per type, exact Excel text with line breaks, levels; any user can read, no sign-in = 401. API 1736 passed, DB 52 passed.
