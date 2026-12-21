'use strict';
/*
 * Item 107 (user, 2026-12-17): ONE status for a project, a task and a change, in the words the team used before,
 * plus a second status (your turn / waiting on / overdue). The workflow states stay as they are; this only names them.
 *
 *   Acceptance pending · More details needed · Accepted · Upcoming · In progress · Under review · Completed · Cancelled · On hold
 *
 * Upcoming = accepted by the artist, start date later than today (India date). A project is Upcoming when every open
 * task of it is Upcoming, and Under review when all remaining non-held work is in review.
 * Rejected requests are "Cancelled" (reason: not accepted by the manager). A draft keeps "Draft" (only its writer sees it).
 * The same rules exist three times and must stay equal: SQL (lists), JS (Dashboard, details), browser (frontend/assets/js/core/phase.js).
 */
const PHASES = [
  { key: 'acceptance_pending', label: 'Acceptance pending' },
  { key: 'details_needed', label: 'More details needed' },
  { key: 'accepted', label: 'Accepted' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'under_review', label: 'Under review' },
  { key: 'completed', label: 'Completed' },
  { key: 'cancelled', label: 'Cancelled' },
  { key: 'on_hold', label: 'On hold' },
];
const LABEL = Object.fromEntries([...PHASES, { key: 'draft', label: 'Draft' }].map((p) => [p.key, p.label]));
const KEYS = PHASES.map((p) => p.key);
const WAITING = { pmt: 'Requester', manager: 'Manager', artist: 'Artist', none: 'Nobody' };

const TODAY_SQL = 'DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE)'; // India date
const todayIndia = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const day = (v) => (v ? (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10) : null);

// ---- tasks and changes (a change is a round of its task: the task row holds the round it is in now)
const TASK = { UNASSIGNED: 'acceptance_pending', ASSIGNED: 'acceptance_pending', CHANGES_REQUESTED: 'acceptance_pending', CHANGE_ACCEPTED: 'accepted',
  ARTIST_ACCEPTED: 'accepted', IN_PROGRESS: 'in_progress', MANAGER_REWORK: 'in_progress', MANAGER_REVIEW: 'under_review', PMT_REVIEW: 'under_review',
  COMPLETED: 'completed', CANCELLED: 'cancelled', ON_HOLD: 'on_hold' };
// item 119 (A3): a change round has its own planned start (task_revisions.start_date); callers pass it as round_start
const startOf = (t) => day(t.round_start !== undefined ? t.round_start : t.start_date);
function taskPhase(t, today = todayIndia()) {
  if (t.status === 'ARTIST_ACCEPTED' && startOf(t) && startOf(t) > today) return 'upcoming';
  return TASK[t.status] || 'in_progress';
}
// the planned start of the round the task is in now (round 1: the task's start date; a change: its own round)
const roundStartSql = (a = 't') => `IF(${a}.current_revision_no > 1, (SELECT rs.start_date FROM task_revisions rs WHERE rs.id = ${a}.current_revision_id), ${a}.start_date)`;
const taskPhaseSql = (a = 't') => `(CASE
  WHEN ${a}.status = 'ARTIST_ACCEPTED' AND ${roundStartSql(a)} IS NOT NULL AND ${roundStartSql(a)} > ${TODAY_SQL} THEN 'upcoming' -- NULL never counts
  ${Object.entries(TASK).map(([s, k]) => `WHEN ${a}.status = '${s}' THEN '${k}'`).join(' ')}
  ELSE 'in_progress' END)`;
const TASK_OPEN = "('COMPLETED','CANCELLED','ON_HOLD')";
const taskOverdue = (t, today = todayIndia()) => Boolean(day(t.deadline) && day(t.deadline) < today && !['COMPLETED', 'CANCELLED', 'ON_HOLD'].includes(t.status));
// dl = the deadline of the round the task is in now (deadline.service ROUND_SQL)
const taskOverdueSql = (a = 't', dl = `${a}.deadline`) => `(${dl} IS NOT NULL AND ${dl} < ${TODAY_SQL} AND ${a}.status NOT IN ${TASK_OPEN})`;

// ---- a change request row (change page, Dashboard "changes")
const CHANGE = { OPEN: 'acceptance_pending', ACCEPTED: 'accepted', IN_PROGRESS: 'in_progress', RESOLVED: 'completed', REJECTED: 'cancelled', CANCELLED: 'cancelled' };
// item 112 (user 2026-12-17): what a change shows. Cancelled stays cancelled. The change the task is on now
// follows the task (task on hold -> change on hold, task cancelled -> change cancelled). An older change is done.
function changePhase(c, task, today = todayIndia()) {
  if (['CANCELLED', 'REJECTED'].includes(c.status)) return 'cancelled';
  if (c.current) return taskPhase(task, today);
  return c.status === 'RESOLVED' || !CHANGE[c.status] ? 'completed' : CHANGE[c.status];
}

// ---- projects
const WR = { DRAFT: 'draft', REQUESTED: 'acceptance_pending', DEFERRED: 'details_needed', MANAGER_ACCEPTED: 'accepted', IN_PROGRESS: 'in_progress',
  ON_HOLD: 'on_hold', COMPLETED: 'completed', REJECTED: 'cancelled', CANCELLED: 'cancelled' };
// tasks = the project's tasks (any order); only open ones count
function wrPhase(wr, tasks = [], today = todayIndia()) {
  const base = WR[wr.status] || 'in_progress';
  if (!['MANAGER_ACCEPTED', 'IN_PROGRESS'].includes(wr.status)) return base;
  const open = tasks.filter((t) => !['COMPLETED', 'CANCELLED'].includes(t.status) && !t.deleted_at);
  // item 117 (user 2026-12-17, task 4099): every open task is on hold (e.g. the requester held it) -> the project is on hold too
  if (open.length && open.every((t) => t.status === 'ON_HOLD')) return 'on_hold';
  if (open.length && open.every((t) => taskPhase(t, today) === 'upcoming')) return 'upcoming';
  // All-held projects were handled above. A held task does not block review of the remaining work.
  if (wr.status === 'IN_PROGRESS' && open.length && open.every((t) => ['MANAGER_REVIEW', 'PMT_REVIEW', 'ON_HOLD'].includes(t.status))) return 'under_review';
  return base;
}
const OPEN_T = (a, x) => `FROM tasks ${x} WHERE ${x}.work_request_id = ${a}.id AND ${x}.deleted_at IS NULL AND ${x}.status NOT IN ('COMPLETED','CANCELLED')`;
const ALL_HELD = (a) => `EXISTS (SELECT 1 ${OPEN_T(a, 'px')}) AND NOT EXISTS (SELECT 1 ${OPEN_T(a, 'px')} AND px.status <> 'ON_HOLD')`;
const wrPhaseSql = (a = 'wr') => `(CASE
  WHEN ${a}.status IN ('MANAGER_ACCEPTED','IN_PROGRESS') AND ${ALL_HELD(a)} THEN 'on_hold'
  WHEN ${a}.status IN ('MANAGER_ACCEPTED','IN_PROGRESS') AND EXISTS (SELECT 1 ${OPEN_T(a, 'px')})
       AND NOT EXISTS (SELECT 1 ${OPEN_T(a, 'px')} AND NOT (px.status = 'ARTIST_ACCEPTED' AND ${roundStartSql('px')} IS NOT NULL AND ${roundStartSql('px')} > ${TODAY_SQL})) THEN 'upcoming'
  WHEN ${a}.status = 'IN_PROGRESS' AND EXISTS (SELECT 1 ${OPEN_T(a, 'px')})
       AND NOT EXISTS (SELECT 1 ${OPEN_T(a, 'px')} AND px.status NOT IN ('MANAGER_REVIEW','PMT_REVIEW','ON_HOLD')) THEN 'under_review'
  ${Object.entries(WR).map(([s, k]) => `WHEN ${a}.status = '${s}' THEN '${k}'`).join(' ')}
  ELSE 'in_progress' END)`;
const WR_SHUT = ['DRAFT', 'COMPLETED', 'REJECTED', 'CANCELLED', 'ON_HOLD'];
// item 117: a project whose open tasks are all on hold is not overdue either (tasks given = the project's tasks)
const wrOverdue = (wr, tasks = null, today = todayIndia()) => Boolean(day(wr.due_date) && day(wr.due_date) < today && !WR_SHUT.includes(wr.status)
  && !(tasks && wrPhase(wr, tasks, today) === 'on_hold'));
const wrOverdueSql = (a = 'wr') => `(${a}.due_date IS NOT NULL AND ${a}.due_date < ${TODAY_SQL} AND ${a}.status NOT IN (${WR_SHUT.map((s) => `'${s}'`).join(',')})
  AND NOT (${a}.status IN ('MANAGER_ACCEPTED','IN_PROGRESS') AND ${ALL_HELD(a)}))`;

const daysOver = (deadline, today = todayIndia()) => (day(deadline) && day(deadline) < today
  ? Math.round((new Date(`${today}T00:00:00Z`) - new Date(`${day(deadline)}T00:00:00Z`)) / 864e5) : 0);
// "acceptance_pending,on_hold" -> ['acceptance_pending','on_hold'] (unknown words are left out)
// who the next step waits for (workflow_states.waiting_on of seeder 004), for the Dashboard and Excel
const WAIT_WR = { DRAFT: 'pmt', REQUESTED: 'manager', DEFERRED: 'pmt', MANAGER_ACCEPTED: 'manager', ON_HOLD: 'manager' };
const WAIT_TASK = { UNASSIGNED: 'manager', ASSIGNED: 'artist', ARTIST_ACCEPTED: 'artist', IN_PROGRESS: 'artist', MANAGER_REVIEW: 'manager',
  MANAGER_REWORK: 'artist', PMT_REVIEW: 'pmt', CHANGES_REQUESTED: 'manager', CHANGE_ACCEPTED: 'manager' };
const waitingOf = (entity, status) => WAITING[(entity === 'work_request' ? WAIT_WR : WAIT_TASK)[status] || 'none'];
const keysOf = (v) => String(v || '').split(',').map((x) => x.trim()).filter((x) => KEYS.includes(x) || x === 'draft');

module.exports = { PHASES, LABEL, KEYS, WAITING, TODAY_SQL, todayIndia, TASK, WR, CHANGE, changePhase, taskPhase, taskPhaseSql, roundStartSql, taskOverdue, taskOverdueSql,
  wrPhase, wrPhaseSql, wrOverdue, wrOverdueSql, daysOver, keysOf, waitingOf };
