# Item 182: No requester review reminder on Saturday, Sunday or a holiday

Written for: the D-Map team (developer). Status: BUILT 2026-12-24 (0.130.3), backend job only, no database change, no patch.

## Request (user, 2026-12-24)
"pmt review reminder sat sunday and holidays par nai jana chahiye..!! if implimented nai to kardo"

## What it was
- Job `pmt_review_reminder` (09:00 + 17:00 IST), cron `0 9,17 * * 1-6`: Sunday never ran, regional holidays were already skipped (item 88), but **Saturday was sent**.

## What changed
- `backend/src/worker/jobs/alerts.js` `pmtReviewReminder`: before sending, the IST day is checked with `leadTime.offDay` (Saturday, Sunday, regional holiday). On such a day nothing is sent, including the leave backup copy and the "access paused" note to managers.
- This works even if the admin changes the cron in Dashboard > Jobs.
- Optional holidays do not stop it (they are a personal choice, as before).

## Logging
Every run is still in `scheduled_job_runs`; on an off day the summary says `skipped_weekend: 1` or `skipped_holiday: 1` and no `pmt_reminders` count.

## Migration / patch
None. The cron in seeder 006 stays `0 9,17 * * 1-6`; the Saturday run only logs `skipped_weekend`.

## Tests
- New API test "182": a Saturday, a Sunday and a regional holiday send nothing and the run says why.
- The item 33 and item 161 reminder tests now run on the next working day, so they also pass when tests run on a weekend.
