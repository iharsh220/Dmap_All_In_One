# PLAN-196: Help tips open only once per page

Written for: the D-Map team.

## Problem
The user (2026-12-28): "jo tool tip hai ek hi baar karao server restart par bar bar aata hai ... ek baar if kar liya khatam".
The help tips of a page (item 162) were saved as seen only when the person pressed Skip tips, Got it or Esc.
If the page reloaded (server restart, new version), the person pressed browser Back or closed the tab in the middle, nothing was saved and the tips came back.

## Change
- `frontend/components/helpTips.js`:
  - The page is saved as seen the moment its tips open (`how: 'shown'`).
  - A copy is kept in the browser (`localStorage`, per user), so a failed save does not repeat the tips there.
  - "Show the tips again" in Profile clears both copies. The ? button still shows the tips any time.
- `backend/src/services/help.service.js`: `how` may be `shown`, `finished` or `skipped`. The first call saves the page on the user (logged). Finished / skipped later is logged again without changing the user; a second `shown` is not logged.
- PMT project tip now points at the output cards (item 195).

## Not changed
- The database (same `users.help_seen` column). No patch.
- The "What's new" window: still once per release (a new version brings its own new features once).

## Tests
- API test "196": shown saves once; a second shown changes nothing; skipped is logged; log order shown, skipped.
- Test 162 adjusted (the second call is now `shown`).
