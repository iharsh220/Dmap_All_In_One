# PLAN-93: Updates list scrolls after a limit

Status: ✅ DONE v0.60.0 (2026-12-14). 10 rows, then the box scrolls (480px desktop, 60vh phone); also the task / project Timelines.

## What the user asked
On the project page, tab "Updates" (every step, newest first) shows every row, e.g.:
"TK-2026-000005 · Landing Page PMT review, Approved by Prathamesh Shengale · 11 Dec, 11:17 am", then Manager review, In progress, Accepted ...
A project with many tasks/changes makes the page very long.
Wanted: after a limit, the list stays in a fixed-height box and **scrolls inside** it.

## Today (v0.57.0)
- `frontend/pages/requestDetail.js` line ~184: `div.pj-upd` filled by `activityFeed(r.items)` from `components/timeline.js`.
- CSS `assets/css/app.css` `.pj-upd { padding: 6px 2px; }`, no height limit.

## How (draft)
- `.pj-upd` gets `max-height` (about 10 rows, ~480px on desktop, ~60vh on mobile) + `overflow-y: auto`, with a thin border/shade at the bottom so it is clear more rows are below.
- The newest rows stay at the top (no jump when it opens).
- Same rule for the other long step lists if they grow the same way: the task page timeline (`timeline()`), the Dashboard activity list. Check each on Monday.
- Optional: a small "Showing 10 of 48, scroll for more" line on top.
- Chrome check at 1366 + 390: the box scrolls, the page itself stays short, no double scroll bar trap on mobile.

## Open question (ask Monday)
1. How many rows before it scrolls: 10 (default) or another number?

## Log
- 2026-12-11: listed from the user's request (screenshot text of the Updates tab).
