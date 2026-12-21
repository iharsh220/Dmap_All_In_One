# Item 134: Counts on the tabs of My work and Projects

Date: 2026-12-21. Version 0.97.0. No database change, no patch.

## Asked by the user
1. My work showed "18 tasks, 1 change" as separate text. It must look like the Projects page, with the count on each tab.
2. On Projects, the Tasks and Changes counts were empty until the Tasks tab was clicked.

## Cause of the empty counts
Each list returns only its own count. The Projects tab loads projects, so nothing had asked for the task and change counts.

## Change
- `frontend/pages/tasks.js` `typedTabs`: one tab bar (icon, name, count) used by both pages. It shows "..." while a count loads and a dash if it cannot be loaded.
- `frontend/pages/projects.js`: when the page opens, on a tab change, and on every search or filter, the counts of the other tabs are asked too (a 1-row call with the same search and filters).
- `frontend/pages/myWork.js`: tabs All / Tasks / Changes with counts. Open / Done is a switch next to the search, and the counts follow it. Old links (`tab`, `kind`, `q`) still work.

## Migration
Nothing is stored. The counts come from the normal lists, so migrated work is counted in the same way.

## Tests
API: a 1-row call returns the full counts. The screens were not opened in a browser; the user checks them.
