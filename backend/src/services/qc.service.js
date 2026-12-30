'use strict';
/*
 * Item 47 (user 2026-12-09): QC questions about the client after the client (PMT) approves a task.
 *   ask      inside pmt_approve (first approval only): PENDING for the CM (task manager) and the CU (artist who did it)
 *   pending  GET  /qc/pending            my unanswered forms (shown on My work)
 *   forTask  GET  /tasks/:id/qc          the questions + my form + answers (managers see both, an artist only their own)
 *   answer   POST /tasks/:id/qc {answers, comment}
 * Internal: the PMT never sees the questions or the answers. Every answer is logged (QC.ANSWERED).
 */
const { one, select, exec, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const audit = require('./audit.service');
const notify = require('./notify.service');
const rbac = require('./rbac.service');

const STARS = [1, 2, 3, 4, 5];
// question lists exactly as given by the user (2026-12-09)
const QUESTIONS = {
  cm: [
    { code: 'date_genuine', type: 'choice', text: 'Was the date they asked for genuine?', options: [
      { value: 'yes', label: 'Yes, it was used on that date' }, { value: 'partly', label: 'Partly, it moved little' },
      { value: 'no', label: 'No, it moved by a lot' }, { value: 'not_used', label: 'They did not use our output' }] },
    { code: 'one_decision_maker', type: 'choice', text: 'Was there one clear decision-maker on their side?', options: [
      { value: 'yes', label: 'Yes' }, { value: 'no', label: 'No, feedback came from several other people' }] },
    { code: 'ease', type: 'stars', text: 'Overall, how easy were they to work with? (5 is best)' },
  ],
  cu: [
    { code: 'brief_complete', type: 'stars', text: 'Was the brief complete and accurate the first time?' },
    { code: 'inputs_on_time', type: 'stars', text: 'Did copy, files and references arrive when you needed them?' },
    { code: 'feedback_clear', type: 'stars', text: 'Was their feedback clear and given in one go?' },
    { code: 'review_on_time', type: 'stars', text: 'Did they review and reply on time?' },
  ],
};
const COMMENT_LABEL = { cm: 'Comment (optional)', cu: 'Anything else? (optional)' };

// the artist who did the work: last accepted / completed assignment
async function worker(taskId, t) {
  const r = await one(`SELECT assignee_user_id FROM task_assignments WHERE task_id = ? AND status IN ('ACCEPTED','COMPLETED')
                        ORDER BY id DESC LIMIT 1`, [taskId], t);
  return r ? Number(r.assignee_user_id) : null;
}

// called inside pmt_approve (same transaction); only the first approval of a task asks
async function ask(t, { user, task, wr }) {
  const people = [['cm', task.responsible_manager_id ? Number(task.responsible_manager_id) : null], ['cu', await worker(task.id, t)]];
  const mine = new Map(); // person -> the forms newly asked
  for (const [role, uid] of people) {
    if (!uid) continue;
    const r = await exec(`INSERT IGNORE INTO qc_feedback (tenant_id, work_request_id, task_id, respondent_role, respondent_user_id)
                          VALUES (?, ?, ?, ?, ?)`, [task.tenant_id, wr.id, task.id, role, uid], t);
    if (!r.affectedRows) continue;
    if (!mine.has(uid)) mine.set(uid, []);
    mine.get(uid).push(role);
  }
  // item 219 (user 2026-12-30): a manager who also did the task gets ONE bell / mail and ONE form (both sets of questions)
  for (const [uid, roles] of mine) {
    const n = roles.reduce((s, role) => s + QUESTIONS[role].length, 0);
    await notify.toUsers(t, { tenantId: task.tenant_id, actorId: user.id, userIds: [uid], includeActor: true, eventCode: 'QC.ASKED', entityType: 'task', entityId: task.id,
      version: roles.join('+'), workRequest: wr, task, title: `QC questions: ${task.task_no} ${task.title}`.slice(0, 250),
      body: `The client approved this task. Please answer ${n} short questions about working with them (internal, the client never sees it).`,
      linkPath: `/tasks/${task.id}#qc` });
  }
  return [...mine.keys()];
}

function check(role, answers) {
  const errors = [];
  const a = answers && typeof answers === 'object' ? answers : {};
  const out = {};
  for (const q of QUESTIONS[role]) {
    const v = a[q.code];
    if (q.type === 'stars') { if (!STARS.includes(Number(v))) errors.push(`${q.code}: 1 to 5 stars`); else out[q.code] = Number(v); }
    else if (!q.options.some((o) => o.value === v)) errors.push(`${q.code}: one of ${q.options.map((o) => o.value).join(', ')}`);
    else out[q.code] = v;
  }
  if (errors.length) throw E.badRequest('Please answer every question', errors);
  return out;
}

// the creative side only (PMT: 404, the questions do not exist for them)
async function loadTask(user, id, t) {
  const task = await one(`SELECT * FROM tasks WHERE ${isNaN(id) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`, [id, user.tenantId], t);
  if (!task) throw E.notFound('Task');
  if (await rbac.hidesArtists(user, t)) throw E.notFound('Task');
  return task;
}

const parse = (j) => (j == null ? null : typeof j === 'string' ? JSON.parse(j) : j);

async function forTask(user, id) {
  const task = await loadTask(user, id);
  const rows = await select(`SELECT q.id, q.respondent_role, q.respondent_user_id, u.name AS respondent_name, q.status, q.answers, q.comment, q.asked_at, q.answered_at
                               FROM qc_feedback q JOIN users u ON u.id = q.respondent_user_id WHERE q.task_id = ? ORDER BY q.respondent_role`, [task.id]);
  // item 217 (user 2026-12-30): a manager who also did the task has two forms (manager + artist). "Mine" = the form still open
  // (manager first), else the first one; before, the manager form was always taken and the artist form never opened.
  const own = rows.filter((r) => Number(r.respondent_user_id) === Number(user.id));
  const mine = own.find((r) => r.status === 'PENDING') || own[0];
  // item 219 (user 2026-12-30): both my forms still open -> ONE form with both sets of questions
  const both = own.filter((r) => r.status === 'PENDING').length > 1;
  // a manager of the task (or anyone who may create tasks there) sees both answers; an artist only their own
  let manager = false;
  try {
    const wr = await one('SELECT * FROM work_requests WHERE id = ?', [task.work_request_id]);
    await rbac.authorize(user, 'task.create', require('./workRequest.service').taskScope(wr, task), { resourceType: 'task', resourceId: task.id });
    manager = true;
  } catch (_) { manager = false; }
  const visible = rows.filter((r) => manager || Number(r.respondent_user_id) === Number(user.id));
  if (!visible.length && !mine) throw E.notFound('QC questions');
  return {
    questions: QUESTIONS, commentLabel: COMMENT_LABEL,
    mine: mine ? { role: both ? 'both' : mine.respondent_role, status: mine.status, ...(both ? { roles: ROLES } : {}) } : null,
    items: visible.map((r) => ({ role: r.respondent_role, respondent_name: r.respondent_name, status: r.status, asked_at: r.asked_at, answered_at: r.answered_at,
      answers: parse(r.answers), comment: r.comment })),
  };
}

// item 217: which of my forms (role given = that one; else the open one, manager first)
const ROLES = Object.keys(QUESTIONS);
async function myRow(t, task, user, role, cols = '*') {
  const r = ROLES.includes(role) ? role : null;
  return one(`SELECT ${cols} FROM qc_feedback WHERE task_id = ? AND respondent_user_id = ?${r ? ' AND respondent_role = ?' : ''}
               ORDER BY status = 'PENDING' DESC, respondent_role LIMIT 1 FOR UPDATE`, [task.id, user.id, ...(r ? [r] : [])], t);
}

// one form answered: saved + logged (one QC.ANSWERED row per form, also when both were answered in one go)
async function saveAnswer(t, user, task, row, answers, comment, oneForm) {
  await exec("UPDATE qc_feedback SET status = 'ANSWERED', answers = ?, comment = ?, answered_at = UTC_TIMESTAMP(3) WHERE id = ?",
    [JSON.stringify(answers), comment, row.id], t);
  await audit.logEvent('QC.ANSWERED', { action: 'answer', actorUserId: user.id, entityType: 'task', entityId: task.id, entityLabel: task.task_no,
    workRequestId: task.work_request_id, taskId: task.id, divisionId: task.handling_division_id,
    after: { role: row.respondent_role, answers, comment: Boolean(comment), ...(oneForm ? { one_form: true } : {}) } }, t);
}

const notMine = (task) => E.forbidden('These questions are not for you.', { code: 'SECURITY.SCOPE_VIOLATION', permissionCode: 'qc.answer', resourceType: 'task', resourceId: task.id });

async function answer(user, id, body = {}) {
  return tx(async (t) => {
    const task = await loadTask(user, id, t);
    const comment = body.comment ? String(body.comment).trim().slice(0, 2000) : null;
    // item 219 (user 2026-12-30): my manager + artist forms in one go: answers = { cm: {...}, cu: {...} }
    if (body.role === 'both') {
      const rows = [];
      for (const role of ROLES) rows.push(await myRow(t, task, user, role));
      if (rows.some((r) => !r)) throw notMine(task);
      if (rows.some((r) => r.status === 'ANSWERED')) throw E.unprocessable('You already answered these questions.', 'QC_ANSWERED');
      const a = body.answers && typeof body.answers === 'object' ? body.answers : {};
      const checked = rows.map((r) => check(r.respondent_role, a[r.respondent_role])); // every question checked before anything is saved
      for (let i = 0; i < rows.length; i += 1) await saveAnswer(t, user, task, rows[i], checked[i], comment, true);
      return { status: 'ANSWERED', role: 'both', roles: ROLES };
    }
    const row = await myRow(t, task, user, body.role);
    if (!row) throw notMine(task);
    if (row.status === 'ANSWERED') throw E.unprocessable('You already answered these questions.', 'QC_ANSWERED');
    await saveAnswer(t, user, task, row, check(row.respondent_role, body.answers), comment, false);
    return { status: 'ANSWERED', role: row.respondent_role };
  });
}

async function pending(user) {
  const rows = await select(`SELECT q.task_id, q.respondent_role AS role, q.asked_at, q.later_count, (q.later_at IS NOT NULL AND q.later_at > UTC_TIMESTAMP(3) - INTERVAL 60 MINUTE) AS snoozed, t.public_id AS task_public_id, t.task_no, t.title, wr.request_no, wr.title AS request_title
                               FROM qc_feedback q JOIN tasks t ON t.id = q.task_id AND t.deleted_at IS NULL
                               JOIN work_requests wr ON wr.id = q.work_request_id AND wr.deleted_at IS NULL
                              WHERE q.respondent_user_id = ? AND q.tenant_id = ? AND q.status = 'PENDING' ORDER BY q.asked_at LIMIT 100`, [user.id, user.tenantId]);
  // item 219: my manager + artist forms of one task = one line (role 'both'); its "Later" / snooze follow the manager form
  const by = new Map();
  for (const r of rows) {
    const x = { ...r, later_count: Number(r.later_count), snoozed: Boolean(Number(r.snoozed)) };
    const was = by.get(r.task_id);
    by.set(r.task_id, was ? { ...(was.role === 'cm' ? was : x), role: 'both' } : x);
  }
  const items = [...by.values()];
  return { items, total: items.length };
}

// item 105 (U18, C7): the pop-up for the manager. "Later" closes it for an hour; every "Later" is counted and logged.
async function popupCount(user) {
  const r = await one(`SELECT COUNT(*) AS n FROM qc_feedback q JOIN tasks t ON t.id = q.task_id AND t.deleted_at IS NULL JOIN work_requests wr ON wr.id = q.work_request_id AND wr.deleted_at IS NULL
      WHERE q.respondent_user_id = ? AND q.tenant_id = ? AND q.status = 'PENDING' AND q.respondent_role = 'cm' AND (q.later_at IS NULL OR q.later_at <= UTC_TIMESTAMP(3) - INTERVAL 60 MINUTE)`, [user.id, user.tenantId]);
  return Number(r.n);
}
async function later(user, id, body = {}) {
  return tx(async (t) => {
    const task = await loadTask(user, id, t);
    const row = await myRow(t, task, user, body.role || 'cm', 'id, status, later_count'); // the pop-up is the manager form
    if (!row) throw E.forbidden('These questions are not for you.', { code: 'SECURITY.SCOPE_VIOLATION', permissionCode: 'qc.answer', resourceType: 'task', resourceId: task.id });
    if (row.status !== 'PENDING') throw E.unprocessable('You already answered these questions.', 'QC_ANSWERED');
    await exec('UPDATE qc_feedback SET later_count = later_count + 1, later_at = UTC_TIMESTAMP(3) WHERE id = ?', [row.id], t);
    const n = Number(row.later_count) + 1;
    await audit.logEvent('QC.LATER', { action: 'later', actorUserId: user.id, entityType: 'task', entityId: task.id, entityLabel: task.task_no, workRequestId: task.work_request_id, taskId: task.id,
      divisionId: task.handling_division_id, after: { later_count: n } }, t);
    return { laterCount: n };
  });
}

module.exports = { QUESTIONS, ask, forTask, answer, pending, popupCount, later };
