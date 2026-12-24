# Item 184: Legacy migration also updates users that are already in the new D-Map

Written for: the D-Map team (developer). Status: BUILT 2026-12-24 (0.131.0), legacy migration part 01 only, no table change, no patch.

## Request (user, 2026-12-24)
"Jo migration kar rahe usme users bhi migrate karne hai, users ki sari details nai aayi jaise ki department, job role."

## Cause
Part 01 (`database/legacy-migration/sql/01_setup_and_users.sql`) adds a legacy user only when the email is not in the new DB yet.
A user that was already there (an earlier run, the bootstrap admin, or made in the new app) was skipped: no department, job role,
designation, location, name, phone or status from the old D-Map. `--apply` keeps users, so this stayed on every run.
(The master data ids are the legacy ids, so a NEW user always got these details.)

## Decisions (user, 2026-12-24)
- The old D-Map value OVERWRITES, on every run: name, phone, department, job role, designation, location, account status (active / inactive ...).
- Division + role: the missing ones are added (as before); nothing is taken away.

## What changed
Part 01, right after the users are matched (legacy_id_mappings):
- a temporary list of every migrated staff user whose details differ from the old D-Map, with the changed fields;
- one `migration_issues` row per changed user and run: `field_name = profile_updated`, `legacy_value` = changed fields
  (e.g. `department, job role, status active -> inactive`), so the run report shows who was changed;
- `UPDATE users` with the old D-Map values;
- kept as it is: an empty legacy name; a legacy department / job role / designation / location id that the new master data does not
  have (one `unmappable` warning row per user + field);
- left out: field users (sales), deleted users, pending users that are not migrated (item 138).
- Not touched: password, email, sign-in data.

Note: a change an admin makes to these fields in the new D-Map is overwritten by the next migration run (user decision).

## Patch
None: no table change. The new rule works the next time the migration runs (`npm run migrate:legacy -- --apply`).

## Tests (local, throwaway MySQL 8.4 + 2 Dec dump)
Script `mig184.js` (scratchpad): new build + legacy dump, 2 users put in the new DB first (one empty, one with wrong details),
then parts 01-09, then part 01 twice more. All PASS:
- every migrated staff user (200+) = old D-Map name, phone, department, job role, designation, location, status;
- the 2 users that were already there are overwritten, each logged once (`profile_updated`, e.g. `status active -> inactive`);
- they got their divisions + roles;
- part 01 again: nothing changes, no new log row;
- a department / job role emptied in the new DB comes back on the next run, logged;
- every part SUCCEEDED, 99_validate OK.
