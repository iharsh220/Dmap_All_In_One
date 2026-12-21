# Item 142: Breakdown tables on the Overview, Feedback section, one Weekly report page

Date: 2026-12-21. Version 0.100.0. No database change, no patch, no `--apply` needed. Works with the migrated data as it is.

## Asked by the user
- The 4 tables of the sheet "Table" (projects_2026-12-18.xlsx) on the Overview, below Status at a glance, each in its own section, downloadable.
- A master filter and sorting, plus own filters and sorting for each table.
- Month = the end date of the project, the task and the change. All statuses count. Vertical = the creative manager's vertical, as in Status at a glance.
- Remove the Power BI and Main report pages.
- A Feedback section: client, manager and CU feedback, each with a Digilabs vertical filter.
- The Weekly report as one page.

## 1. Breakdown tables
| Table | Rows | Own filters |
|---|---|---|
| Digilabs vertical | vertical | vertical, financial year, month, status |
| Assigned creative user | CU vertical + creative user | search, CU vertical, creative user, financial year, month, status |
| Requester | requester | search, requester, client division, financial year, month, status |
| Client division | client division | search, client division, financial year, month, status |

Columns: projects, tasks, changes; task pages, change pages, total works; % task pages, % change pages (of the row's own total).
- **Master bar** (financial year, month, status, Digilabs vertical, client division, sorting) works on all 4 tables, not on the rest of the page. The period, division and person at the top of the page work on everything, also on these tables. The period at the top uses the created date, the month and financial year filters use the end date.
- A table shows what fits the master filters and its own. A new master sort replaces the sort of every table; a click on a column head sorts one table.
- Numbers = the same rows as Status at a glance: projects without drafts by requested vertical; tasks (V1) and changes by Task Manager Vertical.
- A cancelled change counts as a change and has 0 pages, as in the Changes list.
- Creative user table: a project counts for every person who worked on it and once in the grand total, so the rows can add up to more than the total.
- Work without a creative user is in the row "Not assigned", so all 4 totals agree.
- Work that is not finished has no end date: choose "No end date" in month or financial year to see it.
- Scope as in Status at a glance: Super Admin all, managers their verticals, creative users their own work.

**Download:** "Download Excel" on each table, "Download full report" for all 4. The file has the filters and the date on top, and sheets with the projects, tasks and changes behind the numbers. Each download is logged.

Taken as suggested, because the user did not answer them: the real counts instead of the zeros in the Excel, the "Not assigned" row, the scope per role, the data sheets in the download.

Code: `breakdown.service.js`, routes `overview/breakdown` and `overview/breakdown/export`, `frontend/admin/overview.html`. The rows are kept for 2 minutes per person, so a filter click does not read the database again; opening the page and a download always read it fresh.

## 2. Removed
`powerbi.html`, `main-report.html`, their menu items, the main report API and the Power BI address in the page security rule. An old link opens the Overview.

## 3. Feedback section
- Client feedback (as before), Manager feedback, CU feedback. Digilabs vertical = the Task Manager Vertical of the task.
- Manager and CU feedback show the questions asked since item 47 when a client approves a task (`qc_feedback`), answered and waiting.
- The old D-Map did not ask these questions, so both pages are empty until clients approve tasks in the new D-Map.
- Super Admin all, managers and leads their vertical. PMT and creative users cannot open them.

## 4. Weekly report
One menu item. Client work, Initiatives, Highlight & notes and History & settings are tabs in the page. Old links keep working.

## 5. Data check page (looked at only, not changed)
Tested on a local copy migrated from the 2 December dump. The live numbers can differ.

Works: all 11 checks run, the numbers are right, "Open" leads to the task or project, "Fix" worked on 200 of 200 projects.

Does not work well:
1. "Project status does not match its tasks" had 216 projects, all Accepted with tasks. Fix is one project at a time and only 200 show.
2. Two help texts say "Edit" for the task type and the project type. Edit cannot change them; "Correct data" can.
3. "0 work pages" can show a new change that is fine: the pages typed on submit are not written to the change row this check reads.
4. "0 work pages" opens the task, also when the problem is in a change.
5. A project whose manager has left is not found (17 open projects on the copy). Only a project with no manager at all is found.
6. Missing dates are only checked for completed tasks without a change.
7. "Open" for a person opens the whole user list.

Waiting for the user's decision.

## Tests
- Local copy of the migrated data: 10 views (admin, periods, verticals, 3 managers), all 4 totals the same as Status at a glance; pages the same as the Tasks and Changes lists.
- API tests: see `docs/CHANGELOG.md`.
- Not opened in a browser. The E2E specs were updated but not run.
