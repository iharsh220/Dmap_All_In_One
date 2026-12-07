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
| GET | `/field/users` | HO | Field users of their divisions, filters `level`, `q` |

Who sees which doctors:
- MR: own doctors (`sap_code`).
- AM / RM / ZM: own doctors plus those of the people reporting to them.
- NSM / HO level: the whole division.
- HO staff: by the scope of their grant.

## Logged events
- `FIELD.ACTIVITY_CREATED`, `UPDATED` and `DELETED` (before / after, reason).
- `DATA.REPORT_VIEWED` for the doctor list (`doctor`) and the field-user list (`field_user`).

## Differences from legacy
- **Security fixes.** Legacy compared the field-user password in plain text. Its login "token" was just the SAP code in base64, so anyone could forge one. The HO user id was hard-coded to `123456`. Here field users use the normal login, hashed passwords and sessions.
- Legacy showed every active activity of the division to everyone and ignored `visible_to`. Here `visible_to` is applied.

## Waiting for a decision (not built)
1. **Field-user login** (user: decide later). Legacy logs in with SAP code / employee code + password. Today the API logs in by email, and only `@alembic.co.in` emails are allowed.
   - Should field users sign in with their SAP / employee code?
   - Do they have company emails?
2. ~~Activity SSO links~~: **DROPPED** (user, 2026-12-07: "single sign-on nahi use karte"). Legacy `open_activity` / `sso_check` and the `activity_access` table are not migrated. `activity_link` stays a plain link.
3. **Excel upload** of field users and doctors: part of the legacy import tool.

## Tests
`npm run test:api`: 22 field checks (391 in total).
