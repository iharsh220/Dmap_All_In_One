# Reset the DB for testing (2026-12-10)

**Ask:** "jo kaam ka hai vo hi data rakho baki sab clear kar do ... pura khali me testing karunga".

**User answers:** keep all users (roles, divisions, passwords; only sessions go) / clear all logs (the reset writes one log) / clear leaves, work reports, field force.

**File:** `database/patches/2026-12-10_reset_test_data.sql` (phpMyAdmin, SQL tab). Take an Export backup first.

## Kept
users, user_role_scopes, division_members, field_profiles, password_history, all master data, roles, permissions,
workflow, notification templates + preferences, audit event catalog, scheduled jobs, retention policies,
tenant settings/features, schema_migrations, migration run history, legacy id mappings of users + master data.

## Cleared (TRUNCATE, FK checks off only while it runs)
work (projects, requests, managers, deferrals, tasks, dependencies, revisions, assignments, changes, submissions,
metrics, reviews, status history, comments + versions + reads, attachments, raw file requests, task/QC feedback,
pins, covers, handovers, master data requests), leaves, work + weekly reports, field activities, doctors, data imports,
notifications + deliveries, outbox, job runs, scheduled job runs, idempotency keys, sessions, tokens, all 8 log tables,
id_sequences (numbers start again at 000001), legacy id mappings of the cleared rows.

## Notes
- TRUNCATE is used because the safety triggers refuse DELETE on work tables.
- Field users stay as users (answer "keep all users").
- Files under storage/uploads stay on disk.
- New event code `SYSTEM.DATA_RESET` (also added to seeder 003).

## Check (last SELECT)
kept_users / kept_grants / kept_divisions > 0, every *_0 column = 0, reset_log = 1.

## Log
- 2026-12-10: patch written; tried twice on an in-memory MySQL 8.4 build: run 1 and run 2 gave the same check row, FK checks = 1 after. ✅
- Waiting: the user runs it on the live DB.
