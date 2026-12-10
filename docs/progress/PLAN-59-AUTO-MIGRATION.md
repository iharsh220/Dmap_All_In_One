# Item 59: Auto-migration (legacy data -> new DB) before the production launch

Asked by the user on 2026-12-10: "mujhe automigration ka code karna hai ... production par launch karunga usse phele automigration chahiye, tab jake real data ke sath khel sakunga". In short: before launching on production, the user needs an automatic migration of the legacy data, so they can work with real data.

**State: ⏳ TO DO, not started.** Saved to the list only; build it when the user says so.

## Goal
One command, not hand-run SQL files, that moves the legacy data (`alembicdigilabs_Digi_dmap`, read-only) into the new DB (`alembicdigilabs_Digi_dmap_revamp`). It must be safe to run again (fresh start or top-up), so the user can test with real data before go-live and run it once more on the go-live day.

## What exists today (starting point)
- `database/legacy-migration/sql/01_setup_and_users.sql` … `08_others.sql` + `99_validate.sql`: the migration in SQL parts, run by hand in phpMyAdmin.
- `database/legacy-migration/generate-master-data-seed.js`
- `docs/MIGRATION-RUN.md` (manual steps, "Go-live ke din") and `docs/progress/MIGRATION-PROGRESS.md`
- `legacy_id_mappings` + `migration_issues` tables (old id -> new id, problems per row)
- LATER L8: the 2026-12-07 live import was a trial; go-live = stop legacy -> restore the new DB -> run 01-08 + 99 again.

## To decide with the user when we start
1. Where it runs: a Node command on the server (`npm run migrate:legacy`), a button in the admin panel, or both.
2. Full re-run (empty the new DB first) or top-up (only new / changed legacy rows since the last run).
3. Old files (LATER L4: the legacy `uploads` folder) in the same run or separate.
4. Data added in the new app during testing: keep it or wipe it at go-live.

## Must have (house rules)
- The legacy DB is only read, never changed.
- Every run and step is logged (run id, counts per table, time taken, issues).
- A dry-run report first: what would be added, skipped or have problems.
- Ends with the `99_validate` checks (legacy counts vs new counts).
- No secrets printed; DB settings come from `.env`.
- Tests + docs (`MIGRATION-RUN.md`) updated.
