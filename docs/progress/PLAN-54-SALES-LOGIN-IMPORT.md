# Item 54: sales (field force) login + CSV import

Asked by the user 2026-12-10 (replaces LATER L3 and FIELD.md "Waiting for a decision" 1 + 3). Order: after item 53 (UI first, user 2026-12-10).

## Legacy (read-only study, Dmap_Backend/controller/salesUserActivityController)
- Own `sales` table. `POST /salesusers/sales_login` `{identifier, password, loginType: email|sapcode|empcode}`; password compared in plain text; token = base64 of the SAP code (forgeable). Used by the separate "Alembic Field Force" app, not by D-Map pages.
- `GET /salesusers/sales_activities` (token) = the activities of that sales user.
- HO import: `POST /salesusers/upload_sales_users` + `/upload_doctors` (csv field `csv_file`, division of the HO user). Deletes ALL sales / doctors of the division, then inserts the CSV rows. Starting password = division name (plain text).
- CSV columns: sales `emp_code, emp_name, level, hq, region, zone, sap_code, am_sapcode, rm_sapcode, zm_sapcode, mobile_number, email_id`; doctors `dr_name, dr_pcode, sap_code, speciality, prescriber_status`.

## Decisions (user, 2026-12-10)
1. **Same request shape** for the sales login API (`identifier, password, loginType`), so the Field Force app only changes its base URL. Inside: hashed password, real session token, lockout, logs.
2. **Password = set-password link** (no default password). After import each new sales user gets a set-password email (30-min link, can be re-sent by HO). No email = cannot sign in until HO adds one (listed in the import result). SMS: not available today.
3. **Re-upload = update + deactivate missing**: match sales users on `emp_code`, doctors on `dr_pcode` (per division); update existing, add new, set missing ones inactive. Nothing deleted; every row change logged; import summary (added / updated / deactivated / skipped with reasons).

## Answered while building
- Field users also have `@alembic.co.in` emails (user 2026-12-10): normal domain rule, no exception.
- Same `sales_activities` response shape for the Field Force app.

## Phases (all ✅ 2026-12-10)
✅ A login API (legacy shape) + `sales_activities` · ✅ B import sales users (csv / xlsx, preview, summary, set-password mails) · ✅ C import doctors · ✅ D HO screens: built as the **Field force** page in the app (`/field`), not inside the Dashboard · ✅ E tests (26 new checks, API 846/846, DB 52/52) + docs (FIELD.md, API.md, CHANGELOG 0.48.0) + patch `database/patches/2026-12-10_field_import_events.sql`.


## Result (2026-12-10)
- Backend: `services/salesApi.service.js`, `services/fieldImport.service.js`, `utils/sheet.js`, `routes/sales.routes.js`, new routes in `routes/field.routes.js`.
- Frontend: `pages/field.js` (division picker; tabs Field users / Doctors / Activities / Upload).
- Patch for the live DB: `2026-12-10_field_import_events.sql` (FIELD.USERS_IMPORTED, FIELD.USER_CHANGED; check = 2). Run by the user 2026-12-10, check = 2 ✅.
- Chrome check at 1366 and 390: preview, import, tabs, add activity work; no errors; no sideways scroll; manager does not see the item.
