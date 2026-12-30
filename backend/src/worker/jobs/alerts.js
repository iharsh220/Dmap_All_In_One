'use strict';
/*
 * Alerts and reminders (items 33-35 = user list items 25 + 22), in-app + email (notify.toUsers -> outbox -> mail worker).
 *  - pmt_review_reminder  09:00 + 17:00 IST Mon-Fri, not on regional holidays (item 182): "You have not approved X" with the list, until nothing waits.
 *  - deadline_alerts      09:30 IST Mon-Sat: task / project due today or tomorrow, overdue (every day until done).
 *  - hold_check           09:15 IST Mon-Sat: on hold for 30 days -> managers: resume / cancel / keep on hold (item 45).
 *  - pending_reminders    10:00 IST Mon-Sat: artist has not accepted, manager has not reviewed / accepted a change,
 *                         manager has not accepted a new request; after N days the Creative Lead of the team is added.
 * No duplicates: dedupe key = event + item + day (+ am / pm slot) + person, so a re-run on the same day adds nothing.
 * Logs: every alert = notifications row (+ email: notification_deliveries + NOTIFICATION.* audit);
 *       every run = scheduled_job_runs with counts per kind. Times = the job cron (admin Jobs); limits = tenant_settings.
 * PMT never gets artist names (titles carry task / project names only).
 */
const { select, tx } = require('../../utils/db');
const audit = require('../../services/audit.service');
const notify = require('../../services/notify.service');
const cover = require('../../services/cover.service');
const settings = require('../../services/settings.service');
const { tenants, localDate, localHour, addDays, daysBetween, shortDate } = require('./common');

// B-44 (user 2026-12-17): no single reminder about work that came from the old D-Map and that nobody has touched here.
// It stays in the morning digest, the requester's review reminder and the artists' weekly list. As soon as one step is made in this
// D-Map, the reminders start. tenant_settings notify.skip_old_items = false brings all of them back.
const touched = (type, id) => `(NOT EXISTS (SELECT 1 FROM legacy_id_mappings lm WHERE lm.target_table = '${type === 'task' ? 'tasks' : 'work_requests'}' AND lm.target_id = ${id})
   OR EXISTS (SELECT 1 FROM status_history sa WHERE sa.entity_type = '${type}' AND sa.entity_id = ${id} AND sa.source = 'app'))`;
const skipOld = async (tenantId) => on(await settings.get(tenantId, 'notify.skip_old_items', true));

const TZ = (job) => job.timezone || 'Asia/Kolkata';
const on = (v) => v === true || v === 'true' || v === 1 || v === '1';
const num = (v, dflt, min) => { const n = Number(v); return Number.isFinite(n) && n >= min ? n : dflt; };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const sqlTime = (d) => d.toISOString().slice(0, 23).replace('T', ' '); // UTC, as stored
const utcToDate = (dt, tz) => localDate(new Date(`${String(dt).replace(' ', 'T')}Z`), tz);
// task / work request shapes notify.recipients() reads
const taskOf = (r) => ({ id: r.id, tenant_id: r.tenant_id, responsible_manager_id: r.responsible_manager_id, handling_division_id: r.handling_division_id });
const wrOf = (r) => ({ id: r.wr_id, tenant_id: r.tenant_id, requester_user_id: r.requester_user_id, handling_division_id: r.wr_div });
const TASK_COLS = `tk.id, tk.tenant_id, tk.task_no, tk.title, tk.status, tk.responsible_manager_id, tk.handling_division_id,
                   wr.id AS wr_id, wr.requester_user_id, wr.handling_division_id AS wr_div, wr.request_no, wr.title AS project`;
// statuses where the artist holds the task (deadline alerts go to the artist too)
// item 218: tasks of a cancelled / rejected project are closed work: no reminder, mail or digest count
const LIVE_WR = "wr.status NOT IN ('CANCELLED','REJECTED')";
const ARTIST_SIDE = new Set(['ASSIGNED', 'ARTIST_ACCEPTED', 'IN_PROGRESS', 'MANAGER_REWORK', 'CHANGE_ACCEPTED']);

// Creative Leads of a division (escalation)
async function leadsOf(tenantId, divisionId) {
  if (!divisionId) return [];
  const rows = await select(`SELECT DISTINCT g.user_id FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'CREATIVE_LEAD'
                              JOIN users u ON u.id = g.user_id AND u.status = 'active' AND u.deleted_at IS NULL
                              WHERE g.tenant_id = ? AND g.scope_type = 'division' AND g.scope_id = ? AND g.revoked_at IS NULL
                                AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`, [tenantId, divisionId]);
  return rows.map((r) => Number(r.user_id));
}

// one alert in its own transaction: a failure skips only this one (logged), the run goes on
function runner() {
  const st = { counts: {}, failed: 0, errors: [] };
  st.send = async (kind, n) => {
    try {
      if (!n.userIds.length) return;
      await tx((t) => notify.toUsers(t, { actorId: null, ...n }));
      st.counts[kind] = (st.counts[kind] || 0) + 1;
    } catch (e) {
      st.failed++; st.errors.push({ kind, id: n.entityId, error: e.message.slice(0, 200) });
      await audit.logError(e, { level: 'warn', source: 'scheduler' });
    }
  };
  st.result = (extra) => ({ processed: Object.values(st.counts).reduce((a, b) => a + b, 0), failed: st.failed,
    summary: { ...extra, ...st.counts, errors: st.errors.slice(0, 20) } });
  return st;
}

// ---- item 33: PMT has not approved (twice a day) ------------------------------------------
async function pmtReviewReminder({ job, now }) {
  const tz = TZ(job); const day = localDate(now, tz); const slot = localHour(now, tz) < 13 ? 'am' : 'pm';
  const st = runner();
  for (const tn of await tenants(job)) {
    if (!on(await settings.get(tn.id, 'notify.pmt_review_reminder_enabled', true))) continue;
    // item 182 (user 2026-12-24): no requester reminder on a Saturday, Sunday or regional holiday (even if the admin changes the cron)
    const off = require('../../utils/leadTime').offDay(day, await require('../../services/holiday.service').set(tn.id));
    if (off) { st.counts[off === 'a company holiday' ? 'skipped_holiday' : 'skipped_weekend'] = 1; continue; } // item 88 + 182, in scheduled_job_runs.summary
    const rows = await select(`SELECT wr.requester_user_id AS uid, tk.id, tk.task_no, tk.title, tk.current_revision_no AS rev, wr.request_no, wr.title AS project
                                 FROM tasks tk JOIN work_requests wr ON wr.id = tk.work_request_id
                                WHERE tk.tenant_id = ? AND tk.status = 'PMT_REVIEW' AND tk.deleted_at IS NULL AND wr.deleted_at IS NULL AND ${LIVE_WR}
                                ORDER BY wr.requester_user_id, wr.id, tk.id`, [tn.id]);
    const by = new Map();
    rows.forEach((r) => { if (!by.has(r.uid)) by.set(r.uid, []); by.get(r.uid).push(r); });
    // item 161: work shared after the 7-day rule started: "day N of 7" + the warning; past the last day: access paused
    const rw = require('../../services/reviewWait.service');
    const waitList = await rw.waits(tn.id);
    const waitOf = new Map(waitList.map((w) => [Number(w.id), w]));
    for (const w of waitList.filter((x) => x.blocked)) { // logged once per share, the managers told once
      try {
        await tx(async (t) => {
          if (!(await rw.markPaused(t, w))) return;
          await notify.toUsers(t, { tenantId: tn.id, actorId: null, userIds: await notify.recipients('manager', { workRequest: wrOf(w), task: taskOf(w) }, t),
            eventCode: 'REVIEW.ACCESS_PAUSED', entityType: 'task', entityId: w.id, version: `p${w.id}.${w.since}`, workRequest: wrOf(w), task: taskOf(w),
            linkPath: `/tasks/${w.public_id}`, title: `The requester did not answer ${w.task_no} ${w.title} in ${plural(w.allowed, 'working day')}. D-Map is paused for them until they answer.`.slice(0, 255) });
          st.counts.paused = (st.counts.paused || 0) + 1;
        });
      } catch (e) { st.failed++; st.errors.push({ kind: 'paused', id: w.id, error: e.message.slice(0, 200) }); await audit.logError(e, { level: 'warn', source: 'scheduler' }); }
    }
    for (const [uid, items] of by) {
      const name = (i) => `${i.task_no} ${i.title}${i.rev > 1 ? ` (R${i.rev})` : ''}`;
      const names = items.slice(0, 3).map(name).join(', ') + (items.length > 3 ? ` +${items.length - 3} more` : '');
      const dayText = (w) => (w.blocked ? 'NOT ANSWERED IN TIME: D-Map is paused for you until you answer'
        : `working day ${Math.min(w.passed, w.allowed)} of ${w.allowed}, ${plural(w.left, 'working day')} left`);
      const counted = items.map((i) => waitOf.get(Number(i.id))).filter(Boolean);
      const paused = counted.filter((w) => w.blocked);
      const body = [...items.slice(0, 30).map((i) => { const w = waitOf.get(Number(i.id)); return `${name(i)} · ${i.request_no} ${i.project}${w ? ` · ${dayText(w)}` : ''}`; }),
        ...(items.length > 30 ? [`... and ${items.length - 30} more`] : []), 'Approve them or ask for changes.',
        ...(counted.length ? [`Please note: shared work must be answered (approve, ask for changes or hold) within ${plural(counted[0].days, 'working day')}. If not, you lose access to D-Map: a window blocks every page until you answer.`] : [])].join('\n');
      await st.send('pmt_reminders', { tenantId: tn.id, userIds: [uid, ...(await cover.backupsOf(uid))], eventCode: 'PMT.REVIEW_PENDING_REMINDER',
        entityType: 'reminder', entityId: uid, version: `${day}-${slot}`, linkPath: '/tasks?status=PMT_REVIEW', body,
        title: paused.length ? `D-Map is paused for you: answer ${plural(paused.length, 'shared item')} (${paused.slice(0, 2).map((w) => w.task_no).join(', ')}). ${plural(items.length, 'item')} wait for you`.slice(0, 255)
          : counted.length ? `You have not approved ${plural(items.length, 'item')}: ${names}. Answer within ${plural(Math.min(...counted.map((w) => w.left)), 'working day')} or D-Map pauses your access`.slice(0, 255)
            : `You have not approved ${plural(items.length, 'item')}: ${names}. Approve or ask for changes`,
        payload: { task_ids: items.map((i) => i.id), slot, ...(counted.length ? { review_waits: counted.map((w) => ({ task_id: w.id, passed: w.passed, allowed: w.allowed, blocked: w.blocked })) } : {}) } });
    }
  }
  return st.result({ day, slot });
}

// ---- item 34: deadline close / overdue --------------------------------------------------------
const ROUND = require('../../services/deadline.service').ROUND_SQL('tk'); // item 105: the deadline of the task or change it is in now
const PH = require('../../utils/phase');
const PROJECT_DL = PH.wrDeadlineSql('wr'); // item 144: the latest task / change deadline, else the tentative date
async function deadlineAlerts({ job, now }) {
  const tz = TZ(job); const today = localDate(now, tz);
  const st = runner();
  const when = (deadline) => {
    const left = daysBetween(today, deadline);
    if (left < 0) return { late: true, text: `is overdue by ${plural(-left, 'day')} (deadline ${shortDate(deadline)})` };
    return { late: false, text: left === 0 ? 'is due today' : left === 1 ? 'is due tomorrow' : `is due on ${shortDate(deadline)}` };
  };
  for (const tn of await tenants(job)) {
    if (!on(await settings.get(tn.id, 'notify.deadline_alerts_enabled', true))) continue;
    if (await require('../../services/holiday.service').isHoliday(tn.id, localDate(now, TZ(job)))) { st.counts.skipped_holiday = 1; continue; } // item 88
    // days before the deadline; the Saturday run also covers Monday (no run on Sunday)
    const before = num(await settings.get(tn.id, 'notify.deadline_alert_days_before', 1), 1, 0);
    const ahead = addDays(today, before + (new Date(`${today}T00:00:00Z`).getUTCDay() === 6 ? 1 : 0));

    const skip = await skipOld(tn.id); // a date that is still ahead is reminded, also for old work
    const tasks = await select(`SELECT ${TASK_COLS}, DATE_FORMAT(${ROUND}, '%Y-%m-%d') AS deadline
                                  FROM tasks tk JOIN work_requests wr ON wr.id = tk.work_request_id
                                 WHERE tk.tenant_id = ? AND tk.deleted_at IS NULL AND wr.deleted_at IS NULL AND ${LIVE_WR}
                                   AND ${ROUND} IS NOT NULL AND ${ROUND} <= ?
                                   AND tk.status NOT IN ('COMPLETED','CANCELLED','ON_HOLD','PMT_REVIEW')
                                   ${skip ? `AND (${ROUND} >= ? OR ${touched('task', 'tk.id')})` : ''}
                                 ORDER BY ${ROUND}, tk.id LIMIT 2000`, [tn.id, ahead, ...(skip ? [today] : [])]);
    // item 75 (user 2026-12-11): overdue work reaches the artist ONCE A WEEK (job artist_overdue_weekly);
    // the daily overdue alert stays for the managers. tenant_settings notify.artist_overdue_daily = true brings back the daily one.
    const artistDaily = on(await settings.get(tn.id, 'notify.artist_overdue_daily', false));
    for (const r of tasks) {
      const w = when(r.deadline); const task = taskOf(r); const wr = wrOf(r);
      const to = [...(ARTIST_SIDE.has(r.status) && (!w.late || artistDaily) ? await notify.recipients('artist', { task }) : []),
        ...(await notify.recipients('manager', { workRequest: wr, task }))];
      await st.send(w.late ? 'task_overdue' : 'task_due', { tenantId: tn.id, userIds: to, eventCode: w.late ? 'TASK.OVERDUE' : 'TASK.DEADLINE_NEAR',
        entityType: 'task', entityId: r.id, version: today, workRequest: wr, task, linkPath: `/tasks/${r.id}`,
        title: `${r.task_no} ${r.title} ${w.text}`, body: `Project ${r.request_no} ${r.project}` });
    }

    const wrs = await select(`SELECT wr.id AS wr_id, wr.tenant_id, wr.requester_user_id, wr.handling_division_id AS wr_div, wr.request_no, wr.title,
                                     DATE_FORMAT(${PROJECT_DL}, '%Y-%m-%d') AS due
                                FROM work_requests wr
                               WHERE wr.tenant_id = ? AND wr.deleted_at IS NULL AND wr.status IN ('MANAGER_ACCEPTED','IN_PROGRESS')
                                 AND ${PROJECT_DL} IS NOT NULL AND ${PROJECT_DL} <= ? AND NOT ${PH.dateComingSql('wr')} ${skip ? `AND (${PROJECT_DL} >= ? OR ${touched('work_request', 'wr.id')})` : ''} ORDER BY due, wr.id LIMIT 1000`, [tn.id, ahead, ...(skip ? [today] : [])]);
    for (const r of wrs) {
      const w = when(r.due); const wr = wrOf(r);
      const to = [...(await notify.recipients('pmt', { workRequest: wr })), ...(await notify.recipients('manager', { workRequest: wr }))];
      await st.send(w.late ? 'project_overdue' : 'project_due', { tenantId: tn.id, userIds: to,
        eventCode: w.late ? 'WORK_REQUEST.OVERDUE' : 'WORK_REQUEST.DEADLINE_NEAR', entityType: 'work_request', entityId: r.wr_id,
        version: today, workRequest: wr, linkPath: `/work-requests/${r.wr_id}`, title: `Project ${r.request_no} ${r.title} ${w.text}` });
    }
  }
  return st.result({ today });
}

// ---- item 35: waiting too long (accept / review / new request) --------------------------------
async function pendingReminders({ job, now }) {
  const tz = TZ(job); const today = localDate(now, tz);
  const st = runner();
  for (const tn of await tenants(job)) {
    if (!on(await settings.get(tn.id, 'notify.pending_reminders_enabled', true))) continue;
    if (await require('../../services/holiday.service').isHoliday(tn.id, localDate(now, TZ(job)))) { st.counts.skipped_holiday = 1; continue; } // item 88
    const hours = num(await settings.get(tn.id, 'notify.reminder_after_hours', 24), 24, 1);
    const escHours = 24 * num(await settings.get(tn.id, 'notify.escalate_after_days', 3), 3, 1);
    const managersOf = async (r, task, waited) => [...(await notify.recipients('manager', { workRequest: wrOf(r), task })),
      ...(waited >= escHours ? await leadsOf(tn.id, (task && task.handling_division_id) || r.wr_div) : [])];
    const nowSql = sqlTime(now); const cutoff = sqlTime(new Date(now.getTime() - hours * 3600000));
    const ago = (h) => (h < 48 ? `${plural(h, 'hour')}` : `${plural(Math.floor(h / 24), 'day')}`);

    const skip = await skipOld(tn.id); const onlyT = skip ? `AND ${touched('task', 'tk.id')}` : ''; const onlyW = skip ? `AND ${touched('work_request', 'wr.id')}` : '';
    // a) the artist has not accepted the task
    const notAccepted = await select(`SELECT ${TASK_COLS}, ta.assignee_user_id, TIMESTAMPDIFF(HOUR, ta.assigned_at, ?) AS hrs
                                        FROM tasks tk JOIN work_requests wr ON wr.id = tk.work_request_id
                                        JOIN task_assignments ta ON ta.task_id = tk.id AND ta.status = 'PENDING'
                                       WHERE tk.tenant_id = ? AND tk.status = 'ASSIGNED' AND tk.deleted_at IS NULL AND wr.deleted_at IS NULL AND ${LIVE_WR}
                                         AND ta.assigned_at <= ? ${onlyT} ORDER BY tk.id LIMIT 2000`, [nowSql, tn.id, cutoff]);
    for (const r of notAccepted) {
      const task = taskOf(r); const wr = wrOf(r);
      const base = { tenantId: tn.id, eventCode: 'TASK.ACCEPT_REMINDER', entityType: 'task', entityId: r.id, version: today,
        workRequest: wr, task, linkPath: `/tasks/${r.id}` };
      await st.send('accept_artist', { ...base, userIds: [r.assignee_user_id],
        title: `Please accept ${r.task_no} ${r.title}: given to you ${ago(r.hrs)} ago` });
      await st.send('accept_manager', { ...base, userIds: (await managersOf(r, task, r.hrs)).filter((u) => u !== Number(r.assignee_user_id)),
        title: `${r.task_no} ${r.title} is not accepted by the artist yet (given ${ago(r.hrs)} ago)` });
    }

    // b) the manager has not reviewed a submission / not accepted the PMT's changes
    const waiting = await select(`SELECT * FROM (SELECT ${TASK_COLS},
                                         (SELECT MAX(sh.occurred_at) FROM status_history sh WHERE sh.entity_type = 'task' AND sh.entity_id = tk.id) AS since
                                    FROM tasks tk JOIN work_requests wr ON wr.id = tk.work_request_id
                                   WHERE tk.tenant_id = ? AND tk.status IN ('MANAGER_REVIEW','CHANGES_REQUESTED')
                                     AND tk.deleted_at IS NULL AND wr.deleted_at IS NULL AND ${LIVE_WR} ${onlyT}) x
                                  WHERE x.since <= ? ORDER BY x.id LIMIT 2000`, [tn.id, cutoff]);
    for (const r of waiting) {
      const task = taskOf(r); const hrs = Math.floor((now.getTime() - Date.parse(`${String(r.since).replace(' ', 'T')}Z`)) / 3600000);
      const review = r.status === 'MANAGER_REVIEW';
      await st.send(review ? 'review_manager' : 'change_manager', { tenantId: tn.id, userIds: await managersOf(r, task, hrs),
        eventCode: review ? 'TASK.REVIEW_REMINDER' : 'CHANGE_REQUEST.ACCEPT_REMINDER', entityType: 'task', entityId: r.id, version: today,
        workRequest: wrOf(r), task, linkPath: `/tasks/${r.id}`,
        title: review ? `${r.task_no} ${r.title} is waiting for your review since ${shortDate(utcToDate(r.since, tz))}`
          : `Changes on ${r.task_no} ${r.title} are waiting for you to accept since ${shortDate(utcToDate(r.since, tz))}` });
    }

    // c) the manager has not accepted a new request
    const newReqs = await select(`SELECT wr.id AS wr_id, wr.tenant_id, wr.requester_user_id, wr.handling_division_id AS wr_div, wr.request_no, wr.title,
                                         COALESCE(wr.requested_at, wr.created_at) AS since,
                                         TIMESTAMPDIFF(HOUR, COALESCE(wr.requested_at, wr.created_at), ?) AS hrs
                                    FROM work_requests wr
                                   WHERE wr.tenant_id = ? AND wr.status = 'REQUESTED' AND wr.deleted_at IS NULL
                                     AND COALESCE(wr.requested_at, wr.created_at) <= ? ${onlyW} ORDER BY wr.id LIMIT 1000`, [nowSql, tn.id, cutoff]);
    for (const r of newReqs) {
      await st.send('request_manager', { tenantId: tn.id, userIds: await managersOf(r, null, r.hrs), eventCode: 'WORK_REQUEST.ACCEPT_REMINDER',
        entityType: 'work_request', entityId: r.wr_id, version: today, workRequest: wrOf(r), linkPath: `/work-requests/${r.wr_id}`,
        title: `New request ${r.request_no} ${r.title} is waiting for you to accept since ${shortDate(utcToDate(r.since, tz))}` });
    }
  }
  return st.result({ today });
}

// ---- item 45: on hold too long -> managers choose Resume / Cancel / Keep on hold (max 3) -------------
async function holdCheck({ job, now }) {
  const tz = TZ(job); const today = localDate(now, tz);
  const st = runner();
  for (const tn of await tenants(job)) {
    const days = num(await settings.get(tn.id, 'workflow.hold_max_days', 30), 30, 1);
    const max = num(await settings.get(tn.id, 'workflow.hold_max_extensions', 3), 3, 0);
    const cutoff = sqlTime(new Date(now.getTime() - days * 86400000));
    const since = (type, col) => `(SELECT MAX(sh.occurred_at) FROM status_history sh WHERE sh.entity_type = '${type}' AND sh.entity_id = ${col}
                                    AND sh.transition_code IN ('hold','keep_hold'))`;
    const ext = (type, col) => `(SELECT COUNT(*) FROM status_history sh WHERE sh.entity_type = '${type}' AND sh.entity_id = ${col} AND sh.transition_code = 'keep_hold')`;
    const what = (r) => {
      const d = Math.floor((now.getTime() - Date.parse(`${String(r.since).replace(' ', 'T')}Z`)) / 86400000);
      const left = Math.max(0, max - Number(r.ext));
      return `has been on hold for ${plural(d, 'day')}: ${left ? `resume it, cancel it or keep it on hold (${left} of ${max} left)` : `resume or cancel it ("keep on hold" used ${max} times)`}`;
    };
    // tasks held on their own (a task stopped by its project's hold is covered by the project alert)
    const tasks = await select(`SELECT * FROM (SELECT ${TASK_COLS}, ${since('task', 'tk.id')} AS since, ${ext('task', 'tk.id')} AS ext
                                   FROM tasks tk JOIN work_requests wr ON wr.id = tk.work_request_id
                                  WHERE tk.tenant_id = ? AND tk.status = 'ON_HOLD' AND wr.status <> 'ON_HOLD' AND tk.deleted_at IS NULL AND wr.deleted_at IS NULL AND ${LIVE_WR}) x
                                 WHERE x.since <= ? ORDER BY x.id LIMIT 2000`, [tn.id, cutoff]);
    for (const r of tasks) {
      const task = taskOf(r);
      await st.send('task_hold', { tenantId: tn.id, userIds: await notify.recipients('manager', { workRequest: wrOf(r), task }),
        eventCode: 'TASK.HOLD_CHECK', entityType: 'task', entityId: r.id, version: today, workRequest: wrOf(r), task,
        linkPath: `/tasks/${r.id}`, title: `${r.task_no} ${r.title} ${what(r)}` });
    }
    const wrs = await select(`SELECT * FROM (SELECT wr.id AS wr_id, wr.tenant_id, wr.requester_user_id, wr.handling_division_id AS wr_div, wr.request_no, wr.title,
                                     ${since('work_request', 'wr.id')} AS since, ${ext('work_request', 'wr.id')} AS ext
                                FROM work_requests wr WHERE wr.tenant_id = ? AND wr.status = 'ON_HOLD' AND wr.deleted_at IS NULL) x
                               WHERE x.since <= ? ORDER BY x.wr_id LIMIT 1000`, [tn.id, cutoff]);
    for (const r of wrs) {
      await st.send('project_hold', { tenantId: tn.id, userIds: await notify.recipients('manager', { workRequest: wrOf(r) }),
        eventCode: 'WORK_REQUEST.HOLD_CHECK', entityType: 'work_request', entityId: r.wr_id, version: today, workRequest: wrOf(r),
        linkPath: `/work-requests/${r.wr_id}`, title: `Project ${r.request_no} ${r.title} ${what(r)}` });
    }
  }
  return st.result({ today });
}

// ---- item 75: weekly overdue list for the artist (one mail per artist, tasks + changes) --------------
// User 2026-12-11: "artist ko mail jana chahiye ki jo project overdue hua ... task or changes ka ... weekly one time".
// Only the work the artist still has to do (ARTIST_SIDE). A change uses its own deadline (task_revisions).
async function artistOverdueWeekly({ job, now }) {
  const tz = TZ(job); const today = localDate(now, tz);
  const st = runner();
  for (const tn of await tenants(job)) {
    if (!on(await settings.get(tn.id, 'notify.artist_overdue_weekly_enabled', true))) continue;
    if (await require('../../services/holiday.service').isHoliday(tn.id, localDate(now, TZ(job)))) { st.counts.skipped_holiday = 1; continue; } // item 88
    const rows = await select(`SELECT a.assignee_user_id AS uid, tk.id, tk.public_id, tk.task_no, tk.title, tk.status, tk.current_revision_no AS rev,
                                      wr.request_no, wr.title AS project,
                                      DATE_FORMAT(IF(tk.current_revision_no > 1, r.deadline, tk.deadline), '%Y-%m-%d') AS deadline
                                 FROM tasks tk JOIN work_requests wr ON wr.id = tk.work_request_id
                                 JOIN task_assignments a ON a.task_id = tk.id AND a.status IN ('PENDING','ACCEPTED') AND a.assignment_role = 'artist'
                                 LEFT JOIN task_revisions r ON r.id = tk.current_revision_id
                                WHERE tk.tenant_id = ? AND tk.deleted_at IS NULL AND wr.deleted_at IS NULL AND ${LIVE_WR}
                                  AND tk.status IN (${[...ARTIST_SIDE].map(() => '?').join(',')})
                                  AND IF(tk.current_revision_no > 1, r.deadline, tk.deadline) < ?
                                ORDER BY a.assignee_user_id, deadline, tk.id`, [tn.id, ...ARTIST_SIDE, today]);
    const by = new Map();
    rows.forEach((r) => { if (!by.has(r.uid)) by.set(r.uid, []); by.get(r.uid).push(r); });
    for (const [uid, items] of by) {
      const kind = (i) => (i.rev > 1 ? `change R${i.rev}` : 'task');
      const late = (i) => plural(daysBetween(i.deadline, today), 'day');
      const tasksN = items.filter((i) => i.rev <= 1).length; const chN = items.length - tasksN;
      const body = [...items.slice(0, 40).map((i) => `${i.task_no} ${i.title} (${kind(i)}) · overdue by ${late(i)} (deadline ${shortDate(i.deadline)}) · ${i.request_no} ${i.project}`),
        ...(items.length > 40 ? [`... and ${items.length - 40} more`] : []), 'Please finish them or agree a new date with your manager.'].join('\n');
      await st.send('artist_overdue', { tenantId: tn.id, userIds: [uid], eventCode: 'TASK.OVERDUE_WEEKLY',
        entityType: 'reminder', entityId: uid, version: `week-${today}`, linkPath: '/tasks', body,
        title: `Overdue this week: ${[tasksN ? plural(tasksN, 'task') : null, chN ? plural(chN, 'change') : null].filter(Boolean).join(' and ')}`,
        payload: { task_ids: items.map((i) => i.id) } });
    }
  }
  return st.result({ today });
}

// ---- item 80: morning digest for managers + Creative Leads (09:00 IST Mon-Sat) -------------------------
// One email per person with their team's day: waiting for review, changes to accept / assign, tasks without an
// artist, new requests, due today, overdue. Nothing to show = no email. Artists are not mailed (they get the
// deadline alerts + the weekly overdue list, item 75); the PMT has the approval reminder (item 33).
async function dailyDigest({ job, now }) {
  const tz = TZ(job); const today = localDate(now, tz);
  const st = runner();
  for (const tn of await tenants(job)) {
    if (!on(await settings.get(tn.id, 'notify.daily_digest_enabled', true))) continue;
    if (await require('../../services/holiday.service').isHoliday(tn.id, localDate(now, TZ(job)))) { st.counts.skipped_holiday = 1; continue; } // item 88
    const divs = await select(`SELECT tk.handling_division_id AS dv,
                                      SUM(tk.status = 'MANAGER_REVIEW') AS review,
                                      SUM(tk.status IN ('CHANGES_REQUESTED','CHANGE_ACCEPTED')) AS changes,
                                      SUM(tk.status = 'UNASSIGNED') AS unassigned,
                                      SUM(tk.status NOT IN ('COMPLETED','CANCELLED','ON_HOLD','PMT_REVIEW') AND ${ROUND} = ?) AS due_today,
                                      SUM(tk.status NOT IN ('COMPLETED','CANCELLED','ON_HOLD','PMT_REVIEW') AND ${ROUND} < ?) AS overdue
                                 FROM tasks tk JOIN work_requests wr ON wr.id = tk.work_request_id AND wr.deleted_at IS NULL AND ${LIVE_WR}
                                WHERE tk.tenant_id = ? AND tk.deleted_at IS NULL GROUP BY tk.handling_division_id`, [today, today, tn.id]);
    const reqs = await select(`SELECT handling_division_id AS dv, COUNT(*) AS n FROM work_requests
                                WHERE tenant_id = ? AND status = 'REQUESTED' AND deleted_at IS NULL GROUP BY handling_division_id`, [tn.id]);
    const D = new Map();
    for (const d of divs) D.set(Number(d.dv), { review: +d.review || 0, changes: +d.changes || 0, unassigned: +d.unassigned || 0, due_today: +d.due_today || 0, overdue: +d.overdue || 0, requests: 0 });
    for (const r of reqs) { const k = Number(r.dv); if (!D.has(k)) D.set(k, { review: 0, changes: 0, unassigned: 0, due_today: 0, overdue: 0, requests: 0 }); D.get(k).requests = Number(r.n); }
    const people = await select(`SELECT DISTINCT g.user_id AS uid, g.scope_id AS dv, d.name AS division FROM user_role_scopes g
                                   JOIN roles r ON r.id = g.role_id AND r.code IN ('MANAGER','CREATIVE_LEAD')
                                   JOIN users u ON u.id = g.user_id AND u.status = 'active' AND u.deleted_at IS NULL
                                   JOIN divisions d ON d.id = g.scope_id
                                  WHERE g.tenant_id = ? AND g.scope_type = 'division' AND g.revoked_at IS NULL
                                    AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3)) ORDER BY g.user_id, d.name`, [tn.id]);
    const by = new Map();
    for (const p of people) { if (!by.has(p.uid)) by.set(p.uid, []); by.get(p.uid).push(p); }
    for (const [uid, list] of by) {
      const lines = []; let total = 0;
      for (const p of list) {
        const c = D.get(Number(p.dv)); if (!c) continue;
        const parts = [[c.requests, 'new request'], [c.review, 'to review'], [c.changes, 'change to accept / assign'], [c.unassigned, 'task without an artist'],
          [c.due_today, 'due today'], [c.overdue, 'overdue']].filter(([n]) => n > 0);
        if (!parts.length) continue;
        total += c.requests + c.review + c.changes + c.unassigned;
        lines.push(`${p.division}: ${parts.map(([n, w]) => (/^(to |due|overdue)/.test(w) ? `${n} ${w}` : plural(n, w))).join(' · ')}`);
      }
      if (!lines.length) continue;
      await st.send('digest', { tenantId: tn.id, userIds: [uid], eventCode: 'DIGEST.DAILY', entityType: 'reminder', entityId: uid, version: `digest-${today}`,
        linkPath: '/', title: `Your team today: ${total ? plural(total, 'item') + ' waiting for you' : 'deadlines to watch'}`, body: [...lines, 'Open D-Map to act on them.'].join('\n') });
    }
    // item 105 (T2, C12): the Creative Head gets one message a day with the late work of every vertical, nothing when all is on time
    const headIds = await notify.heads(tn.id);
    const lateDivs = headIds.length ? (await select("SELECT id, name FROM divisions WHERE tenant_id = ? ORDER BY name", [tn.id]))
      .map((d) => ({ name: d.name, n: (D.get(Number(d.id)) || {}).overdue || 0 })).filter((d) => d.n > 0) : [];
    const lateAll = lateDivs.reduce((a, d) => a + d.n, 0);
    if (lateAll) {
      for (const uid of headIds) {
        await st.send('head_late', { tenantId: tn.id, userIds: [uid], eventCode: 'DIGEST.DAILY', entityType: 'reminder', entityId: uid, version: `late-${today}`,
          linkPath: '/tasks', title: `Late work: ${plural(lateAll, 'task')} in ${plural(lateDivs.length, 'vertical')}`, body: [...lateDivs.map((d) => `${d.name}: ${d.n} late`), 'Open D-Map to see them.'].join('\n') });
      }
    }
  }
  return st.result({ today });
}

// ---- item 82: step SLA. A step waits longer than its limit -> the next level is told -------------------
// The limit depends on "How planned" (the project's priority), counted in working days (Sat, Sun, holidays skipped):
//   Delayed / Rushed (critical / high) 1 day, Well-timed (medium) 2 days, Visionary (low) 3 days  (tenant_settings sla.limit_days).
// Level 1 (limit passed): the next level. Level 2 (twice the limit): the Super Admin(s) too (sla.escalate_admin, default on).
//   new request not accepted by the manager      -> Creative Leads of the team
//   artist has not accepted the task             -> the task's manager(s)
//   manager has not reviewed the work            -> Creative Leads of the team
//   manager has not taken the PMT's changes      -> Creative Leads of the team
// One alert per step and level a day (dedupe), every one logged (notifications + SLA.BREACHED mail). PMT never gets these.
const SLA_DEFAULT = { critical: 1, high: 1, medium: 2, low: 3 };
async function adminsOf(tenantId) {
  const rows = await select(`SELECT DISTINCT g.user_id FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code IN ('TENANT_ADMIN','PLATFORM_ADMIN')
                              JOIN users u ON u.id = g.user_id AND u.status = 'active' AND u.deleted_at IS NULL
                              WHERE u.tenant_id = ? AND g.revoked_at IS NULL AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`, [tenantId]);
  return rows.map((r) => Number(r.user_id));
}
// working days that passed since `since` (UTC datetime) until today (local), not counting the start day
function workingDaysSince(since, today, tz, hol) {
  const lt = require('../../utils/leadTime');
  let d = utcToDate(since, tz); let n = 0;
  while (d < today) { d = addDays(d, 1); if (lt.isWorkingDay(d, hol)) n += 1; }
  return n;
}
const PRIO_LABEL = { critical: 'Delayed', high: 'Rushed', medium: 'Well-timed', low: 'Visionary' };

async function slaAlerts({ job, now }) {
  const tz = TZ(job); const today = localDate(now, tz);
  const st = runner();
  for (const tn of await tenants(job)) {
    if (!on(await settings.get(tn.id, 'sla.enabled', true))) continue;
    const hol = await require('../../services/holiday.service').set(tn.id);
    if (hol.has(today)) { st.counts.skipped_holiday = 1; continue; }
    let custom = await settings.get(tn.id, 'sla.limit_days', null);
    if (typeof custom === 'string') { try { custom = JSON.parse(custom); } catch (_) { custom = null; } }
    const limits = { ...SLA_DEFAULT, ...(custom && typeof custom === 'object' ? custom : {}) };
    const withAdmin = on(await settings.get(tn.id, 'sla.escalate_admin', true));
    const admins = withAdmin ? await adminsOf(tn.id) : [];
    const limitOf = (p) => num(limits[p] !== undefined ? limits[p] : limits.medium, 2, 1);

    const skip = await skipOld(tn.id);
    // every waiting step: what, since when, the project's priority, who is next
    const steps = [];
    const reqs = await select(`SELECT wr.id AS wr_id, wr.tenant_id, wr.requester_user_id, wr.handling_division_id AS wr_div, wr.request_no, wr.title AS project, wr.priority,
                                      COALESCE(wr.requested_at, wr.created_at) AS since
                                 FROM work_requests wr WHERE wr.tenant_id = ? AND wr.status = 'REQUESTED' AND wr.deleted_at IS NULL ${skip ? `AND ${touched('work_request', 'wr.id')}` : ''} LIMIT 2000`, [tn.id]);
    for (const r of reqs) steps.push({ step: 'request_accept', r, task: null, what: `New request ${r.request_no} ${r.project} is not accepted by the manager`,
      next: async () => leadsOf(tn.id, r.wr_div), entityType: 'work_request', entityId: r.wr_id, link: `/work-requests/${r.wr_id}` });
    const tks = await select(`SELECT ${TASK_COLS}, wr.priority, ta.assignee_user_id, ta.assigned_at,
                                     (SELECT MAX(sh.occurred_at) FROM status_history sh WHERE sh.entity_type = 'task' AND sh.entity_id = tk.id) AS changed_at
                                FROM tasks tk JOIN work_requests wr ON wr.id = tk.work_request_id
                                LEFT JOIN task_assignments ta ON ta.task_id = tk.id AND ta.status = 'PENDING'
                               WHERE tk.tenant_id = ? AND tk.status IN ('ASSIGNED','MANAGER_REVIEW','CHANGES_REQUESTED')
                                 AND tk.deleted_at IS NULL AND wr.deleted_at IS NULL AND ${LIVE_WR} ${skip ? `AND ${touched('task', 'tk.id')}` : ''} LIMIT 3000`, [tn.id]);
    for (const r of tks) {
      const task = taskOf(r);
      if (r.status === 'ASSIGNED') {
        if (!r.assigned_at) continue;
        steps.push({ step: 'artist_accept', r: { ...r, since: r.assigned_at }, task, what: `${r.task_no} ${r.title} is not accepted by the artist`,
          next: async () => (await notify.recipients('manager', { workRequest: wrOf(r), task })).filter((u) => u !== Number(r.assignee_user_id)),
          entityType: 'task', entityId: r.id, link: `/tasks/${r.id}` });
      } else {
        const review = r.status === 'MANAGER_REVIEW';
        steps.push({ step: review ? 'manager_review' : 'change_accept', r: { ...r, since: r.changed_at }, task,
          what: review ? `${r.task_no} ${r.title} is waiting for the manager's review` : `The PMT's changes on ${r.task_no} ${r.title} are not taken by the manager`,
          next: async () => leadsOf(tn.id, r.handling_division_id || r.wr_div), entityType: 'task', entityId: r.id, link: `/tasks/${r.id}` });
      }
    }

    for (const s of steps) {
      if (!s.r.since) continue;
      const prio = s.r.priority || 'medium'; const limit = limitOf(prio);
      const waited = workingDaysSince(s.r.since, today, tz, hol);
      if (waited < limit) continue;
      const level = waited >= 2 * limit ? 2 : 1;
      const users = [...new Set([...(await s.next()), ...(level === 2 ? admins : [])])];
      st.counts[`${s.step}_late`] = (st.counts[`${s.step}_late`] || 0) + 1;
      await st.send(`sla_${s.step}_l${level}`, { tenantId: tn.id, userIds: users, eventCode: 'SLA.BREACHED', entityType: s.entityType, entityId: s.entityId,
        version: `${today}:${s.step}:L${level}`, workRequest: wrOf(s.r), task: s.task, linkPath: s.link,
        title: `Late: ${s.what} for ${plural(waited, 'working day')} (limit ${plural(limit, 'day')}, ${PRIO_LABEL[prio] || prio})${level === 2 ? ' · second alert' : ''}`.slice(0, 255),
        body: `${s.what}.\nWaiting since ${shortDate(utcToDate(s.r.since, tz))}: ${plural(waited, 'working day')}. The limit for a ${PRIO_LABEL[prio] || prio} request is ${plural(limit, 'working day')}.\nPlease follow up.`,
        payload: { sla: { step: s.step, waited_days: waited, limit_days: limit, level, priority: prio } } });
    }
  }
  return st.result({ today });
}

// ---- item 179 (user 2026-12-24): monthly summary on the 1st (09:00 IST) ------------------------------------------
// Last month (India dates): projects asked / completed, tasks + changes done, on time / late (done rounds with a deadline),
// top brands, client feedback (average of the 3 star ratings). Super Admin: the whole company + one line per division;
// each Manager: their own division(s). A division with nothing in the month is left out; nothing at all = no email.
// Switch off: tenant_settings notify.monthly_summary_enabled = false or the job. Once per person per month (dedupe).
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function lastMonth(today) {
  const y = Number(today.slice(0, 4)); const m = Number(today.slice(5, 7));
  const py = m === 1 ? y - 1 : y; const pm = m === 1 ? 12 : m - 1;
  const from = `${py}-${String(pm).padStart(2, '0')}-01`;
  const to = new Date(Date.UTC(py, pm, 0)).toISOString().slice(0, 10);
  return { from, to, label: `${MONTHS[pm - 1]} ${py}`, key: from.slice(0, 7) };
}
async function monthFacts(tenantId, from, to) {
  const IST = (c) => `DATE(${c} + INTERVAL 330 MINUTE)`;
  const [asked, done, rounds, brands, fb] = await Promise.all([
    select(`SELECT handling_division_id AS dv, COUNT(*) AS n FROM work_requests WHERE tenant_id = ? AND deleted_at IS NULL AND status <> 'DRAFT'
             AND ${IST('COALESCE(requested_at, created_at)')} BETWEEN ? AND ? GROUP BY handling_division_id`, [tenantId, from, to]),
    select(`SELECT handling_division_id AS dv, COUNT(*) AS n FROM work_requests WHERE tenant_id = ? AND deleted_at IS NULL AND status = 'COMPLETED'
             AND completed_at IS NOT NULL AND ${IST('completed_at')} BETWEEN ? AND ? GROUP BY handling_division_id`, [tenantId, from, to]),
    select(`SELECT x.dv, SUM(x.rev = 1) AS tasks, SUM(x.rev > 1) AS changes, SUM(x.dl IS NOT NULL AND x.ed <= x.dl) AS on_time, SUM(x.dl IS NOT NULL AND x.ed > x.dl) AS late
              FROM (SELECT t.handling_division_id AS dv, r.revision_no AS rev, COALESCE(r.end_date, IF(r.revision_no = 1, t.end_date, NULL)) AS ed,
                           COALESCE(r.deadline, IF(r.revision_no = 1, t.deadline, NULL)) AS dl
                      FROM task_revisions r JOIN tasks t ON t.id = r.task_id AND t.deleted_at IS NULL
                      JOIN work_requests w ON w.id = t.work_request_id AND w.deleted_at IS NULL
                     WHERE r.tenant_id = ? AND r.status <> 'cancelled' AND NOT (r.revision_no = 1 AND t.status = 'CANCELLED')) x
             WHERE x.ed BETWEEN ? AND ? GROUP BY x.dv`, [tenantId, from, to]),
    select(`SELECT t.handling_division_id AS dv, MIN(TRIM(w.brand)) AS brand, COUNT(*) AS n
              FROM task_revisions r JOIN tasks t ON t.id = r.task_id AND t.deleted_at IS NULL
              JOIN work_requests w ON w.id = t.work_request_id AND w.deleted_at IS NULL
             WHERE r.tenant_id = ? AND r.status <> 'cancelled' AND NOT (r.revision_no = 1 AND t.status = 'CANCELLED') AND w.brand IS NOT NULL AND TRIM(w.brand) <> ''
               AND COALESCE(r.end_date, IF(r.revision_no = 1, t.end_date, NULL)) BETWEEN ? AND ?
             GROUP BY t.handling_division_id, TRIM(w.brand)`, [tenantId, from, to]),
    select(`SELECT w.handling_division_id AS dv, COUNT(*) AS n, SUM((f.rating_functionality + f.rating_timeliness + f.rating_communication) / 3) AS stars
              FROM task_feedback f JOIN work_requests w ON w.id = f.work_request_id AND w.deleted_at IS NULL
             WHERE w.tenant_id = ? AND ${IST('f.created_at')} BETWEEN ? AND ? GROUP BY w.handling_division_id`, [tenantId, from, to]),
  ]);
  const D = new Map();
  const get = (dv) => { const k = Number(dv) || 0; if (!D.has(k)) D.set(k, { asked: 0, completed: 0, tasks: 0, changes: 0, on_time: 0, late: 0, brands: new Map(), fb: 0, stars: 0 }); return D.get(k); };
  asked.forEach((r) => { get(r.dv).asked = Number(r.n); });
  done.forEach((r) => { get(r.dv).completed = Number(r.n); });
  rounds.forEach((r) => Object.assign(get(r.dv), { tasks: Number(r.tasks) || 0, changes: Number(r.changes) || 0, on_time: Number(r.on_time) || 0, late: Number(r.late) || 0 }));
  brands.forEach((r) => { const b = get(r.dv).brands; const k = String(r.brand).toLowerCase(); const was = b.get(k) || { name: r.brand, n: 0 }; was.n += Number(r.n); b.set(k, was); });
  fb.forEach((r) => Object.assign(get(r.dv), { fb: Number(r.n), stars: Number(r.stars) || 0 }));
  return D;
}
function sumFacts(list) {
  const t = { asked: 0, completed: 0, tasks: 0, changes: 0, on_time: 0, late: 0, brands: new Map(), fb: 0, stars: 0 };
  for (const f of list) {
    ['asked', 'completed', 'tasks', 'changes', 'on_time', 'late', 'fb', 'stars'].forEach((k) => { t[k] += f[k]; });
    f.brands.forEach((v, k) => { const was = t.brands.get(k) || { name: v.name, n: 0 }; was.n += v.n; t.brands.set(k, was); });
  }
  return t;
}
const anyWork = (f) => f.asked + f.completed + f.tasks + f.changes + f.fb > 0;
function factLines(f) {
  const pct = f.on_time + f.late ? Math.round((f.on_time / (f.on_time + f.late)) * 100) : null;
  const top = [...f.brands.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)).slice(0, 5);
  return [
    `Projects: ${f.asked} asked · ${f.completed} completed`,
    `Work done: ${plural(f.tasks, 'task')} · ${plural(f.changes, 'change')}`,
    pct === null ? 'On time: no deadlines in the done work' : `On time: ${pct}% (${f.on_time} on time · ${f.late} late)`,
    top.length ? `Top brands: ${top.map((b) => `${b.name} (${b.n})`).join(', ')}` : null,
    f.fb ? `Client feedback: ${(f.stars / f.fb).toFixed(1)} of 5 stars from ${plural(f.fb, 'feedback')}` : 'Client feedback: none this month',
  ].filter(Boolean);
}
async function monthlySummary({ job, now }) {
  const tz = TZ(job); const today = localDate(now, tz); const M = lastMonth(today);
  const st = runner();
  for (const tn of await tenants(job)) {
    if (!on(await settings.get(tn.id, 'notify.monthly_summary_enabled', true))) continue;
    const D = await monthFacts(tn.id, M.from, M.to);
    const divs = await select('SELECT id, name FROM divisions WHERE tenant_id = ? ORDER BY name', [tn.id]);
    const name = (dv) => (divs.find((d) => Number(d.id) === Number(dv)) || {}).name || 'No division';
    const active = `g.revoked_at IS NULL AND g.valid_from <= UTC_TIMESTAMP(3) AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`;
    // Super Admin: everything
    const admins = (await select(`SELECT DISTINCT g.user_id AS uid FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code IN ('TENANT_ADMIN','PLATFORM_ADMIN')
                                    JOIN users u ON u.id = g.user_id AND u.status = 'active' AND u.deleted_at IS NULL
                                   WHERE g.tenant_id = ? AND ${active}`, [tn.id])).map((r) => Number(r.uid));
    const all = sumFacts([...D.values()]);
    if (anyWork(all) && admins.length) {
      const perDiv = [...D.entries()].filter(([, f]) => anyWork(f)).sort((a, b) => name(a[0]).localeCompare(name(b[0])))
        .map(([dv, f]) => `${name(dv)}: ${f.asked} asked · ${f.completed} completed · ${f.tasks + f.changes} done${f.on_time + f.late ? ` · ${Math.round((f.on_time / (f.on_time + f.late)) * 100)}% on time` : ''}`);
      for (const uid of admins) {
        await st.send('admin', { tenantId: tn.id, userIds: [uid], eventCode: 'DIGEST.MONTHLY', entityType: 'reminder', entityId: uid, version: `monthly-${M.key}`,
          linkPath: '/', title: `D-Map in ${M.label}: ${plural(all.tasks + all.changes, 'piece')} of work done`,
          body: [`Whole company, ${M.label}:`, ...factLines(all), '', 'By division:', ...perDiv, 'Details: Dashboard > Reports > Brand report and Change reasons.'].join('\n') });
      }
    }
    // each Manager: their own division(s)
    const mgrs = await select(`SELECT DISTINCT g.user_id AS uid, g.scope_id AS dv FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'MANAGER'
                                 JOIN users u ON u.id = g.user_id AND u.status = 'active' AND u.deleted_at IS NULL
                                WHERE g.tenant_id = ? AND g.scope_type = 'division' AND ${active} ORDER BY g.user_id`, [tn.id]);
    const by = new Map();
    mgrs.forEach((m) => { if (!by.has(m.uid)) by.set(m.uid, []); by.get(m.uid).push(Number(m.dv)); });
    for (const [uid, dvs] of by) {
      if (admins.includes(Number(uid))) continue; // already has the whole company
      const parts = dvs.map((dv) => [dv, D.get(dv)]).filter(([, f]) => f && anyWork(f));
      if (!parts.length) continue;
      const lines = parts.flatMap(([dv, f]) => [`${name(dv)}:`, ...factLines(f), '']);
      const tot = sumFacts(parts.map(([, f]) => f));
      await st.send('manager', { tenantId: tn.id, userIds: [Number(uid)], eventCode: 'DIGEST.MONTHLY', entityType: 'reminder', entityId: Number(uid), version: `monthly-${M.key}`,
        linkPath: '/team', title: `Your team in ${M.label}: ${plural(tot.tasks + tot.changes, 'piece')} of work done`,
        body: [...lines, 'Details: Dashboard > Reports > Brand report and Change reasons.'].join('\n') });
    }
  }
  return st.result({ month: M.key });
}

module.exports = { pmtReviewReminder, deadlineAlerts, pendingReminders, holdCheck, artistOverdueWeekly, dailyDigest, slaAlerts, monthlySummary, lastMonth };
