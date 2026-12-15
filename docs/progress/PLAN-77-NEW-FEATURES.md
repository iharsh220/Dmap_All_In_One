# Items 77-90: new features (user 2026-12-11)

The user asked for ideas ("aur best feature jo kaam aa sake and very useful?"), liked them and said: add all to the list.
Item 89 is the user's own: the main task / change data report.
**State: ⏳ TO DO, not started. Start: Monday 2026-12-14** together with items 73, 75, 76. Build in the order the user picks.
Suggested first (data is already in the system, quick wins): **89 (the user's report)**, **90 (feedback visible + all projects' feedback)**, 77, 79, 88; then 78, 80.

---

## 89. Main data report: tasks and changes, counts, work pages, start + end dates (USER'S OWN, important)
**State: ✅ DONE v0.59.0 (2026-12-14)** except the Excel layout (⏳ PENDING, below).
- User answers 2026-12-14: "No. of work pages" = the count the artist types on submit (task: 3 HTML files = 3; change: 5 changes = 5). Task = new work, change = modification.
- Who sees it: Super Admin everything; a manager the projects that came to them + the tasks of their team (the Dashboard scope). Artists: 403.
- Built: Dashboard > Work > "Main report" (`frontend/admin/main-report.html`, `GET /datatable/admin/main-report/data`, `legacyAdmin/mainReport.service.js`). One row per round (New task = V1, Change = V2+), work pages, start + end date, deadline, status, month, FY; totals: new tasks + pages, changes + pages, work pages, projects, artists; filters on every column.
- ⏳ **PENDING: the Excel layout.** The user first checks with the managers which columns / sheets they need. Today the grid's generic export (the visible columns) works.
User: "mera main data ... mujhe task ka information chahiye hoga and changes ka: new kitne task huve jiske kitna task count aaya (no of work request bolte), and same changes ke liye kitna changes count; artist ke liye no of work pages; important: no of work pages, start date and end date".
- One report (screen + Excel export) with one row per **task** and one row per **change**:
  - project (WR no., title, brand, requester division), task no., task type, division, artist, kind (New task / Change),
  - **count** (task count = "no. of work"; legacy `task_count` = `tasks.quantity`; a change has its own count = `change_requests.quantity`),
  - **no. of work pages** (the pages / count the artist reported on submit),
  - **start date + end date** (the real dates from items 68 + 69: start = Start pressed, end = submitted),
  - status, deadline, planned dates.
- Totals: new tasks (number + total count), changes (number + total count), per artist the total work pages, per division and per month.
- Filters: date range, division, artist, task type, kind (task / change).
- Check first: what the Dashboard Tasks / Changes grids and the work report already show (`legacyAdmin/work.service.js`, TAT report), so this extends them instead of duplicating.
- To confirm with the user: exact columns of the Excel, and whether "work pages" = the submit quantity or the task count.

## 90. Client feedback: the PMT sees what they gave, and every project's feedback in one list (USER'S OWN, important)
**State: ✅ DONE v0.60.0 (2026-12-14).** User 2026-12-14: feedback form must open right after completion on any page and be compulsory (done). Feedback stays final once sent.
User: "client ne kya feedback diya vo usko khud ko dikhna chahiye, and sare project ka feedback important hai".
- **On the project page:** after the PMT gives the feedback (item 63), the project shows it to them: the 3 ratings (quality, on time, communication), recommend 0-10, comments, who gave it and when. Today it is saved, but the PMT cannot see it again.
- **A "My feedback" list for the PMT:** all their projects with the feedback given (ratings, comment, date), and which completed projects still need feedback.
- **All projects' feedback (important):** one list of every project's feedback with filters (date, division, brand, PMT, rating) + Excel export, and averages per division / month. Managers see their division's; admin sees all. The Dashboard "Feedback" page has legacy feedback; check it and extend it rather than duplicate.
- Also show the feedback (read-only) to the project's manager on the project page.
- To confirm with the user: can the PMT edit the feedback after sending it? (Today: once per completion, no edit.)

## 77. Workload / capacity board (managers)
**State: ✅ DONE v0.60.1 (2026-12-14)** as part of My Team (no new page): due today / this week per person + team totals (overdue, on leave).
- One screen: each person of the team with open tasks, due today / this week, overdue, on leave. Used before assigning.

## 78. Task templates
**State: ✅ DONE v0.64.0 (2026-12-14):** Save as template + Add task > From a template on the project page; patch `2026-12-14_task_templates.sql` (migration 021).
- Ready sets of tasks (e.g. Visual Aid + Cover Page + LBL) with type, complexity and default deadline; one click adds them all to a project.

## 79. Cost per project from the rate card
**State: ✅ DONE v0.61.0 (2026-12-14):** Dashboard > Manage > Project cost (Super Admin).
- The rate card (legacy master_card) has new work / changes / resize / last moment rates. Auto estimate per project; month-end report per division and brand.

## 80. Daily digest email (09:00)
**State: ✅ DONE v0.61.0 (2026-12-14):** managers + leads only (artists have the deadline alerts + weekly overdue list).
- One mail per user with today's work: due today, waiting for review, overdue. Fits with item 75 (weekly overdue mail).

## 81. Rework / first-time-right report
**State: ✅ DONE v0.63.0 (2026-12-14):** Dashboard > Work > First time right (one row per manager-approved round; by artist + by team; post-completion changes not counted).
- Per artist and team: approved first time vs rounds needed (from review decisions).

## 82. Step SLA alerts
**State: ✅ DONE v0.65.0 (2026-12-14):** job sla_alerts Mon-Sat 11:00; limits by How planned (1/1/2/3 working days); next level = Creative Lead / task manager, twice the limit = Super Admin; patch `2026-12-14_sla_alerts.sql`.
- If a step waits too long (e.g. 2 days in manager review), alert the next level. By "how planned" (urgent / well-timed).

## 83. Version compare (R1 vs R2)
**State: ✅ DONE v0.73.0 (2026-12-15):** "Compare versions" on the task Deliveries card and "Compare with earlier" on a change page: side by side + slider for two images; only files the person may see; no API / DB change (`frontend/components/compare.js`).
- Old and new output side by side when reviewing.

## 84. Comments on the image (annotation)
**State: ✅ DONE v0.74.0 (2026-12-15):** pins in the image preview (Add a pin, mark done, remove own; internal pins for the creative team); bell only; pin counts on file rows; table file_annotations (migration 023, patch `2026-12-15_annotations_brand_assets.sql`).
- Click on the image to pin a comment ("make the logo bigger").

## 85. Project tracking timeline for the PMT
**State: ✅ DONE v0.66.0 (2026-12-14):** "Where is my project" card on the project page (5 steps, dates, expected delivery, late warning); `tracker` in the project API; no patch.
- Simple steps Request -> Accepted -> In work -> Review -> Delivered, with the expected date.

## 86. Repeat request
**State: ✅ DONE v0.63.0 (2026-12-14):** "Repeat" on the project page -> new-request form filled from the old project (files not copied; logged repeat_of).
- Copy an old project into a new request (same brand, same type).

## 87. Brand asset library
**State: ✅ DONE v0.74.0 (2026-12-15):** Brand library page (`/brands`, `/brands/<name>`): files per brand grouped by kind, thumbnails, preview / download; PMT + managers add; never expires; link on the project page; table brand_assets (same patch as item 84).
- Logos, fonts, guidelines per brand in one place (not affected by file expiry, item 60).

## 88. Holiday calendar
**State: ✅ DONE v0.61.0 (2026-12-14):** Dashboard > Setup > Holidays; lead times, start dates and reminder jobs skip holidays.
- Company holidays skipped in the "how planned" working days and deadline calculations (today only Sat + Sun are skipped).

## Must have (house rules)
- Logged, tests (API + Chrome 1366 + 390), docs, DB changes as phpMyAdmin patches (safe to run twice, check query).
