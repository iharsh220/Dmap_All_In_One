# Item 59: Auto-migration (legacy data -> new DB) before the production launch

Asked by the user on 2026-12-10: "mujhe automigration ka code karna hai ... production par launch karunga usse phele automigration chahiye, tab jake real data ke sath khel sakunga". In short: before launching on production, the user needs an automatic migration of the legacy data, so they can work with real data.

**State: ⏳ TO DO, not started. All questions answered (see Decisions); ready to build when the user says so.**

## Goal
One command, not hand-run SQL files, that moves the legacy data (`alembicdigilabs_Digi_dmap`, read-only) into the new DB (`alembicdigilabs_Digi_dmap_revamp`). Every run is a full fresh load (decision 2), so the user can test with real data before go-live and run it once more on the go-live day.

## What exists today (starting point)
- `database/legacy-migration/sql/01_setup_and_users.sql` … `08_others.sql` + `99_validate.sql`: the migration in SQL parts, run by hand in phpMyAdmin.
- `database/legacy-migration/generate-master-data-seed.js`
- `docs/MIGRATION-RUN.md` (manual steps, "Go-live ke din") and `docs/progress/MIGRATION-PROGRESS.md`
- `legacy_id_mappings` + `migration_issues` tables (old id -> new id, problems per row)
- LATER L8: the 2026-12-07 live import was a trial; go-live = stop legacy -> restore the new DB -> run 01-08 + 99 again.

## Decisions (user, 2026-12-10)
1. **Where it runs: a server command only**, `npm run migrate:legacy` (no admin-panel button).
2. **Every run = a full migration into the new DB.** In the user's words: "new database me pura migrate, purana as it is rahega usme koi change nai karne". The legacy DB stays exactly as it is and is never changed. Each run loads everything again (not a top-up).
3. **Old files come along in the same run** ("files ke folders pata hai to files bhi kar dena"). Legacy folder: the old API's `uploads/` folder (`/digilabs/dmap/api/uploads/...`), laid out as `<project>/<task>/<user>/<V1|V2...>/<file>` (`Dmap_Backend/middleware/uploadMiddleware.js`, `userController.js`). The run copies (never moves) them to `storage/uploads/legacy/...` and checks every file record (today's `npm run migrate:check-files`). Missing files go into a report, not an error.
4. **Test data made in the new app is removed at go-live.** Only the real legacy data stays; users and settings are kept.

## Must have (house rules)
- The legacy DB is only read, never changed.
- Every run and step is logged (run id, counts per table, time taken, issues).
- A dry-run report first: what would be added, skipped or have problems.
- Ends with the `99_validate` checks (legacy counts vs new counts).
- No secrets printed; DB settings come from `.env`.
- Tests + docs (`MIGRATION-RUN.md`) updated.
