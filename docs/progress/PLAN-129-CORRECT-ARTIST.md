# Item 129: "Correct data" artist shows on the page (version 0.92.0)

**Asked (2026-12-18):** "admin ne Correct data par click kiya, usme artist change kiya, but task page par Artist: Nobody yet dikha raha hai. Dikhna chahiye."

## Why
The task and change pages show the artist who has the round now (Given / Accepted), else the one who **completed** it. "Correct data" only changed the person on the newest artist row. When that row was **released** (cancelled work, old D-Map data) or **declined** (the artist said no), the page found nobody and showed "Nobody yet".

## What changed
- `backend/src/services/admin/correct.service.js`, `setArtist`: the artist row now matches the round (after the save, so a status corrected in the same save counts):

  | Round | What "Correct data" does with the artist row |
  |---|---|
  | Done (task completed, change resolved, or a later round exists) | The row is **Completed**. A declined / released row is used and fixed, or a new row is added. |
  | Cancelled | The row is **Released**. The page shows "Name (stopped)". |
  | Open | The person who has it now is replaced. If nobody has it: "use Give to someone" (as before). |

- The form shows the same artist as the page (who has it now, else the newest row that is not a "said no").
- Task page and change page: a cancelled task or change shows "Name (stopped)" instead of "Nobody yet". `task.service` now sends `assignment_role` with the assignments, so a manager from a sister vertical is not shown as the artist.
- Still tracked: the timeline row "Corrected by the admin" and the audit log, with old and new names.

No database change, no patch. Old (migrated) data works the same: migrated cancelled tasks have Released rows, and those now show.

## Tests
2 new API tests:
- a cancelled task: the artist is kept as stopped and shown on the task page;
- a completed task whose artist row was "said no": after the correction the row is Completed.
