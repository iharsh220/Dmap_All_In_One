# Item 137: Phone and tablet layout

Date: 2026-12-21. Part of version 0.97.1. Screen only: no database or API change, nothing for the migration.

## My Team (Members and Team projects), up to 1024 px
- Each row is a card: name, then status, then Requester / With / Due as "label: value", then the numbers as three small boxes per line.
- Tablets show two or more cards side by side, so there is no sideways scrolling.
- The headings are hidden there, so a "Sort by" list replaces them.
- A locked project shows "No task of yours" at the bottom of its card. The other cards open with a tap, so the "Open" link is hidden.

## Up to 768 px
- Projects and My work: the three tabs share the width and keep their counts (the icons are hidden).
- Filters: two per row. My work: Open / Done is one wide switch above the search.
- My Team: number boxes three per row. "+N" is larger for a finger.
- Member page: the lock text sits below the title instead of squeezing it.

## Also fixed
"Show finished too" had no visible tick box and also showed on the Members tab, where it does nothing.

## Tests
Syntax checks only. Not opened in a browser or on a phone; the user checks it.
