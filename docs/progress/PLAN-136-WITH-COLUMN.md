# Item 136: Short "With" column

Date: 2026-12-21. Part of version 0.97.1. No database or API change.

## Problem
A project with many open tasks listed every person in "With" on one line, so the column pushed the whole table wide.

## Change
- The cell shows the first person, the role below, and a small "+N" button when there are more.
- Hover on "+N": all names. Click on it: a window with every name and role (also works on phones). The click does not open the project.
- The same rule is used in Team projects, the Projects page (all tabs), the phone cards and the top of the project page (`withCell`, `withPill` in `components/list.js`).
- Team projects: long number headings wrap, and the project name keeps a fair width.
- Excel and the admin Dashboard still show every name.

## Migration
Display only. Migrated projects show in the same way.

## Tests
Splitting of the names checked with a small script. The screens were not opened in a browser.
