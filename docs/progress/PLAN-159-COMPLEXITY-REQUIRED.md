# Item 159: difficulty (complexity) required for tasks and for every change

Built in 0.110.0 (2026-12-23). **Patch needed:** `database/patches/2026-12-23_change_complexity.sql` (migration `031_change_complexity.sql`).

User request (2026-12-23, point 2 of the suggestion list): "Complexity of task/changes should be mandatory to be added by CM for new projects."
Answers: every change has its own difficulty ("Har change ki apni"); it is required when the manager assigns ("Assign par zaroori"); on all work, old (migrated) and new ("Sab par").

## Rules
- **Task (V1):** a task without a difficulty cannot be given to anyone (assign / reassign in round 1) until the manager picks one. Tasks that already have one keep it.
- **Change (V2, V3 ...):** each change round has its own difficulty, stored on the change (`change_requests.complexity`), separate from the task's.
  - Accept change / Assign change: difficulty always required (the picker comes filled with the change's own value, else the task's).
  - Reassign during a change round: required only when that change has none yet (old migrated changes).
- No difficulty → 400 "Choose how difficult it is"; nothing is saved.
- Allowed values: low, medium, high, ultra (same as tasks).
- Migrated changes start without a difficulty; the manager adds it at the next assign / reassign, or with "Edit change".

## Screens
- Assign / Reassign / Assign change / Accept change dialog: difficulty picker, required when the rule above needs it.
- "Edit change": difficulty can be changed (reason required, like the rest of the dialog).
- Change page: difficulty badge + a "Difficulty" line (the change's own; if empty, the task's is shown as "(of the task)" for the creative side).
- Project page: change rows show the change's difficulty badge.

## Logs
- Assign / reassign / assign_change / accept_change: the change's difficulty goes in the audit `after.change_complexity` and in the step metadata `change_complexity { from, to }`.
- Edit change: audit `TASK.UPDATED` (action `update_change`, before / after) + timeline line "Difficulty: x → y".

## Database
- `ALTER TABLE change_requests ADD COLUMN complexity ENUM('low','medium','high','ultra') NULL AFTER quantity`.
- Patch: adds the column only if missing (safe to run twice), adds the `schema_migrations` row, ends with a CHECK. Expected: `column_added = 1`, `changes_with_complexity = 0` (right after the patch), `migration = 1`.
- Tested: old build + patch (twice) = new build (table, migrations list).

## Tests
- API: 1533 passed, 0 failed (new "item 159" block: reassign without difficulty 400 / with it saved; accept change without 400 and nothing saved / with it saved on the change, the task keeps its own; Edit change difficulty with timeline line; wrong value 400). Database tests: 52 passed.
