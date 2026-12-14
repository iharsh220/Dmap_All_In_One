/*
 * "How planned" sets the earliest needed-by date (user 2026-12-08):
 *   Visionary (low) 7, Well-timed (medium) 5, Rushed (high) 3, Delayed (critical) 2 working days from today.
 * Working days = Monday to Friday (Saturday + Sunday skipped). India date (UTC+05:30).
 * The PMT may pick any later date, never an earlier one. Item 88: company holidays (table holidays) are skipped too;
 * callers pass the tenant's holiday set (services/holiday.service set()).
 */
const LEAD_DAYS = { low: 7, medium: 5, high: 3, critical: 2 };
const LABEL = { low: 'Visionary', medium: 'Well-timed', high: 'Rushed', critical: 'Delayed' };

const todayIndia = (now = Date.now()) => new Date(now + 330 * 60000).toISOString().slice(0, 10);

const isWorkingDay = (ymd, hol) => { const w = new Date(`${ymd}T00:00:00Z`).getUTCDay(); return w !== 0 && w !== 6 && !(hol && hol.has(ymd)); };
function addWorkingDays(ymd, n, hol = null) {
  const d = new Date(`${ymd}T00:00:00Z`);
  let left = n;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (isWorkingDay(d.toISOString().slice(0, 10), hol)) left -= 1;
  }
  return d.toISOString().slice(0, 10);
}

// earliest allowed needed-by date for a priority (from today, India time)
const earliestDue = (priority, from = todayIndia(), hol = null) => addWorkingDays(from, LEAD_DAYS[priority] || LEAD_DAYS.medium, hol);

// for the request form: one row per priority
const table = (from = todayIndia(), hol = null) => ({
  today: from,
  workingDays: 'Monday-Friday, company holidays skipped',
  note: 'Company holidays are not counted as working days.',
  items: Object.keys(LEAD_DAYS).map((p) => ({ priority: p, label: LABEL[p], days: LEAD_DAYS[p], earliest: earliestDue(p, from, hol) })),
});

module.exports = { LEAD_DAYS, todayIndia, addWorkingDays, earliestDue, table, isWorkingDay };
