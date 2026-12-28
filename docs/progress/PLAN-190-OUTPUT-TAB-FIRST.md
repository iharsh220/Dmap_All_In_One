# Item 190: Output is the first tab of a project (PMT + manager)

Written for: the D-Map team (developer). Status: BUILT 2026-12-28 (0.135.0). No patch (frontend only).

## Request (user, 2026-12-28)
"jab pmt project open kare usko sidha output tab pehle dikhega, unko output se matlab hai; aise hi managers ko bhi same karo."
"first tab output fir task fir changes aisa kardo."

## Decisions (user, 2026-12-28)
- Tab order for PMT + manager: Output, Tasks, Changes, Updates.
- The project opens on Output only when there is output. No output yet -> the old choice (Tasks, or Changes when a change waits).
- Artists: unchanged (Tasks, Changes, Output, Updates; opens on Tasks / Changes).

## How (`frontend/pages/requestDetail.js` `workArea`)
- `outFirst` = PMT or manager (`kind()` 'manager' also covers the Creative Lead); admin unchanged.
- Output tab moved to the front for them; the project opens on Output (spinner while the files load).
- When the output list comes back empty and the person has not clicked a tab, it switches to the old tab.
- Work waiting for the person's check (item 139) still opens on Output, for every role as before.
- Tab counters are found by tab id (not by position) since the order now differs per role.

## Logs
No new events (view only).

## Tests
Lint OK. Frontend only; the user tests in the browser.
