# Item 173: order of "What type of work do you need?"

Written for: the D-Map team (developer). Status: BUILT 2026-12-24 (0.124.0), data patch needed.

## Request (user, 2026-12-24)
The request type dropdown in this order: Design, Video, Web, Shoot, Content, Consulting.
"Same name hoga bus sorting": the names stay as they are, only the order changes.

## Built
- No code change in the app: `GET /reference/request-types` already sorts by `request_types.sort_order`, then name.
  Today every type has sort order 0, so the list was A to Z.
- New order (sort_order): Design & Graphics 1, Video & Animation 2, Web & Digital Solutions 3,
  Photo, Video & Audio Shoot 4, Content Writing 5, Consulting & Advisory 6.
- The same order shows wherever the app uses this list (request form, Edit details, move to another type).
  Dashboard filters and reports keep A to Z.
- Admin can change it later: Dashboard > Master data > Request types > Sort order (logged as before).

## Migration and patch
- `database/legacy-migration/generate-master-data-seed.js` sets `sort_order` by name (Shoot is checked first because
  "Photo, Video & Audio Shoot" also has "Video"; an unknown name gets 99 = last). Seeder `005_master_data_alembic.sql`
  regenerated (only the request_types rows changed), build regenerated.
- Live: `database/patches/2026-12-24_request_type_order.sql`. It changes only rows whose sort order is still 0, so an
  order the admin set stays. Safe to run more than once. CHECK = the 6 types listed in the order above.
  Note: any other request type with sort order 0 on live gets 99 and goes to the end.
- Tested twice on the old 033 build + earlier patches: same as the new build.

## Tests
- API: item 173 check (the 6 types come in this order).
