# PLAN-195: Simple screens for the requester (PMT)

Written for: the D-Map team and the manager who decides whether this goes to production.

## Why
The user (2026-12-28): "pmt ke liye mainly project and output hota hai bass ... directly page par aao output dekho aprove karo ya change request karo but projects bhi dekhne hote".
A requester only needs their projects and the output. Tasks and change rounds are the creative team's words.

## What changed (PMT only, behind a switch)
- Switch: `PMT_SIMPLE` in `frontend/assets/js/core/features.js`. `true` = the new screens. `false` = everything as before.
- **Projects page**: only the Projects and Pinned tabs. The Tasks and Changes tabs are hidden.
- **Project page**:
  - Only two tabs: **Output** and **Updates**.
  - Output shows one card per piece of work, sorted: ready for your check first, then being made, on hold, approved, cancelled.
  - Each card shows the title, the version number, the expected date, a simple status, "You asked: ..." for a change round, and the latest version's files.
  - Buttons on the card: **Approve** (when it waits for the requester) and **Ask for changes** (when it waits, or when it was approved).
  - Earlier versions are folded under "Earlier versions (N)".
  - A "Full history" link opens the task page.
  - The project-level "Ask for changes" bar and the Timeline card are hidden. The Updates tab shows every step.
- **Home**: "Waiting for your check" lists projects with work ready for the requester, with a "See output" button. The Tasks / Changes tabs are hidden.

## Phone view
- The cards stay inside the screen width; long file names are cut with "…" instead of pushing the card wider.
- On a phone the file Preview / Download buttons, Approve and Ask for changes are big (44 px) and share the full width; on very small phones the two action buttons stack.

## What did not change
- The process: the same transitions (`pmt_approve`, `pmt_request_changes`, `post_completion_change`), the same checks on the server, the same logs and mails.
- Managers, artists and admin: no change.
- Database: no change, no patch.

## Files
- `frontend/assets/js/core/features.js` (switch)
- `frontend/pages/projects.js`, `frontend/pages/requestDetail.js` (`pmtWorkArea`, `pmtOutput`, `pmtCard`), `frontend/pages/home.js` (`pmtWaitingBox`)
- `frontend/assets/css/app.css` (`.pmt-*`)

## Checks
- Lint: no errors in the changed files.
- API tests not changed (frontend only); last run 1752 passed.
- The user tests the screens on the local server.

## To turn it off
Set `PMT_SIMPLE = false` and reload the page.
