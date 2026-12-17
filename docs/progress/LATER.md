# "Baad me karenge": things the user decided to do LATER

The user's own decisions to postpone. **Do not ask again until the user brings it up.**
When an item is done or decided, move it to "Done / decided" with the date.

| # | Topic | What is open | Decided to postpone on | Notes |
|---|---|---|---|---|
| L1 | Weekly report | PowerPoint (PPT) as in legacy, or Excel only? | 2026-12-07 | `docs/progress/PLAN-2f-2-REPORTS.md` |
| L2 | Pivot Excel export | At launch or later? | 2026-12-07 | same plan file |
| L3 | Field-user login | DECIDED 2026-12-10, now item 54: see PLAN-54-SALES-LOGIN-IMPORT.md | 2026-12-07 | |
| L4 | Old files (legacy `uploads` folder). DECIDED 2026-12-10: copied by the auto-migration, item 59 (PLAN-59) | Not copied for now: only new files are used. If needed later, the user copies the legacy `uploads` folder to `storage/uploads/legacy/` and asks which command to run: `npm run migrate:check-files` (then `-- --record`). | 2026-12-07 | The 8053 file records ARE migrated (part 06); without the folder their download gives "file not found", nothing else breaks. `docs/MIGRATION-RUN.md` step 3 |
| L10 | `LEGACY_UPLOAD_DIR` (old files folder for `npm run migrate:legacy`) | The user gives the folder LATER (2026-12-11: "bhot sari files hai, baad me deta hu"). Until then the migration loads the 8053 file records without the files (download = file not found). | 2026-12-11 | When given: set `LEGACY_UPLOAD_DIR` in `.env` or run `npm run migrate:legacy -- --apply --files <folder>`; files are copied (not moved), missing ones are listed in the report |
| L5 | Postman | The user imports the collection only at the very end, after everything is built | 2026-12-07 | Keep extending `npm run postman:build` meanwhile |
| L8 | Final data migration at go-live | The live import of 2026-12-07 is a trial: the legacy app is still in use (small count gaps from new rows). At go-live: stop the legacy app → restore the new DB from the pre-import backup → run 01-08 + 99 again. | 2026-12-07 | `docs/MIGRATION-RUN.md` "Go-live ke din". 2026-12-10: the user wants this AUTOMATIC before launch, item 59 (PLAN-59-AUTO-MIGRATION.md) |
| L9 | PMT admin panel | PMT has no admin panel today. Add one or not? The user will tell later. | 2026-12-07 | Admin panel itself stays an exact legacy copy (D-033) |
| L7 | Business questions Q1-Q7 | Still open, legacy behaviour is used until answered | earlier | `docs/DECISIONS.md` |

## Done / decided
- 2026-12-07: L6 Frontend brief given (cards on mobile / table on PC, pins, waiting-for-me first, max 5 devices, admin panel stays exactly like legacy) → docs/progress/PLAN-04-FRONTEND.md.
- 2026-12-07: Activity SSO links: **dropped** (no single sign-on), see D-028.

- **Brand library (item 87), hidden 2026-12-17 (item 108):** the user wants it later. Switch: `BRAND_LIBRARY` in `frontend/assets/js/core/features.js`. Do not ask until the user brings it up. Brand folders (103.5) belong to the same topic.
