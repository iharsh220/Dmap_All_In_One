# Item 141: Output tab error "checks is not defined"

Date: 2026-12-21. Version 0.99.2. No database change, no patch.

## Problem (user)
Project WR-LEG-2535, Output tab: "Could not load. checks is not defined".

## Cause
A mistake in item 139 (0.99.0), not the migrated data. The list of tasks waiting for the manager's check was made in `workArea` but also used in `outputPane` (`frontend/pages/requestDetail.js`), which did not receive it. The API tests do not run screen code, so they did not find it.

## Fix
`outputPane` now receives the list. All frontend, backend and script files were checked for undefined names, and all frontend imports for names that do not exist.
