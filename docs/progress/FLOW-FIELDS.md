# Fields per step and per division (item 29)

Source (read-only legacy): `Dmap_Frontend/src/components/TaskAssignModal/*`, `components/modal/TaskModalUserAccept.jsx`,
`components/modal/TaskShareOutputModal.jsx`, `assets/constant.js` (`taskSubmissionConfig`).
New code: `backend/src/utils/submitForm.js` (one place for the per-division form), `task.service` (`artist_accept`, `submit`, `submitForm`).

## a. Project request (PMT)
Done in D-037 (legacy JobRequest form: kind of work, project type, brand, how planned, needed by, brief, files).
Same form for every division (legacy had no per-division request fields).

## b. Manager creates / assigns a task

| Legacy field | New |
|---|---|
| Task name | `title` |
| Description | `description` |
| Assign to (artist) | `assigneeUserId` (picker: worked on it / has it now / on leave / open count) |
| Task type | `taskTypeId` |
| Deadline | `deadline` |
| Sister vertical (other division's manager) | step `delegate` (items 26-28, DELEGATION.md) |
| Project type | on the request (legacy asked again for a sister vertical; not needed: the request has it) |
| Task dependence / first task | `task_dependencies` table exists; **not built yet** (later, only if the user asks) |

Same for every division.

## c. Artist accepts

| Legacy | New |
|---|---|
| "Start Date" calendar: not before today, not after the deadline, no Saturday / Sunday, no holidays | `artist_accept { startDate }`: today (India) .. deadline, Monday-Friday; saved in `tasks.start_date`. Holidays: no holiday list yet (same note as the needed-by date) |
| No deadline on the task -> accept in one tap | same |

## d. Artist submits (per division)

Every division: **link and / or files**, **comments** (note for the reviewer), and the **quantity** (legacy `task_count`,
labelled with the task type's "quantification", e.g. "No. of pages"; required in the form). Stored: link / note on
`submissions`, quantity on `tasks.quantity`, the numbers below in `submission_metrics` (codes from `metric_definitions`).

| Division | Number boxes | Tick boxes (with their count) |
|---|---|---|
| Graphic | Final number of pages (quantity), Options submitted | Concept work (No. of concepts), Resize work (No. of resizes), AI work (No. of AI tasks) |
| Web Application | Final number of pages, Options submitted | Responsive screen (No. of responsive screens) |
| Video | Final number of pages, Output duration (mins + secs) | Concept work, Resize work, AI work |
| Shoot | No. of video collaterals shot (quantity), Shoot duration (mins + secs) | Concept work, Product shoot (No. of products shot), Shoot setup (no count) |
| Content | Final number of pages, Options submitted, Final word count | AI work |

Rules: only the codes of the task's division are accepted (others -> 400); numbers are whole numbers 0 or more.
The numbers are internal (creative team + reports): the PMT never gets them.
Legacy also asked the artist for a new start date on submit when the planned start was in the future; the new app
sets the start automatically when the artist presses Start (planned vs actual dates come with item 30).

## e. Manager review / PMT review
Same in every division: approve (manager picks the outputs for the PMT, item 25) / send back with a reason; PMT approves
or asks for changes (reason, change kinds, new deadline, files).

## API

- `GET /tasks/:id/submit-form` -> `{ division, quantity: { label, required }, fields: [{ code, label, group? }], checks: [{ code, label, count? }], deadline, start_date }`
- `POST /tasks/:id/transitions/submit` + `{ quantity, metrics: { code: number | true } }`
- `POST /tasks/:id/transitions/artist_accept` + `{ startDate }`
- `GET /tasks/:id`: each submission has `metrics: [{ code, label, value, type }]` (empty for the PMT)
