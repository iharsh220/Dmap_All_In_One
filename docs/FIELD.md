# Field force API (phase 2f-3, 2026-12-07)

Code:
- `backend/src/services/field.service.js`;
- routes in `backend/src/routes/field.routes.js`.

Legacy: `Dmap_Backend/controller/salesUserActivityController/*`.

## Who is who
- **Field user:** a normal user with the FIELD_USER role and a `field_profiles` row. The row holds:
  - `emp_code`, `sap_code`;
  - level `MR` / `AM` / `RM` / `ZM` / `NSM` / `HO`;
  - division, HQ / region / zone;
  - the SAP codes of their AM / RM / ZM.
- **HO staff:** D-Map users with `field_activity.manage` (division or tenant scope; admins by default). They manage activities and see doctors and field users.

## Endpoints
| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/field/me` | field user | Own profile |
| GET | `/field/activities` | both | **Field user:** ACTIVE activities of their division whose `visible_to` contains their level. **HO:** activities of their divisions, with filters `status`, `divisionId`, `q`; `mine=true` gives the field-user view. |
| GET | `/field/activities/:id` | both | Hidden (`404`) if not visible to the caller |
| POST | `/field/activities` | HO | `{ divisionId, name, visibleTo: ['MR','AM'] or 'ALL', startDate, endDate, activityLink, dataLink (http/https only), description, comment, status }` |
| PATCH | `/field/activities/:id` | HO | Any field + optional `reason`; `409 NO_CHANGE` |
| DELETE | `/field/activities/:id` | HO | Soft delete, optional `reason` |
| GET | `/field/doctors` | both | `q`, `sapCode`, `divisionId`. Visibility is below. |
| GET | `/field/users` | HO | Field users of their divisions, filters `level`, `q`, `divisionId`. Also returns `email`, `has_password`, `last_login_at`. |
| GET | `/field/divisions` | HO | Divisions the caller can manage (for the picker) |
| POST | `/field/import/users` | HO | Upload (multipart `file` or `csv_file`, CSV / XLSX, max 10 MB) + `divisionId`, optional `dryRun=true` for preview |
| POST | `/field/import/doctors` | HO | Same shape as above, for doctors |
| GET | `/field/imports` | HO | Last 20 uploads of a division (`divisionId`) |
| GET | `/field/import/template/:kind` | HO | Empty CSV with the right headers (`users` or `doctors`) |
| POST | `/field/users/send-links` | HO | `{ divisionId, userIds? }`: set-password links to field users who have no password yet (max 500) |

Who sees which doctors:
- MR: own doctors (`sap_code`).
- AM / RM / ZM: own doctors plus those of the people reporting to them.
- NSM / HO level: the whole division.
- HO staff: by the scope of their grant.

## Logged events
- `FIELD.ACTIVITY_CREATED`, `UPDATED` and `DELETED` (before / after, reason).
- `DATA.REPORT_VIEWED` for the doctor list (`doctor`) and the field-user list (`field_user`).

## Differences from legacy
- **Security fixes.** Legacy compared the field-user password in plain text. Its login "token" was just the SAP code in base64, so anyone could forge one. The HO user id was hard-coded to `123456`. Here field users get real sessions and hashed passwords (login by SAP / employee code / email).
- Legacy showed every active activity of the division to everyone and ignored `visible_to`. Here `visible_to` is applied.

## Field-user login (item 54)
Field users (sales / field force) sign in with their **SAP code, employee code or email** + password.
- `POST /salesusers/sales_login` with `{ identifier, password, loginType: 'email' | 'sapcode' | 'empcode' }`. Same request shape as legacy, so the field app keeps working.
  - `400` missing fields / bad `loginType`; `401` "Invalid login details."; `409` session limit.
  - Success: `{ success: true, token, expiresAt, data: [profile row in the legacy shape] }`. The token is a normal session token (`dms_...`), not base64 of the SAP code.
  - Only users with a field profile can use it, and exactly one must match. Rate limited. Failures log `AUTH.LOGIN_FAILED` (channel `field_app`).
- `GET /salesusers/sales_activities` (Bearer token): the activities the user may see, in the legacy keys.
- Field users also use company emails (`@alembic.co.in`), so the normal email login works too.
- Passwords are hashed. New users get a **set-password link by email** (30 min), not the division name.

## Upload of field users and doctors (item 54)
Page: **Field force** (`/field`, menu item for users with `field_activity.manage`). Pick a division, then Upload: download the template, Preview, then Import now.

Field users file columns: `emp_code, emp_name, level, hq, region, zone, sap_code, am_sapcode, rm_sapcode, zm_sapcode, mobile_number, email_id` (required: emp_code, emp_name, sap_code, email_id).
- Matched on `emp_code` in the division. New = add (field user + profile + FIELD_USER role on the division). Existing = update, inactive = reactivate.
- People **missing from the file** become inactive and their sessions end. Nothing is deleted.
- Rows are skipped (with a reason) for: bad / not allowed email, duplicate in the file, email already used by staff or another field user.
- After the import, set-password links go to new users. The result shows `links: { sent, failed }`.

Doctors file columns: `dr_name, dr_pcode, sap_code, speciality, prescriber_status`.
- Matched on `pcode` in the division. Add / update / reactivate. Doctors missing from the file are soft-removed (`deleted_at`).

Legacy routes still answer for old tools: `GET /salesusers/my_sales_users`, `GET /salesusers/my_doctors`, `POST /salesusers/upload_sales_users`, `POST /salesusers/upload_doctors` (same rules). The SSO paths answer `410 Gone`.

Logged: `FIELD.USER_CHANGED` and `FIELD.DOCTOR_CHANGED` per row, `FIELD.USERS_IMPORTED` / `FIELD.DOCTORS_IMPORTED` per upload (also a `data_imports` row).

## Decisions
1. Field-user login: **DONE** (item 54, see above).
2. Activity SSO links: **DROPPED** (user, 2026-12-07: "single sign-on nahi use karte"). Legacy `open_activity` / `sso_check` and the `activity_access` table are not migrated. `activity_link` stays a plain link.
3. Upload of field users and doctors: **DONE** (item 54, see above). Legacy deleted the whole division and re-inserted with password = division name; here it is update + deactivate missing, with hashed passwords.

## Tests
`npm run test:api`: 22 field checks (391 in total).
