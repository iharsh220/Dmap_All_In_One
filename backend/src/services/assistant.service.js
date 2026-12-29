'use strict';
/*
 * Item 214 (user 2026-12-29): the D-Map helper (chat bot in the bottom right corner).
 * Rule-based (no AI, nothing leaves D-Map): it reads the question, finds what it is about and answers with the
 * person's own data, by the SAME visibility rules as the lists (task list, team, project scope). A PMT never
 * sees artist names (task list rule). Nothing is changed: every answer only reads. The helper speaks English.
 *   GET  /assistant/hello  -> the welcome card for the person's role: a line, 4 numbers, the top work, quick buttons
 *   POST /assistant/ask    -> { q } (typed text or a quick button) -> { intent, text, stats, cards, chips, link, action }
 * Per role (user 2026-12-29, "creative user ko uske hisab se, creative lead / manager ko unke hisab se, PMT ko unke hisab se"):
 *   artist  (creative team)          own work only: to start, sent back to fix, overdue, due, my projects, done this month
 *   manager (Manager, Creative Lead, Creative Head, admin): requests to accept, work to review, not assigned, team overdue,
 *           my team, who is on leave, best projects, my own tasks
 *   pmt     (requester)              to approve, my projects, overdue projects, need more details, project status
 *   A question meant for another role gets a short "this is for …" answer and the person's own buttons.
 * Understands many ways to ask (and small typing mistakes): today's work, overdue, due today / soon, to start, sent back,
 * approvals / review, not assigned, requests, my tasks, my projects, done this month, team, leave, holidays, best projects,
 * my manager, my profile, who to contact, notifications, pinned, what's new, a WR- / TK- / TSK- / CR- number, "how do I …",
 * "report an issue", else a search by project / task name.
 * Best projects (user 2026-12-29): projects with tasks completed in the last 90 days, scored on 4 equal parts (25% each):
 *   on time (completed on or before the deadline, the Dashboard rule), fewest changes, most work (work count),
 *   fastest requester (PMT) approval after the manager approval.
 * Logged: every hello / question = DATA.REPORT_VIEWED (resource 'assistant'), with the intent, the question (first
 * 200 characters) and how many rows were shown.
 */
const { select, one } = require('../utils/db');
const { E } = require('../utils/errors');
const rbac = require('./rbac.service');
const audit = require('./audit.service');
const PH = require('../utils/phase');

const MAX_Q = 300;
const ADMIN = ['PLATFORM_ADMIN', 'TENANT_ADMIN'];
const MANAGER = ['MANAGER', 'CREATIVE_LEAD', 'CREATIVE_HEAD'];
const CLOSED_WR = "('COMPLETED','REJECTED','CANCELLED')";
const BEST_DAYS = 90;
const day = (v) => (v ? (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10) : null);
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const plural = (n, one1, many) => `${n} ${n === 1 ? one1 : many}`;
const nice = (d) => { const x = day(d); if (!x) return null; const [y, m, dd] = x.split('-'); return `${Number(dd)} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1]} ${y}`; };
const first = (user) => String(user.name || '').trim().split(/\s+/)[0] || 'there';

// the role group: admin + manager + lead + head = 'manager' (team view), else artist / pmt
async function kindOf(user) {
  if (user._botKind) return user._botKind;
  const codes = (await select(`SELECT DISTINCT r.code FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
      WHERE g.user_id = ? AND g.revoked_at IS NULL AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`, [user.id])).map((r) => r.code);
  user._botAdmin = codes.some((c) => ADMIN.includes(c));
  user._botKind = user._botAdmin || codes.some((c) => MANAGER.includes(c)) ? 'manager' : codes.includes('ARTIST') ? 'artist' : codes.includes('PMT') ? 'pmt' : 'artist';
  return user._botKind;
}

// the person's permissions, the same list as /auth/me (lead cover + "a task to do" added), so the helper shows only what
// the person may really do (user 2026-12-29: "mujhe permission based bot chahiye")
async function permsOf(user) {
  if (user._botPerms) return user._botPerms;
  const roles = (await select(`SELECT DISTINCT r.code FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
      WHERE g.user_id = ? AND g.revoked_at IS NULL AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`, [user.id])).map((r) => r.code);
  let perms = (await select('SELECT DISTINCT permission_code FROM v_effective_permissions WHERE user_id = ?', [user.id])).map((p) => p.permission_code);
  if (roles.includes('CREATIVE_LEAD')) perms = await rbac.effectivePermissions(user, perms);
  if (!roles.includes('ARTIST')) perms = await rbac.assignmentPermissions(user, perms);
  user._botPerms = new Set(perms);
  user._botCanAway = (await require('./cover.service').away(user).catch(() => ({ canSet: false }))).canSet;
  return user._botPerms;
}
const hasAny = (user, list) => !list || list.some((p) => (p === 'away' ? user._botCanAway : user._botPerms.has(p)));

const taskLink = (t) => (Number(t.current_revision_no) > 1 && t.change_public_id ? `/tasks/${t.public_id}/v${t.current_revision_no}/changes/${t.change_public_id}` : `/tasks/${t.public_id || t.id}`);
function taskCard(t, today) {
  const dl = day(t.deadline);
  const when = t.overdue ? `${plural(t.days_overdue || 0, 'day', 'days')} overdue` : dl === today ? 'Due today' : dl ? `Due ${nice(dl)}` : 'No deadline yet';
  return { type: t.kind === 'change' ? 'change' : 'task', title: t.title, sub: [t.task_no, t.request_title].filter(Boolean).join(' · '),
    meta: [t.status_label || t.status, when, t.with ? `With: ${t.with}` : null].filter(Boolean).join(' · '),
    tone: t.overdue ? 'red' : dl === today ? 'amber' : '', link: taskLink(t) };
}
const wrCard = (w) => ({ type: 'project', title: w.title || w.request_no, sub: [w.request_no, w.requester_name].filter(Boolean).join(' · '),
  meta: [PH.LABEL[w.phase] || w.status_label || w.status, w.final_deadline ? `Deadline ${nice(w.final_deadline)}` : null,
    w.tasks_open !== undefined ? `${w.tasks_open} open · ${w.tasks_done} done` : null].filter(Boolean).join(' · '),
  tone: Number(w.overdue) ? 'red' : '', link: `/work-requests/${w.public_id || w.id}` });

// everything waiting for me now (the Home "Waiting for you" list), sorted: overdue, due today, soonest deadline
async function myTurn(user) {
  if (user._botTurn) return user._botTurn;
  const r = await require('./task.service').list(user, { turn: 'mine', limit: 200 });
  const today = PH.todayIndia();
  const soon = addDays(today, 2);
  const items = r.items.filter((t) => !['COMPLETED', 'CANCELLED', 'ON_HOLD'].includes(t.status));
  const rank = (t) => (t.overdue ? 0 : day(t.deadline) === today ? 1 : day(t.deadline) && day(t.deadline) <= soon ? 2 : 3);
  items.sort((a, b) => rank(a) - rank(b) || String(day(a.deadline) || '9999').localeCompare(String(day(b.deadline) || '9999')));
  const st = (...s) => items.filter((t) => s.includes(t.status));
  user._botTurn = { today, items,
    overdue: items.filter((t) => t.overdue), dueToday: items.filter((t) => !t.overdue && day(t.deadline) === today),
    dueSoon: items.filter((t) => !t.overdue && day(t.deadline) > today && day(t.deadline) <= soon),
    toStart: st('ASSIGNED', 'ARTIST_ACCEPTED'),
    sentBack: items.filter((t) => t.status === 'MANAGER_REWORK' || (t.kind === 'change' && ['ASSIGNED', 'ARTIST_ACCEPTED', 'IN_PROGRESS'].includes(t.status))),
    toReview: st('MANAGER_REVIEW'), toApprove: st('PMT_REVIEW'), notAssigned: st('UNASSIGNED', 'CHANGE_ACCEPTED'), changesToAccept: st('CHANGES_REQUESTED') };
  return user._botTurn;
}
// tasks / changes given to me now (My work "Open")
async function myOpenTasks(user) {
  const r = await require('./task.service').list(user, { assigned: 'open', limit: 50 });
  return r.items.filter((t) => !['COMPLETED', 'CANCELLED'].includes(t.status));
}
async function requestsWaiting(user) {
  const s = await require('./pin.service').summary(user).catch(() => null);
  return s ? s.myTurn.workRequests : 0;
}
async function teamOverdue(user) {
  return (await require('./task.service').list(user, { overdue: 'true', limit: 8, sort: 'newest' }));
}

// the requester's own projects (and the PMTs they are leave backup for are not counted here)
const WR_COLS = (a) => `${a}.id, ${a}.public_id, ${a}.request_no, ${a}.title, ${a}.status, ${PH.wrPhaseSql(a)} AS phase, ${PH.wrOverdueSql(a)} AS overdue,
  DATE_FORMAT(${PH.finalDeadlineSql(a)}, '%Y-%m-%d') AS final_deadline, ru.name AS requester_name,
  (SELECT COUNT(*) FROM tasks ot WHERE ot.work_request_id = ${a}.id AND ot.deleted_at IS NULL AND ot.status NOT IN ('COMPLETED','CANCELLED')) AS tasks_open,
  (SELECT COUNT(*) FROM tasks dt WHERE dt.work_request_id = ${a}.id AND dt.deleted_at IS NULL AND dt.status = 'COMPLETED') AS tasks_done`;
async function pmtProjects(user, filter = 'open', limit = 8) {
  const cond = { open: `wr.status NOT IN ${CLOSED_WR} AND wr.status <> 'DRAFT'`, overdue: `wr.status NOT IN ${CLOSED_WR} AND wr.status <> 'DRAFT' AND ${PH.wrOverdueSql('wr')}`,
    details: "wr.status = 'DEFERRED'" }[filter];
  const where = `wr.tenant_id = ? AND wr.requester_user_id = ? AND wr.deleted_at IS NULL AND ${cond}`;
  const [rows, [{ n }]] = await Promise.all([
    select(`SELECT ${WR_COLS('wr')} FROM work_requests wr LEFT JOIN users ru ON ru.id = wr.requester_user_id WHERE ${where} ORDER BY overdue DESC, wr.updated_at DESC LIMIT ?`, [user.tenantId, user.id, limit]),
    select(`SELECT COUNT(*) AS n FROM work_requests wr WHERE ${where}`, [user.tenantId, user.id])]);
  return { rows, total: Number(n) };
}

// ---------- per role: quick buttons ----------
const C = (label, q) => ({ label, q });
const CHIPS = {
  artist: [C("Today's work", 'today'), C('To start', 'to start'), C('Sent back to fix', 'sent back to fix'), C('Overdue', 'overdue'), C('Due soon', 'due soon'),
    C('My projects', 'my projects'), C('My done work', 'done this month'), C('How do I…', 'how'), C('Report an issue', 'report an issue')],
  manager: [C('Requests to accept', 'requests to accept'), C('Work to review', 'to review'), C('Not assigned yet', 'not assigned'), C('Team overdue', 'team overdue'),
    C('My team', 'my team'), C('Who is on leave', 'who is on leave'), C('Best projects', 'best projects'), C('My own tasks', 'my tasks'), C('How do I…', 'how'), C('Report an issue', 'report an issue')],
  pmt: [C('To approve', 'to approve'), C('My projects', 'my projects'), C('Overdue projects', 'overdue projects'), C('Need more details', 'need more details'),
    C('Project status', 'status'), C('How do I…', 'how'), C('Report an issue', 'report an issue')],
};
const ROLE_NAME = { artist: 'the creative team', manager: 'managers and creative leads', pmt: 'requesters (PMT)' };

async function log(intent, q, recordCount) {
  await audit.logSafe('DATA.REPORT_VIEWED', { resourceType: 'assistant', accessType: 'view', recordCount,
    filters: { intent, question: q ? String(q).slice(0, 200) : null } });
}

// ---------- welcome card ----------
async function hello(user) {
  const kind = await kindOf(user);
  await permsOf(user);
  const t = await myTurn(user);
  let line; let stats; let cards;
  if (kind === 'manager') {
    const [wr, team] = await Promise.all([requestsWaiting(user), teamOverdue(user)]);
    const bits = [wr ? plural(wr, 'new request to accept', 'new requests to accept') : null, t.toReview.length ? plural(t.toReview.length, 'piece of work to review', 'pieces of work to review') : null,
      t.notAssigned.length ? plural(t.notAssigned.length, 'task not given to anyone', 'tasks not given to anyone') : null, team.total ? `${team.total} overdue in your team` : null].filter(Boolean);
    line = bits.length ? `Today: ${bits.join(', ')}.` : 'All clear: nothing waits for you and nothing is overdue in your team. 🎉';
    stats = [{ label: 'New requests', n: wr, tone: 'violet', q: 'requests to accept' }, { label: 'To review', n: t.toReview.length, tone: 'amber', q: 'to review' },
      { label: 'Not assigned', n: t.notAssigned.length, tone: 'blue', q: 'not assigned' }, { label: 'Team overdue', n: team.total, tone: 'red', q: 'team overdue' }];
    const first4 = [...t.toReview, ...t.notAssigned, ...t.changesToAccept, ...t.items].filter((x, i, a) => a.indexOf(x) === i);
    cards = first4.slice(0, 4).map((x) => taskCard(x, t.today));
  } else if (kind === 'pmt') {
    const [open, over, details] = await Promise.all([pmtProjects(user, 'open', 1), pmtProjects(user, 'overdue', 1), pmtProjects(user, 'details', 1)]);
    const bits = [t.toApprove.length ? plural(t.toApprove.length, 'piece of work to approve', 'pieces of work to approve') : null,
      open.total ? plural(open.total, 'open project', 'open projects') : null, over.total ? plural(over.total, 'overdue project', 'overdue projects') : null,
      details.total ? plural(details.total, 'request needs more details', 'requests need more details') : null].filter(Boolean);
    line = bits.length ? `Today: ${bits.join(', ')}.` : 'Nothing is waiting for you right now. 🎉';
    stats = [{ label: 'To approve', n: t.toApprove.length, tone: 'amber', q: 'to approve' }, { label: 'Open projects', n: open.total, tone: 'violet', q: 'my projects' },
      { label: 'Overdue projects', n: over.total, tone: 'red', q: 'overdue projects' }, { label: 'Need details', n: details.total, tone: 'blue', q: 'need more details' }];
    cards = [...t.toApprove, ...t.items].filter((x, i, a) => a.indexOf(x) === i).slice(0, 4).map((x) => taskCard(x, t.today));
  } else {
    const bits = [t.toStart.length ? plural(t.toStart.length, 'task to start', 'tasks to start') : null, t.overdue.length ? `${t.overdue.length} overdue` : null,
      t.dueToday.length ? `${t.dueToday.length} due today` : null, t.sentBack.length ? `${t.sentBack.length} sent back to fix` : null].filter(Boolean);
    line = bits.length ? `Today: ${bits.join(', ')}.` : 'Nothing is waiting for you right now. 🎉';
    stats = [{ label: 'Overdue', n: t.overdue.length, tone: 'red', q: 'overdue' }, { label: 'Due today', n: t.dueToday.length, tone: 'amber', q: 'due today' },
      { label: 'To start', n: t.toStart.length, tone: 'blue', q: 'to start' }, { label: 'Sent back to fix', n: t.sentBack.length, tone: 'violet', q: 'sent back to fix' }];
    cards = t.items.slice(0, 4).map((x) => taskCard(x, t.today));
  }
  stats = stats.filter((x) => allowed(user, kind, intentOf(x.q)[0]));
  const out = { name: first(user), kind, line, stats, cards, chips: chipsOf(user, kind),
    counts: { waiting: t.items.length, overdue: t.overdue.length, dueToday: t.dueToday.length, dueSoon: t.dueSoon.length } };
  await log('hello', null, cards.length);
  return out;
}

// ---------- answers ----------
const listAnswer = (list, today, empty, text, extra = {}) => (list.length
  ? { text, cards: list.slice(0, 8).map((x) => taskCard(x, today)), ...extra } : { text: empty, ...extra });

async function aToday(user, kind) {
  const t = await myTurn(user);
  if (kind === 'pmt') return aApprove(user);
  const wr = kind === 'manager' ? await requestsWaiting(user) : 0;
  if (!t.items.length && !wr) return { text: 'Nothing is waiting for you right now. 🎉 Look at what is due soon, or enjoy the calm.', chips: [C('Due soon', 'due soon')] };
  const parts = [t.overdue.length ? `${t.overdue.length} overdue` : null, t.dueToday.length ? `${t.dueToday.length} due today` : null,
    t.dueSoon.length ? `${t.dueSoon.length} due in the next 2 days` : null, wr ? plural(wr, 'new request', 'new requests') : null].filter(Boolean);
  return { text: `${plural(t.items.length, 'item is', 'items are')} waiting for you${parts.length ? ` (${parts.join(', ')})` : ''}. Start with the top one.`,
    cards: t.items.slice(0, 8).map((x) => taskCard(x, t.today)), link: { label: 'Open Home', href: '/' } };
}

async function aOverdue(user, kind, q) {
  const today = PH.todayIndia();
  if (kind === 'pmt') {
    const p = await pmtProjects(user, 'overdue');
    const tasks = await require('./task.service').list(user, { overdue: 'true', owner: 'me', limit: 6 });
    if (!p.total && !tasks.total) return { text: 'None of your projects is overdue. 👏' };
    return { text: `${plural(p.total, 'of your projects is', 'of your projects are')} overdue${tasks.total ? `, with ${plural(tasks.total, 'overdue task', 'overdue tasks')}` : ''}.`,
      cards: [...p.rows.map(wrCard), ...tasks.items.map((x) => taskCard(x, today))].slice(0, 8), link: { label: 'All projects', href: '/projects' } };
  }
  const mine = (await myTurn(user)).overdue;
  if (kind === 'manager' && (/\bteam\b/.test(q) || !mine.length)) {
    const all = await teamOverdue(user);
    if (!all.total) return { text: 'Nothing is overdue in your team. 👏' };
    return { text: `${plural(all.total, 'task is', 'tasks are')} overdue in your team${mine.length ? ` (${mine.length} waiting for you)` : ''}. The latest first:`,
      cards: all.items.map((x) => taskCard(x, today)), link: { label: 'Open My Team', href: '/team' } };
  }
  if (!mine.length) return { text: 'Nothing of yours is overdue. 👏 Great work!', chips: [C('Due soon', 'due soon')] };
  return { text: `${plural(mine.length, 'task is', 'tasks are')} overdue with you. Please finish ${mine.length === 1 ? 'it' : 'them'} first, or ask your manager to move the deadline.`,
    cards: mine.slice(0, 8).map((x) => taskCard(x, today)) };
}

async function aDueToday(user) {
  const t = await myTurn(user);
  return listAnswer(t.dueToday, t.today, 'Nothing of yours is due today.', `${plural(t.dueToday.length, 'item is', 'items are')} due today.`, { chips: t.dueToday.length ? [] : [C('Due soon', 'due soon')] });
}
async function aSoon(user) {
  const t = await myTurn(user);
  const week = addDays(t.today, 7);
  const list = t.items.filter((x) => !x.overdue && day(x.deadline) && day(x.deadline) >= t.today && day(x.deadline) <= week);
  return listAnswer(list, t.today, 'Nothing of yours is due in the next 7 days.', `${plural(list.length, 'item is', 'items are')} due in the next 7 days (${t.dueToday.length} today).`);
}
async function aToStart(user) {
  const t = await myTurn(user);
  return listAnswer(t.toStart, t.today, 'No task is waiting to be started. 👍', `${plural(t.toStart.length, 'task is', 'tasks are')} waiting for you to start. Open one and press "Start work".`);
}
async function aSentBack(user) {
  const t = await myTurn(user);
  return listAnswer(t.sentBack, t.today, 'Nothing was sent back to you. 👍', `${plural(t.sentBack.length, 'item was', 'items were')} sent back to fix or to change. Open one to see what to change.`);
}
async function aReview(user, kind) {
  const t = await myTurn(user);
  if (kind === 'pmt') return aApprove(user);
  if (kind === 'artist') { // my sent work that waits for a check
    const mine = (await myOpenTasks(user)).filter((x) => ['MANAGER_REVIEW', 'PMT_REVIEW'].includes(x.status));
    return listAnswer(mine, t.today, 'None of your work is waiting for a check right now.', `${plural(mine.length, 'piece of your work is', 'pieces of your work are')} waiting for a check.`);
  }
  const list = [...t.toReview, ...t.changesToAccept];
  return listAnswer(list, t.today, 'No work waits for your review. ✅',
    `${plural(t.toReview.length, 'piece of work waits', 'pieces of work wait')} for your review${t.changesToAccept.length ? ` and ${plural(t.changesToAccept.length, 'change asked by a requester waits', 'changes asked by requesters wait')} for you` : ''}.`);
}
async function aApprove(user) {
  const t = await myTurn(user);
  return listAnswer(t.toApprove, t.today, 'No work waits for your approval. ✅', `${plural(t.toApprove.length, 'piece of work is', 'pieces of work are')} ready for your check. Open one to approve or ask for changes.`);
}
async function aNotAssigned(user) {
  const t = await myTurn(user);
  return listAnswer(t.notAssigned, t.today, 'Every task has someone. 👍', `${plural(t.notAssigned.length, 'task is', 'tasks are')} not given to anyone yet. Open one and press "Choose person and deadline". "My team" shows who is free.`,
    { chips: [C('My team', 'my team')] });
}
async function aRequests(user) {
  const r = await require('./workRequest.service').list(user, { turn: 'mine', limit: 8 });
  if (!r.total) return { text: 'No request waits for you. ✅' };
  return { text: `${plural(r.total, 'request waits', 'requests wait')} for you (accept, or make the tasks).`,
    cards: r.items.map((w) => ({ type: 'project', title: w.title || w.request_no, sub: [w.request_no, w.requester_name].filter(Boolean).join(' · '),
      meta: [w.status_label || w.status, w.due_date ? `Needed by ${nice(w.due_date)}` : null].filter(Boolean).join(' · '), link: `/work-requests/${w.public_id || w.id}` })),
    link: { label: 'Open requests', href: '/work-requests?view=pending' } };
}
async function aMyTasks(user) {
  const today = PH.todayIndia();
  const list = await myOpenTasks(user);
  return listAnswer(list, today, 'No task is given to you right now.', `${plural(list.length, 'task / change is', 'tasks / changes are')} given to you now.`, { link: { label: 'Open My work', href: '/my-work' } });
}
async function aNeedDetails(user) {
  const p = await pmtProjects(user, 'details');
  if (!p.total) return { text: 'No request was sent back to you for more details. 👍' };
  return { text: `${plural(p.total, 'request was', 'requests were')} sent back to you for more details. Open one, add what is asked and press "Send again".`, cards: p.rows.map(wrCard) };
}

async function aDone(user, kind) {
  const monthStart = `${PH.todayIndia().slice(0, 8)}01`;
  if (kind === 'pmt') {
    const rows = await select(`SELECT COUNT(*) AS n, COALESCE(SUM(t.quantity), 0) AS q FROM tasks t JOIN work_requests wr ON wr.id = t.work_request_id
        WHERE wr.requester_user_id = ? AND t.deleted_at IS NULL AND t.status = 'COMPLETED' AND t.completed_at >= ?`, [user.id, `${monthStart} 00:00:00`]);
    return { text: `This month ${plural(Number(rows[0].n), 'task was', 'tasks were')} completed in your projects (work count ${Number(rows[0].q)}).`, link: { label: 'My projects', href: '/projects' } };
  }
  const rows = await select(`SELECT t.id, t.public_id, t.task_no, t.title, t.quantity, t.current_revision_no, DATE_FORMAT(t.completed_at, '%Y-%m-%d') AS done_on, wr.request_no
      FROM tasks t JOIN work_requests wr ON wr.id = t.work_request_id
     WHERE t.deleted_at IS NULL AND t.status = 'COMPLETED' AND t.completed_at >= ?
       AND EXISTS (SELECT 1 FROM task_assignments a WHERE a.task_id = t.id AND a.assignee_user_id = ? AND a.status = 'COMPLETED')
     ORDER BY t.completed_at DESC LIMIT 50`, [`${monthStart} 00:00:00`, user.id]);
  if (!rows.length) return { text: 'No task of yours was completed this month yet. Keep going! 💪' };
  const work = rows.reduce((s, r) => s + Number(r.quantity || 0), 0);
  return { text: `This month you completed ${plural(rows.length, 'task', 'tasks')} (work count ${work}). 🎉`,
    cards: rows.slice(0, 6).map((r) => ({ type: 'task', title: r.title, sub: [r.task_no, r.request_no].join(' · '), meta: `Completed ${nice(r.done_on)}`, tone: 'green', link: `/tasks/${r.public_id}` })),
    link: { label: 'My work: done', href: '/my-work' } };
}

async function aTeam(user) {
  const { groups } = await require('./team.service').team(user, {});
  const creative = groups.filter((g) => g.side === 'creative');
  if (!creative.length) return { text: 'I could not find a creative team for you. Your admin adds you to a division.' };
  const lines = creative.slice(0, 6).map((g) => { const t = g.totals; return `${g.division.name}: ${plural(t.members, 'person', 'people')}, ${t.openTasks} open tasks, ${t.overdue} overdue, ${t.available} free, ${t.overloaded} overloaded${t.onLeave ? `, ${t.onLeave} on leave` : ''}`; });
  const seen = new Set();
  const people = creative.flatMap((g) => g.members.filter((m) => !m.me && !m.roles.every((r) => r === 'MANAGER'))).filter((m) => (seen.has(m.id) ? false : seen.add(m.id)));
  const busy = people.filter((m) => m.load === 'overloaded' || m.overdue).sort((a, b) => b.overdue - a.overdue || b.open_tasks - a.open_tasks).slice(0, 4);
  const free = people.filter((m) => m.load === 'available' && !m.on_leave).slice(0, 4);
  const cards = [...busy.map((m) => ({ type: 'person', title: m.name, sub: m.designation || '', meta: `${m.open_tasks} open · ${m.overdue} overdue${m.on_leave ? ' · On leave' : ''}`, tone: m.overdue ? 'red' : 'amber', link: `/team/${m.public_id}` })),
    ...free.map((m) => ({ type: 'person', title: m.name, sub: m.designation || '', meta: `Free · ${m.open_tasks} open`, tone: 'green', link: `/team/${m.public_id}` }))];
  return { text: lines.join('\n'), cards, link: { label: 'Open My Team', href: '/team' } };
}

async function aLeave(user) {
  const { groups } = await require('./team.service').team(user, {});
  const seen = new Set();
  const away = groups.flatMap((g) => g.members.filter((m) => m.on_leave || m.leave_today).map((m) => ({ ...m, division: g.division.name })))
    .filter((m) => (seen.has(m.id) ? false : seen.add(m.id)));
  if (!away.length) return { text: 'Nobody in your team is on leave today.' };
  return { text: `${plural(away.length, 'person', 'people')} in your team ${away.length === 1 ? 'is' : 'are'} away or on a different day today.`,
    cards: away.slice(0, 10).map((m) => ({ type: 'person', title: m.name, sub: m.division, meta: [m.leave_today || 'On leave', m.backup ? `Backup: ${m.backup}` : null].filter(Boolean).join(' · '),
      tone: m.on_leave ? 'amber' : '', link: `/team/${m.public_id}` })), link: { label: 'Team calendar', href: '/team' } };
}

async function aProjects(user, kind) {
  if (kind === 'pmt') {
    const p = await pmtProjects(user, 'open');
    if (!p.total) return { text: 'You have no open project right now.', link: hasAny(user, ['work_request.create']) ? { label: 'Start a new request', href: '/work-requests/new' } : null };
    const late = p.rows.filter((r) => Number(r.overdue)).length;
    return { text: `You have ${plural(p.total, 'open project', 'open projects')}${late ? ` (${late} overdue on top)` : ''}.`, cards: p.rows.map(wrCard), link: { label: 'All projects', href: '/projects' } };
  }
  const f = await rbac.scopeFilter(user, 'work_request.view', 'wr', { wrDelegated: 'wr' });
  if (f.sql === '1 = 0') return { text: 'You do not have projects in D-Map yet.' };
  const where = `wr.tenant_id = ? AND wr.deleted_at IS NULL AND wr.status NOT IN ${CLOSED_WR} AND (wr.status <> 'DRAFT' OR wr.requester_user_id = ?) AND ${f.sql}
    AND (wr.requester_user_id = ?
      OR EXISTS (SELECT 1 FROM tasks mt JOIN task_assignments ma ON ma.task_id = mt.id WHERE mt.work_request_id = wr.id AND mt.deleted_at IS NULL AND ma.assignee_user_id = ? AND ma.status IN ('PENDING','ACCEPTED'))
      OR EXISTS (SELECT 1 FROM work_request_managers mm WHERE mm.work_request_id = wr.id AND mm.manager_user_id = ? AND mm.released_at IS NULL))`;
  const p = [user.tenantId, user.id, ...f.params, user.id, user.id, user.id];
  const [rows, [{ n }]] = await Promise.all([
    select(`SELECT ${WR_COLS('wr')} FROM work_requests wr LEFT JOIN users ru ON ru.id = wr.requester_user_id WHERE ${where} ORDER BY overdue DESC, wr.updated_at DESC LIMIT 8`, p),
    select(`SELECT COUNT(*) AS n FROM work_requests wr WHERE ${where}`, p)]);
  if (!rows.length) return { text: 'No open project has you in it right now.', link: { label: 'Open Projects', href: '/projects' } };
  const late = rows.filter((r) => Number(r.overdue)).length;
  return { text: `You are in ${plural(Number(n), 'open project', 'open projects')}${late ? ` (${late} overdue on top)` : ''}.`, cards: rows.map(wrCard), link: { label: 'All projects', href: '/projects' } };
}

// best projects: 4 equal parts, each 0..1 against the other projects in the list (min-max), score 0..100
async function bestProjects(user, limit = 5) {
  const f = await rbac.scopeFilter(user, 'work_request.view', 'wr', { wrDelegated: 'wr' });
  if (f.sql === '1 = 0') return [];
  const rows = await select(`SELECT wr.id, wr.public_id, wr.request_no, wr.title,
        COUNT(*) AS done, SUM(t.deadline IS NOT NULL) AS with_dl, SUM(t.deadline IS NOT NULL AND DATE(t.completed_at) <= t.deadline) AS on_time,
        AVG(t.current_revision_no - 1) AS changes, SUM(t.quantity) AS work,
        (SELECT AVG(TIMESTAMPDIFF(MINUTE, md.decided_at, pd.decided_at)) FROM review_decisions pd
           JOIN review_decisions md ON md.submission_id = pd.submission_id AND md.stage = 'manager' AND md.decision = 'approved'
           JOIN tasks pt ON pt.id = pd.task_id
          WHERE pt.work_request_id = wr.id AND pd.stage = 'pmt' AND pd.decided_at >= md.decided_at) AS pmt_minutes
       FROM work_requests wr JOIN tasks t ON t.work_request_id = wr.id AND t.deleted_at IS NULL AND t.status = 'COMPLETED'
      WHERE wr.tenant_id = ? AND wr.deleted_at IS NULL AND wr.status NOT IN ('DRAFT','REJECTED','CANCELLED') AND ${f.sql}
        AND t.completed_at >= UTC_TIMESTAMP() - INTERVAL ${BEST_DAYS} DAY
      GROUP BY wr.id, wr.public_id, wr.request_no, wr.title ORDER BY done DESC LIMIT 200`, [user.tenantId, ...f.params]);
  if (!rows.length) return [];
  const xs = rows.map((r) => ({ ...r, onTime: Number(r.with_dl) ? Number(r.on_time) / Number(r.with_dl) : null, changes: Number(r.changes || 0),
    work: Number(r.work || 0), pmt: r.pmt_minutes === null ? null : Number(r.pmt_minutes) }));
  const range = (k) => { const v = xs.map((x) => x[k]).filter((x) => x !== null); return [Math.min(...v), Math.max(...v)]; };
  const norm = (v, [lo, hi], lowerBetter) => (v === null ? 0.5 : hi === lo ? 1 : lowerBetter ? (hi - v) / (hi - lo) : (v - lo) / (hi - lo));
  const rW = range('work'); const rC = range('changes'); const rP = xs.some((x) => x.pmt !== null) ? range('pmt') : [0, 0];
  for (const x of xs) {
    x.parts = { onTime: x.onTime === null ? 0.5 : x.onTime, changes: norm(x.changes, rC, true), work: norm(x.work, rW, false), pmt: norm(x.pmt, rP, true) };
    x.score = Math.round(25 * (x.parts.onTime + x.parts.changes + x.parts.work + x.parts.pmt));
  }
  xs.sort((a, b) => b.score - a.score || b.done - a.done);
  const hrs = (m) => (m < 60 ? `${Math.round(m)} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} day${Math.round(m / 1440) === 1 ? '' : 's'}`);
  return xs.slice(0, limit).map((x) => ({ id: Number(x.id), public_id: x.public_id, request_no: x.request_no, title: x.title, score: x.score, done: Number(x.done),
    onTimePercent: x.onTime === null ? null : Math.round(x.onTime * 100), avgChanges: Math.round(x.changes * 10) / 10, work: x.work, pmtTime: x.pmt === null ? null : hrs(x.pmt) }));
}

async function aBest(user) {
  const list = await bestProjects(user);
  if (!list.length) return { text: `No project you can see had tasks completed in the last ${BEST_DAYS} days, so there is nothing to compare yet.` };
  return { text: `Top ${list.length} projects of the last ${BEST_DAYS} days. Score out of 100: on time, few changes, most work and fast requester approval count 25% each.`,
    cards: list.map((x, i) => ({ type: 'best', rank: i + 1, title: x.title || x.request_no, sub: `${x.request_no} · Score ${x.score}/100`,
      meta: [x.onTimePercent === null ? null : `${x.onTimePercent}% on time`, x.avgChanges === 0 ? 'No changes' : `${x.avgChanges} changes per task`,
        `Work count ${x.work}`, x.pmtTime ? `Requester approved in ${x.pmtTime}` : null].filter(Boolean).join(' · '),
      tone: i === 0 ? 'gold' : '', link: `/work-requests/${x.public_id}` })) };
}

// "WR-2026-000123" / "TK-2026-000045" / "TSK-LEG-4029" / "CR-2026-000012": where is it?
async function aCode(user, code) {
  const tasks = require('./task.service');
  const today = PH.todayIndia();
  const f = await rbac.scopeFilter(user, 'work_request.view', 'wr', { wrDelegated: 'wr' });
  const wr = f.sql === '1 = 0' ? null : await one(`SELECT ${WR_COLS('wr')} FROM work_requests wr LEFT JOIN users ru ON ru.id = wr.requester_user_id
      WHERE wr.tenant_id = ? AND wr.request_no = ? AND wr.deleted_at IS NULL AND (wr.status <> 'DRAFT' OR wr.requester_user_id = ?) AND ${f.sql}`, [user.tenantId, code, user.id, ...f.params]);
  if (wr) {
    const open = await tasks.list(user, { workRequestId: wr.id, limit: 10 });
    const live = open.items.filter((t) => !['COMPLETED', 'CANCELLED'].includes(t.status));
    return { text: `${wr.request_no} is ${(PH.LABEL[wr.phase] || wr.status).toLowerCase()}${Number(wr.overdue) ? ' and overdue' : ''}. ${wr.tasks_open} open, ${wr.tasks_done} done.`,
      cards: [wrCard(wr), ...live.slice(0, 6).map((t) => taskCard(t, today))] };
  }
  // a change number (CR-…): the task it belongs to (the task list decides if the person may see it)
  const cr = code.startsWith('CR-') ? await one('SELECT t.task_no FROM change_requests c JOIN tasks t ON t.id = c.task_id WHERE c.change_no = ? AND c.tenant_id = ? AND c.deleted_at IS NULL', [code, user.tenantId]) : null;
  const taskNo = cr ? String(cr.task_no).toUpperCase() : code;
  const found = (await tasks.list(user, { q: taskNo, limit: 5 })).items.filter((t) => String(t.task_no).toUpperCase() === taskNo);
  if (found.length) {
    const t = found[0];
    return { text: `${cr ? `${code} is a change on ${t.task_no}. It` : t.task_no} is "${t.status_label || t.status}"${t.with ? `, with ${t.with}` : ''}${t.overdue ? `, ${plural(t.days_overdue, 'day', 'days')} overdue` : ''}.`, cards: [taskCard(t, today)] };
  }
  return { text: `I could not find ${code}, or you cannot open it. Check the number, or search it at the top.` };
}

// free text: search tasks and projects by name / number (filler words removed)
const FILLER = new Set(['what', 'whats', 'where', 'which', 'who', 'is', 'are', 'the', 'a', 'an', 'of', 'for', 'my', 'me', 'i', 'show', 'tell', 'find', 'status', 'about', 'please',
  'project', 'projects', 'task', 'tasks', 'can', 'you', 'give', 'details', 'detail', 'info', 'on', 'in', 'to', 'and', 'with', 'deadline', 'when', 'kya', 'hai', 'ka', 'ki', 'ke', 'kahan', 'kaha']);
async function aSearch(user, q) {
  const tasks = require('./task.service');
  const today = PH.todayIndia();
  const words = q.toLowerCase().replace(/[^\p{L}\p{N}\s\-_&]/gu, ' ').split(/\s+/).filter((w) => w && !FILLER.has(w));
  const term = words.join(' ').slice(0, 80);
  if (term.length < 3) return null;
  const f = await rbac.scopeFilter(user, 'work_request.view', 'wr', { wrDelegated: 'wr' });
  const like = `%${term.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const [t, w] = await Promise.all([tasks.list(user, { q: term, limit: 4 }),
    f.sql === '1 = 0' ? [] : select(`SELECT ${WR_COLS('wr')} FROM work_requests wr LEFT JOIN users ru ON ru.id = wr.requester_user_id
      WHERE wr.tenant_id = ? AND wr.deleted_at IS NULL AND (wr.status <> 'DRAFT' OR wr.requester_user_id = ?) AND ${f.sql}
        AND (wr.title LIKE ? OR wr.request_no LIKE ? OR wr.brand LIKE ?) ORDER BY wr.updated_at DESC LIMIT 3`, [user.tenantId, user.id, ...f.params, like, like, like])]);
  if (!t.items.length && !w.length) return null;
  return { text: `This is what I found for "${term}":`, cards: [...w.map(wrCard), ...t.items.map((x) => taskCard(x, today))] };
}

// ---------- about me / help ----------
async function aMyManager(user, kind) {
  const p = await require('./team.service').profile(user);
  if (!p.managers.length) return { text: kind === 'manager' ? 'You are a manager of your team. Your head of department is not set in D-Map.' : 'I could not find a manager for you. Your admin sets the teams.' };
  return { text: `Your ${p.managers.length === 1 ? 'manager is' : 'managers are'}:`, cards: p.managers.map((m) => ({ type: 'person', title: m.name, sub: m.division, meta: m.on_leave ? 'On leave today' : 'Available today', tone: m.on_leave ? 'amber' : 'green' })) };
}
async function aProfile(user) {
  const p = await require('./team.service').profile(user);
  const roles = [...new Set(p.roles.map((r) => r.role_name || r.role))].join(', ');
  const divs = [...new Set(p.divisions.map((d) => d.name))].join(', ');
  return { text: [`You are ${p.name}${p.designation ? `, ${p.designation}` : ''}.`, roles ? `Role: ${roles}.` : null, divs ? `Team: ${divs}.` : null, p.department ? `Department: ${p.department}.` : null].filter(Boolean).join('\n'),
    link: { label: 'Open Profile', href: '/profile' } };
}
async function aContacts(user) {
  const c = await require('./helpContacts.service').get(user);
  return { text: c.contacts.length ? `For a D-Map problem, contact: ${c.contacts.map((x) => x.name).join(', ')}. Or report it with a screenshot.` : 'Report the problem with a screenshot and the support team will help you.',
    action: 'help-contacts', chips: [C('Report an issue', 'report an issue')] };
}
async function aHolidays(user) {
  const today = PH.todayIndia();
  const rows = await select(`SELECT DATE_FORMAT(holiday_date, '%Y-%m-%d') AS date, name FROM holidays WHERE tenant_id = ? AND kind = 'regional' AND holiday_date >= ? ORDER BY holiday_date LIMIT 5`, [user.tenantId, today]);
  if (!rows.length) return { text: 'No upcoming holiday is in D-Map yet.' };
  return { text: `Next ${plural(rows.length, 'holiday', 'holidays')}:\n${rows.map((r) => `• ${nice(r.date)}: ${r.name}`).join('\n')}` };
}
async function aNotifications(user) {
  const s = await require('./pin.service').summary(user);
  return { text: `You have ${plural(s.unreadNotifications, 'unread notification', 'unread notifications')}${s.unreadComments ? ` and ${plural(s.unreadComments, 'unread comment', 'unread comments')}` : ''}. Tap the bell at the top to see them.`,
    link: s.unreadComments ? { label: 'Open comments', href: '/profile#comments' } : null };
}
async function aPinned(user) {
  const p = await require('./pin.service').list(user);
  const today = PH.todayIndia();
  const n = p.workRequests.length + p.tasks.length;
  if (!n) return { text: 'You have not pinned anything. Tap the pin on a project or task to keep it close.' };
  return { text: `You pinned ${plural(n, 'item', 'items')}.`, cards: [...p.workRequests.slice(0, 4).map((w) => wrCard({ ...w, final_deadline: w.due_date })),
    ...p.tasks.slice(0, 4).map((t) => taskCard({ ...t, request_title: t.request_no }, today))], link: { label: 'Open pinned', href: '/projects?tab=pinned' } };
}

// how do I ...? (fixed answers with the real button names; `for` = who does it)
const ALL = ['artist', 'manager', 'pmt'];
const HOWTO = [
  { k: /(new request|new project|raise|create (a )?request)/, for: ['pmt', 'manager'], perm: ['work_request.create', 'work_request.accept'], t: 'Start a new request', a: 'Press "New request" (or "New project") at the top of the menu, fill in the form and send it.', link: '/work-requests/new' },
  { k: /(password|login|log in|sign in)/, for: ALL, t: 'Change your password', a: 'Profile > Change password. Signed-in devices are under Profile > My devices.', link: '/profile#password' },
  { k: /(start)/, for: ['artist', 'manager'], perm: ['task.start'], t: 'Start a task', a: 'Open the task (Home > Waiting for you), press "Accept" if asked, then "Start work". Tasks do not start by themselves.', link: '/' },
  { k: /(submit|upload|output|send (my )?work|deliver)/, for: ['artist', 'manager'], perm: ['task.submit'], t: 'Submit your work', a: 'Open the task and press "Send work to the manager" with your files or link and a short note. Your manager checks it next.', link: '/my-work' },
  { k: /(assign|give|allot|allocate)/, for: ['manager'], perm: ['task.assign'], t: 'Give a task to someone', a: 'Open the task and press "Choose person and deadline" (or "Give to someone else"). My Team shows who is free.', link: '/team' },
  { k: /(approve|accept work|sign off)/, for: ['pmt', 'manager'], perm: ['review.pmt_decide', 'review.manager_decide'], t: 'Approve work', a: 'Open the work that waits for your check and press "Approve" (managers: "Approve & send to requester").', link: '/' },
  { k: /(change|revision|feedback|correction)/, for: ['pmt'], perm: ['review.pmt_decide'], t: 'Ask for changes', a: 'When the work comes to you for a check, open it, press "Ask for changes" and write what to change.', link: '/' },
  { k: /(hold|pause|stop)/, for: ['manager', 'pmt'], perm: ['task.hold'], t: 'Put work on hold', a: 'Open the task and press "Put on hold" with the reason. Later press "Start again". Work you held is on Home.', link: '/' },
  { k: /(away|leave|backup|vacation)/, for: ['manager'], perm: ['away'], t: 'Going away', a: 'On Home press "Away", pick until when, and your Creative Lead acts for you meanwhile. My Team shows who is on leave.', link: '/' },
  { k: /(notif|alert|bell|push)/, for: ALL, t: 'Notifications', a: 'The bell at the top shows them. Turn on phone / desktop alerts from the bar at the top, when it shows.', link: '/profile' },
  { k: /(report|dashboard|excel|tat|export)/, for: ['manager'], perm: ['dashboard.view'], t: 'Reports', a: 'The Dashboard (top of the menu) has the numbers and Excel; Reports has turnaround times.', link: '/admin' },
  { k: /(search|find)/, for: ALL, perm: ['search.global'], t: 'Find anything', a: 'Use the search box at the top: project number, task number, title or a person.', link: '/projects' },
  { k: /(pin)/, for: ALL, t: 'Pin a project or task', a: 'Tap the pin on a project or task. Pinned items come first in your lists and are under Projects > Pinned.', link: '/projects?tab=pinned' },
  { k: /(issue|bug|error|problem|help|contact)/, for: ALL, t: 'Get help', a: 'Support > Report an issue sends it with screenshots to the support team. Support > Help required shows who to contact.', link: '/support' },
];
function howOk(user, kind, x) { return x.for.includes(kind) && hasAny(user, x.perm); }
function aHow(q, kind, user) {
  const mine = HOWTO.filter((x) => howOk(user, kind, x));
  const hit = HOWTO.find((x) => x.k.test(q));
  if (hit && howOk(user, kind, hit)) return { text: `${hit.t}: ${hit.a}`, link: { label: 'Take me there', href: hit.link } };
  if (hit) return { text: `"${hit.t}" is not part of your access in D-Map. Here is what you can do:`, chips: mine.map((x) => C(x.t, `how ${x.t.toLowerCase()}`)) };
  return { text: 'What do you want to do? Pick one:', chips: mine.map((x) => C(x.t, `how ${x.t.toLowerCase()}`)) };
}

// ---------- understanding the question ----------
const CODE = /\b((?:WR|TSK|TK|CR)-[A-Z0-9]+(?:-[A-Z0-9]+)*)\b/i; // TK- new tasks, TSK-LEG- old D-Map tasks
// order matters: the first match wins
const RULES = [
  ['thanks', /\bthank(s| you)\b|^(thx|ty|great|awesome|cool|nice|ok(ay)?|bye|goodbye|shukriya|dhanyavad)[\s!.]*$/],
  ['done', /\bhow (much|many)\b.*\b(finish|finished|complete|completed|done|deliver|delivered)\b/],
  ['how', /(^how\b|\bhow (do|to|can|should|does)\b|\bsteps? to\b|\bwhere (do|can) i\b|\bhow\b.*\?$|\bkaise\b)/],
  ['issue', /(report (an )?issue|\bissues?\b|\bbugs?\b|\berror|not working|doesn'?t work|\bbroken\b|\bproblem|\bcrash|nahi chal)/],
  ['contacts', /\b(contact|who to call|help required|support team|helpdesk|help desk|who can help)\b/],
  ['manager_of_me', /\b(my (manager|managers|boss|lead|reporting)|who is my (manager|boss|lead)|report to)\b/],
  ['profile', /\b(my (role|roles|profile|division|department|designation|details)|who am i|about me)\b/],
  ['holidays', /\b(holidays?|public holiday|festival|off days?)\b/],
  ['notifications', /\b(notifications?|unread|bell|alerts?|messages?|comments?)\b/],
  ['pinned', /\b(pinned|pins?|favou?rites?|starred|bookmarks?)\b/],
  ['whatsnew', /\b(what'?s new|whats new|new features?|release notes?|latest update)\b/],
  ['need_details', /\b(need(s)? (more )?details|more details|sent back for details|deferred|send again)\b/],
  ['done', /\b(done|completed|finished|delivered|closed) (this month|work|tasks?)\b|\b(my done|how much (did|have) i|my completed|work done)\b/],
  ['to_start', /\b(to start|not started|yet to start|start karna|pending to start|new tasks?)\b/],
  ['sent_back', /\b(sent back|send back|rework|to fix|returned|revisions?|corrections?|changes to do|changes? asked)\b/],
  ['requests', /\b(requests? to accept|new requests?|accept requests?|incoming|requests? waiting)\b/],
  ['not_assigned', /\b(not assigned|unassigned|no one|nobody|without (a|an) (artist|person)|to assign)\b/],
  ['review', /\b(to review|reviews?|to approve|approv\w*|to check|sign ?off|pending (my )?(approval|check))\b/],
  ['best', /\b(best|top \d*|top projects?|star projects?|highest score)\b/],
  ['leave', /\b(on leave|leaves?|absent|wfh|work from home|away|off today|chh?utti)\b/],
  ['overdue', /\b(overdue|late|delayed|delay|missed|behind|past deadline|lagging)\b/],
  ['due_today', /\bdue today\b|\btoday'?s deadlines?\b/],
  ['soon', /\b(due soon|soon|tomorrow|this week|next week|upcoming|next \d+ days?|coming up|deadlines?)\b/],
  ['my_tasks', /\b(my (own )?tasks?|assigned to me|given to me|my work|my changes)\b/],
  ['team', /\b(team|teammates?|colleagues?|free|busy|workload|capacity|available|who is free|overload\w*)\b/],
  ['status', /\b(status|where is|progress|update on|kahan)\b/],
  ['projects', /\b(projects?|requests?|brands?|campaigns?)\b/],
  ['today', /\b(today|now|todo|to do|what should i do|what next|next|pending|work|tasks?|aaj|kaam)\b/],
  ['greet', /^(hi+|hello|hey|hii+|yo|namaste|good (morning|afternoon|evening)|help|start|menu)\b/],
];
// small typing mistakes: a word 1 letter off (2 for long words) from a key word
const VOCAB = { overdue: 'overdue', overdu: 'overdue', projects: 'projects', project: 'projects', team: 'team', leave: 'leave', holiday: 'holidays', holidays: 'holidays',
  review: 'review', approve: 'review', approval: 'review', assign: 'not_assigned', unassigned: 'not_assigned', today: 'today', tomorrow: 'soon', deadline: 'soon',
  best: 'best', manager: 'manager_of_me', notifications: 'notifications', notification: 'notifications', pinned: 'pinned', completed: 'done', finished: 'done',
  submit: 'how', password: 'how', request: 'requests', requests: 'requests', rework: 'sent_back', revision: 'sent_back', tasks: 'today', task: 'today',
  status: 'status', contact: 'contacts', profile: 'profile', issue: 'issue', error: 'issue', workload: 'team', available: 'team', details: 'need_details' };
function lev(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= b.length; j += 1) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
function fuzzy(q) {
  for (const w of q.split(/[^a-z]+/).filter((x) => x.length >= 4)) {
    for (const [v, intent] of Object.entries(VOCAB)) if (lev(w, v) <= (v.length >= 7 ? 2 : 1)) return intent;
  }
  return null;
}
function intentOf(q) {
  const code = q.match(CODE);
  if (code) return ['code', code[1].toUpperCase()];
  for (const [k, re] of RULES) if (re.test(q)) return [k];
  const f = fuzzy(q);
  return f ? [f, null, true] : ['search'];
}

// which role may ask what (user 2026-12-29), and the permission it needs (any of the list): else a short answer
const ONLY = { team: ['manager'], leave: ['manager'], best: ['manager'], requests: ['manager'], not_assigned: ['manager'], to_start: ['artist', 'manager'],
  sent_back: ['artist', 'manager'], need_details: ['pmt'] };
const NEED = { team: ['task.assign'], leave: ['task.assign'], best: ['task.assign'], requests: ['work_request.accept', 'task.create'], not_assigned: ['task.assign'],
  to_start: ['task.start'], sent_back: ['task.submit'], need_details: ['work_request.create'], done: null,
  review: ['review.manager_decide', 'review.pmt_decide', 'change_request.accept', 'task.submit'] };
const allowed = (user, kind, intent) => !(ONLY[intent] && !ONLY[intent].includes(kind)) && hasAny(user, NEED[intent]);
// the quick buttons of the role, without the ones the person has no permission for
const chipsOf = (user, kind) => CHIPS[kind].filter((c) => { const [i] = intentOf(c.q); return allowed(user, kind, i) && (i !== 'how' || HOWTO.some((x) => howOk(user, kind, x))); });

async function ask(user, b = {}) {
  const raw = String(b.q || '').trim();
  if (!raw) throw E.badRequest('Type a question');
  if (raw.length > MAX_Q) throw E.badRequest(`Keep the question under ${MAX_Q} letters`);
  const q = raw.toLowerCase().replace(/\s+/g, ' ');
  const kind = await kindOf(user);
  await permsOf(user);
  let [intent, arg, guessed] = intentOf(q);
  if (kind === 'pmt' && intent === 'sent_back') intent = 'need_details'; // a requester's "sent back" = their request came back for details
  let out;
  if (ONLY[intent] && !ONLY[intent].includes(kind)) {
    out = { text: `That is for ${ONLY[intent].map((k) => ROLE_NAME[k]).join(' and ')}. Here is what I can show you:`, chips: chipsOf(user, kind) };
  } else if (!allowed(user, kind, intent)) {
    out = { text: 'You do not have access to that in D-Map. Here is what I can show you:', chips: chipsOf(user, kind) };
  } else {
    switch (intent) {
      case 'code': out = await aCode(user, arg); break;
      case 'thanks': out = { text: 'Happy to help! 😊 Ask me anything about your work, any time.' }; break;
      case 'greet': out = { text: `Hi ${first(user)}! 👋 What do you want to know? Pick one or type your question.`, chips: chipsOf(user, kind) }; break;
      case 'issue': out = { text: 'Sorry about that. Send it to the support team with a screenshot. You get a ticket number and they reply to you.', action: 'report-issue', link: { label: 'My reported issues', href: '/support' } }; break;
      case 'how': out = aHow(q, kind, user); break;
      case 'contacts': out = await aContacts(user); break;
      case 'manager_of_me': out = await aMyManager(user, kind); break;
      case 'profile': out = await aProfile(user); break;
      case 'holidays': out = await aHolidays(user); break;
      case 'notifications': out = await aNotifications(user); break;
      case 'pinned': out = await aPinned(user); break;
      case 'whatsnew': out = { text: 'See what changed in D-Map, for your role.', link: { label: "Open What's new", href: '/whats-new' } }; break;
      case 'need_details': out = await aNeedDetails(user); break;
      case 'done': out = await aDone(user, kind); break;
      case 'to_start': out = await aToStart(user); break;
      case 'sent_back': out = await aSentBack(user); break;
      case 'requests': out = await aRequests(user); break;
      case 'not_assigned': out = await aNotAssigned(user); break;
      case 'review': out = await aReview(user, kind); break;
      case 'best': out = await aBest(user); break;
      case 'leave': out = await aLeave(user); break;
      case 'overdue': out = await aOverdue(user, kind, q); break;
      case 'due_today': out = await aDueToday(user); break;
      case 'soon': out = await aSoon(user); break;
      case 'my_tasks': out = kind === 'pmt' ? await aProjects(user, kind) : await aMyTasks(user); break;
      case 'team': out = await aTeam(user); break;
      case 'projects': out = await aProjects(user, kind); break;
      case 'status': out = (await aSearch(user, raw)) || { text: 'Which one? Type the project or task number, for example WR-2026-000123 or TK-2026-000045.', chips: [C('My projects', 'my projects')] }; break;
      case 'today': out = await aToday(user, kind); break;
      default: out = await aSearch(user, raw);
        if (!out) out = { text: "Sorry, I did not get that. 🤔 Try other words, a project or task number (like WR-2026-000123), or pick one of these:", chips: chipsOf(user, kind) };
    }
    if (guessed && out.text) out.text = `I think you mean "${intent.replace(/_/g, ' ')}". ${out.text}`;
  }
  const cards = out.cards || [];
  await log(intent, raw, cards.length);
  return { intent, text: out.text, stats: out.stats || [], cards, chips: out.chips || [], link: out.link || null, action: out.action || null };
}

module.exports = { hello, ask, bestProjects, intentOf };
