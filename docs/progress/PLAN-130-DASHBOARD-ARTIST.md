# Item 130: Dashboard "Assigned creative user" on cancelled work (version 0.93.0)

**Asked (2026-12-18):** "admin panel ke task par Assigned Creative User aur CU Vertical blank kyon dikha raha hai? Maine update kiya, vo dikhna chahiye."

## Why
The Dashboard (Tasks and Changes pages) read only the artist rows that are Given, Accepted or Completed. Cancelled work keeps its artist as a **Released** row, so "Assigned creative user" and "CU vertical" were blank. That covered old D-Map cancelled tasks and tasks corrected with "Correct data" (item 129).

## What changed
- `backend/src/services/legacyAdmin/model.js`:
  - The artist rows are loaded without the "said no" (Declined) ones.
  - "Assigned creative user": the last person who has or did the round. A cancelled round with only Released rows shows the last person who had it. "CU vertical" follows.
  - Counts and pages per person (Overview, Main report, Raw data, cost rate) still use only Given, Accepted and Completed rows, so nothing is counted twice.

No database change, no patch. Old data works the same way.

## Note
A task corrected **before** version 0.92.0 may still have a "said no" row as its artist. Open **Correct data** on it and save the artist once more.

## Test
New API test: a cancelled task whose artist was corrected shows that person as "Assigned creative user" on the Dashboard Tasks page.
