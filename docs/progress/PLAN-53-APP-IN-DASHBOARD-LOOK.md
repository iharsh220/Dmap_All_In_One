# Item 53: whole D-Map app in the Dashboard look

Asked by the user 2026-12-09: "jo ui admin pannel ka hai same ui mujhe dmap ka karna hai and pura ui uske hisab se karna hai".
Goal: the app (`frontend/pages`, `frontend/components`) and the Dashboard (`frontend/admin`, legacy look) feel like one product.
Only the look changes: same pages, same buttons, same API, same rules, same logs. No DB change.

## Design source
- `frontend/admin/dmap-theme.css` (colours, fonts, spacing, cards, buttons, badges, tables, drawers, dialogs, toasts).
- Dashboard shell in `frontend/admin/admin-app.js`: left side nav with icons, top bar with crumbs + user menu, KPI cards, filter bar, grid, side drawer.
- Bootstrap Icons as in the Dashboard.

## Phases
| # | Phase | State |
|---|---|---|
| A | Shared theme: one CSS (tokens + components from `dmap-theme.css`) loaded by the app; remove the old glass look | ✅ 2026-12-10 (`assets/css/theme.css`, glass.css removed, Inter font) |
| B | Shell: side nav + top bar + user menu like the Dashboard; mobile (390) menu like the Dashboard | ✅ 2026-12-10 (sections, crumbs, user chip, live footer) |
| C | Sign-in pages: login, sign up, forgot / set / change password | ✅ 2026-12-10 (card form) |
| D | Home / My work (KPI cards + "waiting for me" + QC questions) | ⏳ |
| E | Lists: requests (projects) + tasks (grid with filter bar, pins, table / cards) | ⏳ |
| F | Detail pages: request + task (cards, timeline, files, comments, actions, dialogs as Dashboard drawers / modals) | ⏳ |
| G | New request form | ⏳ |
| H | Team, team member, profile, leaves, TAT report | ⏳ |
| I | Tests (API unchanged, must stay green), Chrome check every page at 1366 + 390 for admin / mgr / art / pmt, CHANGELOG + docs | ⏳ |

## Progress 2026-12-10
- D-H already get the new look from the theme (checked: My work, requests, request page, tasks, task page, team, reports, profile, new request; admin / mgr / art / pmt; 1366 + 390; no page errors, no sideways scroll). Left per page: fine polish after the user's feedback.
- Chrome script: `scratchpad/demo/ui53.js <width> <tag> [users]` (screens in `shots53/`).

## Rules while building
- Page by page; after each page a Chrome check (1366 + 390), no console errors.
- No feature removed; anything that does not fit the Dashboard look is asked from the user, not dropped.
- PMT sees the same new look (only the Dashboard data stays closed for PMT).
