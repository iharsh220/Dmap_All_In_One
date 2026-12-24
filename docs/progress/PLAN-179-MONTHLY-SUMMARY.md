# Item 179: monthly summary email

Written for: the D-Map team (developer). Status: BUILT 2026-12-24 (0.129.0), PATCH NEEDED
`database/patches/2026-12-24_monthly_summary.sql` (event code + job; no table change).

## Request (user, 2026-12-24)
Idea G of the management list: a summary email on the 1st of every month. Decision: the Super Admin gets the whole
company, each Manager gets their own division(s).

## What the email says (last month, India dates)
- Projects: asked (requested in the month, not drafts) · completed (completed in the month)
- Work done: new tasks + changes with their end date in the month (not cancelled)
- On time: % of the done work with a deadline that ended on or before it (on time · late)
- Top brands: the 5 brands with the most done work
- Client feedback: average of the 3 star ratings (task_feedback) given in the month, and how many
- Super Admin: these lines for the whole company + one line per division (asked, completed, done, on time %)
- Manager: these lines per division they manage. Creative Leads and artists get nothing (they have the daily digest /
  alerts). A Super Admin who is also a manager gets only the company mail.
- A division with nothing in the month is left out; nothing at all = no email. Sent once per person per month.

## Built
- `backend/src/worker/jobs/alerts.js` `monthlySummary` (+ `lastMonth`), job `monthly_summary` (cron `0 9 1 * *`,
  Asia/Kolkata), event `DIGEST.MONTHLY` (bell + email), email look in `email-templates/index.js` ("Last month at a glance").
- Seeders 003 (event) + 006 (job), build regenerated; patch for live.
- Switch off: tenant setting `notify.monthly_summary_enabled` = false, or the job in Dashboard > Jobs.
- MAIL_DELIVERY_ENABLED=false: no email is sent (as every other mail).

## Patch
- `database/patches/2026-12-24_monthly_summary.sql`: event + job, safe to run more than once; CHECK event 1, job 1, job_on 1.
- Tested twice on the old 033 build + earlier patches: same as the new build.

## Tests
- API: item 179 block (last month incl. year end / February, admin mail with company + divisions, no repeat, manager mail
  with their division only, nothing for artists / requesters, job row).
