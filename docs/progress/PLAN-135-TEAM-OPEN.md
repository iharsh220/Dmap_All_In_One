# Item 135: Team projects gave an error on click

Date: 2026-12-21. Version 0.97.1. No database change, no patch.

## Problem
My Team > Team projects shows every project of the division. An artist may open only a project that has a task they are or were assigned to (user rule, 2026-12-15). So the list showed projects that answered 403 "This project has no task of yours" when clicked. The task list on a colleague's page had the same problem.

## Change
- `team.service.js`: every row carries `can_open`, worked out with the same access rule as the Projects page.
- My Team and the member page: a row with `can_open = false` shows a lock ("No task of yours" / "Not your task") and is not clickable. Other rows open as before.
- The access rule is not changed. Managers, leads, requesters and admins open the same projects as before.

## Look (user, 2026-12-21)
The lock text sat right after the title, so it was in a different place on every row. Now Team projects has an "Access" column (Open / No task of yours), shown only when some rows are locked. On the member page the tag is always at the right end of the card.

## Migration
Nothing is stored. Works from the assignments, migrated ones included.

## Tests
API: for an artist, a manager, a requester and an admin, `can_open` matches what the project page answers; for an artist also on the member page. The screens were not opened in a browser.
