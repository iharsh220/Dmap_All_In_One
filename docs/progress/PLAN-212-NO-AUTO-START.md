# PLAN-212: Tasks no longer start by themselves

Written for: the D-Map team.

## Request (user, 2026-12-29)
- "Task aaya, maine 30th ka date select kiya start karunga. Kal 30th aaya to auto start ho jata task?" Yes, it did.
- "Auto start na ho. User ko manually start click karne ka option do. Auto start stop karna hai."

## How it worked
- The artist accepts a task and picks a start date.
- The job `task_auto_start` ran every day at 00:01 IST and moved `ARTIST_ACCEPTED` tasks with start date <= today to `IN_PROGRESS` (system step `auto_start`, copied from the old D-Map).
- Nothing else started a task by itself.

## Change
- `backend/src/worker/jobs/index.js`: `AUTO_START_ON = false`. The job returns at once: 0 tasks, summary `skipped: auto start is off ...`.
- The job row stays enabled, so every night's run is still in `scheduled_job_runs` and in Admin > Jobs ("everything is logged"). "Run now" also starts nothing.
- The artist uses "Start work" (already there). It works on, before or after the start date. The start day saved is the day of "Start work" (item 68 rule, unchanged).
- Old history rows "Started automatically" stay and still show in the timeline and reports.

## Not changed
- No DB change, no seeder change, no patch. Old and migrated data work as before.
- Linked tasks: "Start work" still waits for the linked work (item 73).
- Deadline alerts and reminders: unchanged.

## Tests
- API: the due 00:01 run starts nothing (task stays `ARTIST_ACCEPTED`, run SUCCEEDED with 0 items and the "auto start is off" summary); then the artist presses Start after the planned date → `IN_PROGRESS`, start day = today.
- E2E ART-05 text changed to the new rule (not run; the user tests in the browser).

## To bring it back
- Set `AUTO_START_ON = true` and restore the old test.
