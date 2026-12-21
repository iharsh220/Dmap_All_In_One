# Item 138: Pending users are not migrated

Date: 2026-12-21. Version 0.98.0. No database schema change, no patch. Takes effect with the next `npm run migrate:legacy -- --apply`.

## Rule (user)
A user with `account_status = 'pending'` in the old D-Map is not migrated.

## Checked on the 2 Dec dump
- 222 users: 204 active, 3 inactive, 15 pending.
- The 15 pending users have no password, never signed in, are in no vertical, and have no project, task, change, review, leave or feedback.

## What part 01 does now (`01_setup_and_users.sql`)
1. Pending users are left out. Each gets a `migration_issues` row (`account_status`, resolution `skipped`), so the count check in part 99 still explains the difference.
2. Earlier trial runs already brought them into the new database, and the reset keeps users. Those copies are soft-deleted (the database never hard-deletes a user) and their email is freed, so the person can sign up in the new app.
3. A person who was pending in an earlier run and is active in the old D-Map now is added again with the current data. Before, they stayed pending without a password.
4. Not touched: a copy that was already set up in the new app (password, sign-in, role or vertical given by an admin, open link).
5. Safety: a pending user who has work in the old D-Map still comes over as pending, with a warning in the report. Without the user, their projects could not be migrated.

Field users (old table `sales`) are not part of this rule. The dump has one, a pending test row.
