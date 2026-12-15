# Item 59: Auto-migration (legacy data -> new DB) before the production launch

Asked by the user on 2026-12-10: "mujhe automigration ka code karna hai ... production par launch karunga usse phele automigration chahiye, tab jake real data ke sath khel sakunga". In short: before launching on production, the user needs an automatic migration of the legacy data, so they can work with real data.

**State: ✅ DONE v0.56.0 (2026-12-11).** `npm run migrate:legacy` (dry run) / `-- --apply`. How to run: docs/MIGRATION-RUN.md (top section).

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

## REMEMBER before the next migration run (user, 2026-12-14)
"jab migration work karenge tab ek baar database ka table schema dekh lena kyoke code me changes huve hai schema me changes huve hai".
Since the migration was written (v0.56.0, 2026-12-11) the new DB got more tables / columns (migrations 019-021 and patches:
file expiry, holidays, task templates, linked work, daily digest, SLA jobs, QC, task complexity, delegation, lead = manager rights ...).
Before the dry run:
1. Compare the CURRENT new schema (`database/build/`) with what `npm run migrate:legacy` fills: every NOT NULL column, new
   tables that need defaults / seed rows, triggers (status_history immutable), new enum values.
2. Look again at the legacy source tables (read-only) for columns the code now uses (dates, complexity, task types per division).
3. Update the mapping + the validate step, then dry run, then the user applies.

## Must have (house rules)
- The legacy DB is only read, never changed.
- Every run and step is logged (run id, counts per table, time taken, issues).
- A dry-run report first: what would be added, skipped or have problems.
- Ends with the `99_validate` checks (legacy counts vs new counts).
- No secrets printed; DB settings come from `.env`.
- Tests + docs (`MIGRATION-RUN.md`) updated.

## Log (2026-12-11, v0.56.0)
- `scripts/migrate-legacy.js` (+ `scripts/lib/sql.js`, the shared splitter; tests use it too).
- Dry run: new DB migrations up to date, legacy DB readable (SELECT), legacy row counts, what the new DB has now (cleared / kept), legacy files folder count. `NOT READY` + reason when something is missing.
- Apply: "type YES" (or `--yes`), `GET_LOCK` (one run at a time), reset (the reset patch file, so one list), `migration_issues` emptied (fresh list), parts 01-08, files copy (no overwrite) + check of every file record (missing -> `migration_issues`), 99 validate, verdict, report `storage/migration-reports/migrate-legacy-<mode>-<time>.md/.json`, audit MIGRATION.* rows.
- DB names: from `.env` (`DB_NAME`, `LEGACY_DB_NAME`); other names are swapped into the SQL automatically.
- Local test on the 2 Dec dump: users 222, projects 2194, tasks 2812, changes 1836, submissions 4562, files 8053, history 33423, leaves 697, feedback 410, reminder emails 17114; all differences 0 except sales 1 (known duplicate, reported); 7/7 checks OK; ~22 s; a second run gives the same result.

## Schema check before the real run (2026-12-15, v0.74.0) — the "REMEMBER" above is DONE
User: "phele schemas dekho and changes hai to vo batao ... migration start karna hai".
- Since v0.56.0 the new DB got: `attachments.expired_at`, `work_requests.files_warned_at` (item 60), `tasks.task_type_id` nullable
  (task for others), `users.whats_new_seen` (item 101), new tables `holidays`, `task_templates` + `task_template_items`,
  `file_annotations` (item 84), `brand_assets` (item 87). The other patches (linked work, digest, SLA, lead rights, reopen,
  assign to team, division task types) only add rows (events, rights, jobs, settings): no structure change.
- All new columns are NULL-able / have defaults, so parts 01-08 needed no change.
- **Fixed:** the reset step did not clear `file_annotations` (pins on images). After a re-import the attachment ids start at 1
  again, so old test pins would have shown on the wrong legacy images. Reset now TRUNCATEs it (also in the reset patch).
- Kept on purpose by the reset: brand library files, task templates, holidays (not project data).
- Local test (throwaway MySQL 8.4, v0.74.0 build + 2 Dec dump): dry run OK; apply twice SUCCEEDED (~22 s), every count diff 0
  except sales 1 (known), 7/7 checks OK; with 3 test pins + 1 brand file + 1 template before the run: pins 0, brand file 1,
  template 1 after it.
- Notes for the user: legacy tasks have no complexity (2812 tasks: cost / complexity reports show them without one);
  1616 legacy projects are already ended, so **file expiry must stay in dry run** after the migration (else their copied
  files expire at once); the Brand library will list ~617 brands from the old projects.

## Decision 2026-12-15: no file copy
User: "chodo migration nai karte (files) ... file nai mila to reupload de denge". The run goes WITHOUT `--files` /
`LEGACY_UPLOAD_DIR`: records only. v0.74.1 shows such files as "File not available" with "Upload again" (PMT + manager).

## Live dry run 2026-12-15 (user)
NOT READY: "the new DB misses 5 migration(s): 013_user_pins ... 017_comment_reads". The 2026-12-07..10 patches created those
tables but did not write their schema_migrations line. Fix: `database/patches/2026-12-15_migration_list_013_017.sql`
(CREATE TABLE IF NOT EXISTS for the 5 + INSERT IGNORE of the 5 lines; check tables_there 5, migrations 5). Tested twice on
MySQL 8.4 with the tables there and with one table missing. Legacy rows seen live: users 225, work_requests 2277, tasks 2930,
changes 1922, history 23824, feedback 595, leaves 764, work_reports 365 (legacy DB name set in .env: ..._v2).

## Live trial apply 2026-12-15 (user, from the laptop against the live DBs)
- Patch 013-017 RUN (tables_there 5, migrations 5); dry run OK on `alembicdigilabs_Digi_dmap` (users 225, projects 2321, tasks 2978,
  changes 1940, feedback 637, leaves 898, work reports 477).
- Apply: parts 01-07 OK, 08 FAILED `Data truncated for column 'leave_type'`. Read-only query by the user on the old DB: leave_type
  Unplanned 422 / Planned 386 / **Policy 90**; day type Full 359 / Half 88 / Short Hours 302 / WFH 95 / Optional 54;
  status Inform 387 / **Same-day Info 494** / Not Inform 17. (The local Dmap_Backend copy and the 2 Dec dump do not have these values.)
- Fix v0.74.2: migration 024 + patch adds both values; 08 keeps them; unknown / empty leave values are defaulted + listed in
  migration_issues instead of stopping the run. Tested on the 2 Dec dump with Policy / Same-day / empty / unknown values injected.
- The user tests the trial data now; the final run happens later on production (mail allow-list during the trial).
- Next apply said "another migration part is RUNNING" (row left RUNNING by the failed part). Fixed in the script: only the DB lock blocks; --apply marks left-over RUNNING rows ABORTED (tested: SUCCEEDED, all checks OK).
- Apply 3 died at the files step on `read EHOSTUNREACH` (laptop -> live DB network drop). Fix: missing-file issues inserted 500 per INSERT (8124 issues in 0.2 s locally). Advice: run on the server terminal.
- Apply 4: "another migrate:legacy is running right now (it holds the DB lock)": the dead run's connection still holds GET_LOCK on the server; phpMyAdmin KILL gave #1095 (other DB user). Fix: `npm run migrate:legacy -- --free-lock` closes only a connection of the same DB user that is idle (Sleep) for > 60 s, then checks the lock. Tested locally: lock free / other user (refused) / busy (refused, --apply still blocked) / idle stale (closed, lock free).
