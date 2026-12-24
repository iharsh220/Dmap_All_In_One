# Item 181: Request form, Web & Digital Solutions project types show their description

Written for: the D-Map team (developer). Status: BUILT 2026-12-24 (0.130.2), frontend only, no database change, no patch.

## Request (user, 2026-12-24)
"jo What type of project do you need hai usme web application ke liye description dalo sirf."
Decisions:
- applies to every project type under Web & Digital Solutions (VA HTMLization ... Custom Web Application)
- the text is the project type description from Master data (Dashboard > Master data > Project types)
- other types of work keep the task types line (item 172)

## What changed
- `frontend/pages/requestNew.js` `ptDesc(id)`: when the chosen type of work name starts with "Web", the grey line under each project type (in the list and below the box) is the project type description; else the task types.
- The web type is found by name (same style as `isContent`), so it also works on migrated data where the id may differ.
- A project type without a description shows no grey line.

## Logging
No new action. Loading the form already reads `/reference/project-types` (description was already in the reply).

## Migration
Nothing: the descriptions come from master data seeder 005 / the legacy migration as before.

## Checks
- Lint OK. No API change, API tests not rerun.
- The user checks the form (no E2E by me).
