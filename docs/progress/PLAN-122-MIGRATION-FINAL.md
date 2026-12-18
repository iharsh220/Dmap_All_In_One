# Item 122: final legacy migration rules, gaps Excel, Old / New marker (v0.85.0)

Asked by the user on 2026-12-18, for the final migration run that evening. No database schema change, no patch.

## 1. What the migration now does (part 09, `database/legacy-migration/sql/09_data_fixes.sql`)

| Fix | Rule | Already there? |
|---|---|---|
| P03 | Project Completed → every task that is not Completed / Cancelled becomes Completed | yes (earlier) |
| P02 | Project not closed, but all its live tasks are Completed → project Completed | yes (earlier) |
| **P06** (new) | Project Completed → every open round becomes `completed`, every open change becomes Resolved, every active assignment Completed. Empty start / end / deadline of those rounds are filled with the nearest known dates (see below). The task row gets its V1 dates; a change gets its round deadline. | new |
| **T07** (new) | Start date after end date → start date = end date. For every old round (V1, V2 …) and every old task row, deleted tasks included. | new |
| P05, T04, T06, R02 | unchanged | yes |

"Nearest known dates" for P06:
- Start = the round's own start, else the first day the artist accepted / was assigned in that round, else the day the round opened.
- End = the round's own end, else the last submit day, else the day the round closed, else the day the project was completed.
- An end is never before its start; a filled start is never after the end.
- Deadline = its own deadline, else the end.
- Dates are IST days (UTC + 5:30).

Every fix writes one `migration_issues` row (type `invalid_value`, severity `info`, resolution `defaulted`, message `Data fix Pxx …`) with the old value, so the change can be traced later. A status change also writes `status_history` (transition `legacy_data_fix`, source `migration`).

Left as they are, on purpose: **cancelled** tasks and **cancelled** rounds of a completed project. Nothing is expected from them. This can be changed if the user wants.

## 2. Gaps Excel (point 4)

`scripts/lib/migration-gaps.js`, written after every `--apply` run, and on its own with `npm run migrate:legacy -- --gaps` (read-only).

File: `storage/migration-reports/missing-dates-count-<date>.xlsx` (not in git; it holds real data).

| Sheet | Rows |
|---|---|
| Tasks | V1 of every task with no start date, no end date or 0 work pages |
| Changes | every V2, V3 … with the same gaps |
| Fixes done | every part 09 fix: code, old D-Map table / id, field, old value, what was done |

Cancelled or deleted tasks, cancelled rounds and changes, and cancelled / rejected / draft projects are left out.

Columns: Data source, Project no, Project, Project status, Vertical, Manager, Task no, Task, Task status, Version, Change no, Round status, Start date, End date, Deadline, Work pages, Missing, Gap now?, Old D-Map id.

"Gap now?":
- **Yes** = the work is already at the step where it should have the value. A start date is due once the work has started, an end date and the work pages once it has been submitted (the count is typed on submit). Changed after the 2026-12-18 test run, which first counted work pages as always due.
- **Not yet** = the work has not reached that step.

## 3. Old / New marker (point 5)

Migrated rows already carry `LEG` in their number: `WR-LEG-<id>`, `TSK-LEG-<id>`, `CR-LEG-<id>`. A change made in the new app on an old task gets a normal number, so it counts as **New**. No new column is needed in the database.
- Dashboard: new column **Data source** (Old D-Map / New D-Map, with a filter) in Projects, Client requests, Tasks, Changes, Main report and Raw data. It is also in their Excel exports. Grid versions were bumped so the column shows up.
- App: a grey **Old D-Map** tag on the project, task and change pages.
- Admin Data check: each row shows Old D-Map / New D-Map under its number.
- `legacy_id_mappings` still links every migrated row to its old id, and `migration_issues` keeps the old values of everything part 09 changed.

## 4. Tested

Tested on a throwaway MySQL 8.4 loaded with the 2 Dec legacy dump. The migration was run twice, and both runs gave the same result:
- 09 summary: P03 20, P02 1, P05 26, T04 2, T06 1, R02 4, **P06 dates filled 4 (4 tasks)**, **T07 1**, open rounds closed 0.
- Checks after the run, all 0:
  - completed project with an open task, open round or open change;
  - completed project with a completed round or task missing a date;
  - open project whose tasks are all done;
  - any round or task with start > end.
- Gaps Excel: Tasks 57 rows, Changes 44 rows, Fixes done 59 rows. All gap rows come from in-progress or accepted projects.
- 99 validate: SUCCEEDED.
- API tests: see CHANGELOG.

## 5. Tonight's run

See `docs/MIGRATION-RUN.md`, section "Final run 2026-12-18".
