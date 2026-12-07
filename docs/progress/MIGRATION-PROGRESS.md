# Legacy data migration: progress (started 2026-12-07)

The user asked for this: "purana data aap hi dalo db me khud se samjke". The user must **not** edit the live DB by hand; a backup of live was taken on 2026-12-07.

The legacy DB `alembicdigilabs_Digi_dmap` is on the same server as the new DB, with the same DB user, so the migration is **plain SQL files** (INSERT … SELECT across the two databases) that the user imports in phpMyAdmin, in order. Claude never connects to live.

## How it is tested locally
Local throwaway MySQL 8.4 with:
- the legacy dump `Dmap_Database/alembicdigilabs_Digi_dmap_2nd_dec_2026.sql`, loaded as `alembicdigilabs_Digi_dmap` (collation uca1400 → unicode_ci via sed, 0 errors);
- the build file, as `alembicdigilabs_Digi_dmap_revamp`.

Helper scripts are in the session scratchpad (`mig/server.js`). Re-create them if lost: start mysql-memory-server, import both, run the parts.

## Findings
- **Time zones (corrected 2026-12-07, the first note was wrong):** legacy `TIMESTAMP` columns are real instants (UTC when read with `time_zone +00:00`) and are copied as they are. App-written `DATETIME` columns were UTC until the legacy app set Sequelize `timezone: '+05:30'` (commit 2028ee6, 2026-04-29 10:12 IST) and IST after that. Proof: `work_requests.requested_at` is exactly `created_at - 5:30` for ids 183–1219 (up to 2026-04-28) and equal from id 1221 on. Rule in every part: `IF(v < @ist_cut, v, v - INTERVAL 330 MINUTE)` with `@ist_cut = '2026-04-29 08:00:00'`. Any cut between the last UTC value and the first IST value would work; this one is safely in between. Part 01 was fixed for the users' last_login, lock_until, password_changed_at and password_expires_at.
- The legacy work-request history starts on 2026-07-01, so `accepted_at` is empty for older requests. `completed_at` / `cancelled_at` fall back to `updated_at`.
- `requested_at` is reset on resubmission, so a deferral can be older than `requested_at`. That is correct.
- The new IDs come from the new DB. The legacy ID → new ID link is in `legacy_id_mappings`, and the request number shows the legacy ID (`WR-LEG-1234`).
- Legacy tasks: `status = completed` + `review_stage = pm_review` (600) means the PMT still has to approve. That becomes PMT_REVIEW (open work), not COMPLETED. In legacy, the PM approval keeps `completed` and sets `final_approved`.
- `task_review_history` holds the reviews of tasks **and** of changes (issues). There is no issue id: the rows are told apart only by time, so the reviews are migrated in part 05, after all revisions exist.
- Legacy `issue_user_assignments` also has a row for the PMT who attached files (36 rows, user = requester). These are not artist assignments and are skipped.
- Revision numbers come from time order, not from the legacy `V` label: 5 tasks have two changes with the same label.
- Change origin: a legacy PMT change request from stage `pm_review` is a review decision (`pmt_review`, 26). One from `final_approved` is a change on finished work (`post_completion`, 1810). Legacy mostly used the second.
- The submissions table cannot be changed after insert (DB trigger). Part 05 therefore works out comments and the open deliveries **before** inserting.
- File names may contain ".." (`Leaflet..pptx`). Only a whole `..` folder is rejected (path traversal).
- The user's run guide (Hinglish): `docs/MIGRATION-RUN.md` (draft, complete it after parts 07/08/99).
- Users typed passwords into task / change text in legacy (e.g. test logins). The logs get `[redacted]`: everything for 40 characters after "password", and otp/token/secret only as a whole word followed by `:` or `=`. The task / change text itself is kept, and each such row is listed as a `secret_in_text` issue for the admin. Recommendation to the user: change those passwords.
- Every part writes its own `migration_runs` row and closes it as SUCCEEDED, with a summary.
- Legacy `sales` has 2 test rows with the same email (`testuser@…`, SAP 123456). Only the first is migrated; the second is reported.
- Field-user passwords were plain text in legacy and are not copied.

## Parts (`database/legacy-migration/sql/`)
| Part | Content | Status |
|---|---|---|
| 01_setup_and_users.sql | run row, users (match by email), field users + profiles, division_members, role grants, issues | ✅ tested twice (idempotent): 222 users + 1 field user, 207 memberships, 209 grants |
| 02_work_requests.sql | work_requests (status per WORKFLOW §7, divisions, dates from history, deletes), managers (all active), deferrals | ✅ tested twice (idempotent): 2194 requests, 2308 managers, 61 deferrals; 2 info issues (requester in 2 divisions) |
| 03_tasks.sql | tasks (status per WORKFLOW §7), R1 revision, artist assignment on R1, dependencies (0 in legacy) | ✅ tested twice (idempotent): 2812 tasks, 2812 assignments; status PMT_REVIEW 601, COMPLETED 2066, IN_PROGRESS 52, ASSIGNED 44, MANAGER_REVIEW 9, CANCELLED 38, ARTIST_ACCEPTED 2; 1 info issue |
| 04_changes.sql | issue_assignments → revisions R2… + change_requests (+ parent, types), artist assignments, task current state from the newest live change | ✅ tested from an empty DB + run twice: 1836 changes, 1889 artist rows, 2360 type links; tasks COMPLETED 2063, PMT_REVIEW 561, ASSIGNED 66, IN_PROGRESS 64, CHANGES_REQUESTED 7, MANAGER_REVIEW 9, CANCELLED 38, CHANGE_ACCEPTED 2, ARTIST_ACCEPTED 2; checks: 1 open revision per open task, no active artist on an old revision; 10 info issues (duplicate V labels) |
| 05_reviews.sql | submissions rebuilt from the review trail, review_decisions, delivery metrics, artist comments, tasks' current_submission_id | ✅ tested from an empty DB + run twice: 4562 submissions, 5206 decisions (manager 4395 approved / 106 rejected, PMT 679 approved / 26 changes requested, each linked to its change), 3879 metric values; every PMT_REVIEW task has a manager-approved current delivery (1 approval added and marked MIGRATION); 9 MANAGER_REVIEW tasks have an open delivery; 18 info issues (extra PMT rows) |
| 06_files.sql | work_request/task/issue documents → attachments (request_brief / submission / change_reference), `storage_key = legacy/<path after /uploads/>`, stable secret public_id | ✅ tested from an empty DB + run twice: 8053 of 8053 (1712 brief, 6297 delivery, 44 PMT reference). Files: the user copies the legacy `uploads` folder to `storage/uploads/legacy/` and runs `npm run migrate:check-files` (tested: counts found/missing, `--record` writes missing_file issues once) |
| 07_history.sql | work_request/task/issue history → audit_logs MIGRATION.LEGACY_EVENT (every row, before/after JSON, actor name) + status_history (mapped status changes, `legacy_<action>`); fixed correlation_id makes it safe to run again | ✅ tested from an empty DB + run twice: 33423 events, 13708 status changes, JSON intact (23229/23229 before, 26002/26002 after); 49 rows had a typed password, now `[redacted]`; 20 `secret_in_text` warnings for the admin |
| 08_others.sql | feedbacks → task_feedback, leaves (+ leave_history → data_imports), work_reports, weekly_report_states → weekly_reports, activity → field_activities, master_data_requests, pm_review_reminder_history → notifications (email, SENT / SKIPPED, never sent again) | ✅ run twice: 410 / 697 (+3) / 4 / 4 / 1 / 1 / 17114 |
| 99_validate.sql | read only: legacy vs migrated counts, issue summary, 7 sanity checks | ✅ every table matches (only `sales` differs by 1 = the reported duplicate test row); all 7 checks OK |

## Full local test (2026-12-07)
An empty DB was built from the build file, parts 01→08 were run, every part a second time with no new rows, then 99 was run (all OK).
A smoke test ran the backend services on the migrated data: dashboard, work request list, task list + detail and leaves, for TENANT_ADMIN, MANAGER, PMT and ARTIST. All of them worked and each role saw its own scope. PMT has no leave permission (by design).

## Still open for the go-live
- The user runs the files on live in order (guide: `docs/MIGRATION-RUN.md`) after a backup. Claude never touches live.
- Old files: not copied for now (user decision, `progress/LATER.md` L4).
- Admin follow-up from the issue list: 15 users without a password (send invite links), 1 user without a role, 20 texts that contain a typed password (change those passwords).

## Live run log
- 2026-12-07: 01 ran OK on live. 02 failed with #1064 at `CAST(... AS JSON)`: **live is MariaDB 11.4, which has no CAST AS JSON** (the local tests used MySQL 8.4). Fixes:
  - all parts use `JSON_EXTRACT(x, '$')` instead, which works on both;
  - every part first marks a half-finished earlier run of itself as FAILED;
  - 99 checks only the last run of each part.
  - 07 keeps `metadata.changes` as a JSON object (an IF() around a JSON value turns it into text).
  Retested on MySQL from an empty DB: all counts are the same and all checks are OK. Not yet tested on a real MariaDB: asked the user whether to install MariaDB locally (brew) for that.
- 2026-12-07 (later): the user ran 01-08 + 99 on live. Every table matches except work_requests -1, work_request_managers -2, files -1 and history -2, with no skipped issues. Most likely new legacy rows were created during the import (the legacy app is still live); the user was given a query to confirm. Decision: the live import is a trial. At go-live the user stops the legacy app, restores the pre-import backup and runs everything again (LATER.md L8). Waiting for the user to send 99's sanity-check table.
