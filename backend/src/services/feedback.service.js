'use strict';
/*
 * Client feedback (item 63, changed by item 145, user 2026-12-21).
 *
 * Two forms, both for the requester (PMT) of the project or their active leave backup:
 *   output   after every approval of a task or change: "How happy are you with the output?" 1-5 stars + comment.
 *            Asked inside pmt_approve (askOutput), saved in feedback_asks. Work approved before this version is not asked.
 *   project  when the project is COMPLETED: quality, on time, communication 1-5 stars, a comment for each (optional).
 *            Saved in task_feedback once per project (shown on the Dashboard "Feedback" page).
 * - "Later" can be pressed MAX_LATER times per feedback; it opens again on the next day (India). After that the form has no "Later".
 *   Other work is NOT blocked.
 * - A project that was finished in the old D-Map is not asked by itself.
 * - Item 146 (user 2026-12-21): below 3 stars the comment is required (else optional).
 *   An admin or a manager (not a Creative Lead) can ask the requester by hand for old work: the project and / or
 *   approved tasks and changes that were never asked (askByHand / askMany). The ask then works like any other.
 * - Logged: FEEDBACK.SUBMITTED, FEEDBACK.POSTPONED, FEEDBACK.ASKED.
 */
const { one, select, exec, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const rbac = require('./rbac.service');
const audit = require('./audit.service');
const wrs = require('./workRequest.service');

const MAX_LATER = 3;
// India midnight that starts the next day, as UTC
const NEXT_DAY = '(DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE) + INTERVAL 1 DAY - INTERVAL 330 MINUTE)';
const owners = async (user) => [user.id, ...(await rbac.coveredRequesters(user).catch(() => []))].map(Number);
const marks = (list) => list.map(() => '?').join(',');
// what the form needs to know about "Later": how many are left, and whether it opens by itself now
const later = (r) => ({ later_left: Math.max(0, MAX_LATER - Number(r.later_count || 0)), prompt: !Number(r.waiting || 0) });

// projects of mine (or handed over to me) that are completed and still wait for my feedback
async function dueFor(user, t) {
  const own = await owners(user);
  return select(`SELECT w.id, w.public_id, w.request_no, w.title, w.completed_at, k.later_count, (k.later_until > UTC_TIMESTAMP(3)) AS waiting
                   FROM work_requests w LEFT JOIN feedback_asks k ON k.work_request_id = w.id AND k.kind = 'project'
                  WHERE w.tenant_id = ? AND w.deleted_at IS NULL AND w.status = 'COMPLETED'
                    AND w.requester_user_id IN (${marks(own)})
                    -- user 2026-12-14 (item 97): once given, not asked again when the project is completed again after a reopen
                    AND NOT EXISTS (SELECT 1 FROM task_feedback f WHERE f.work_request_id = w.id AND f.deleted_at IS NULL)
                    -- B-02 (user 2026-12-17): a project that was finished in the old D-Map is not asked by itself; finished here = asked as always
                    -- item 146: unless an admin / manager asked by hand (asked_by)
                    AND (NOT EXISTS (SELECT 1 FROM legacy_id_mappings lm WHERE lm.target_table = 'work_requests' AND lm.target_id = w.id)
                         OR k.asked_by IS NOT NULL
                         OR EXISTS (SELECT 1 FROM status_history sh WHERE sh.entity_type = 'work_request' AND sh.entity_id = w.id
                                      AND sh.transition_code = 'complete' AND sh.source = 'app'))
                  ORDER BY w.completed_at DESC, w.id DESC LIMIT 50`, [user.tenantId, ...own], t);
}

// approved tasks and changes of mine without an answer
async function outputsDue(user, t) {
  const own = await owners(user);
  return select(`SELECT k.id AS ask_id, w.id, w.public_id, w.request_no, w.title, tk.id AS task_id, tk.task_no, tk.title AS task_title, r.revision_no,
                        c.change_no, k.asked_at, k.later_count, (k.later_until > UTC_TIMESTAMP(3)) AS waiting
                   FROM feedback_asks k JOIN work_requests w ON w.id = k.work_request_id AND w.deleted_at IS NULL
                   JOIN tasks tk ON tk.id = k.task_id AND tk.deleted_at IS NULL AND tk.status <> 'CANCELLED'
                   LEFT JOIN task_revisions r ON r.id = k.revision_id LEFT JOIN change_requests c ON c.id = k.change_request_id
                  WHERE k.tenant_id = ? AND k.kind = 'output' AND k.status = 'PENDING' AND w.status <> 'CANCELLED' AND w.requester_user_id IN (${marks(own)})
                  ORDER BY k.asked_at DESC, k.id DESC LIMIT 100`, [user.tenantId, ...own], t);
}

// inside pmt_approve (same transaction); the same version is asked once
async function askOutput(t, { task, wr, changeRequestId }) {
  await exec(`INSERT IGNORE INTO feedback_asks (tenant_id, kind, ask_key, work_request_id, task_id, revision_id, change_request_id) VALUES (?, 'output', ?, ?, ?, ?, ?)`,
    [task.tenant_id, `output:${task.current_revision_id}`, wr.id, task.id, task.current_revision_id, changeRequestId || null], t);
}

async function needed(user, wr) {
  if (!user || wr.status !== 'COMPLETED') return null;
  const x = (await dueFor(user)).find((r) => Number(r.id) === Number(wr.id));
  return x ? later(x) : null;
}

// may this user answer for this project? (the requester or their leave backup)
async function mayAnswer(t, user, wrId) {
  const wr = await wrs.lock(t, user, wrId);
  const grant = await rbac.authorize(user, 'feedback.create', wrs.scopeOf(wr), { resourceType: 'work_request', resourceId: wr.id });
  await require('./workflow.service').ownProjectOnly(user, false, grant, wr);
  return { wr, grant };
}
const text = (v) => (v ? String(v).trim().slice(0, 2000) || null : null);
const isStars = (v) => Number.isInteger(v) && v >= 1 && v <= 5;
// item 146 (user 2026-12-21): below 3 stars the comment box is required
const LOW = 3;
const needNote = (errors, stars, note, field) => { if (isStars(stars) && stars < LOW && !text(note)) errors.push(`${field} is required below ${LOW} stars`); };
const about = (o) => `${o.change_no || o.task_no} ${o.task_title}`;

const int = (v) => (v === undefined || v === null || v === '' ? NaN : Number(v));
async function give(user, wrId, b = {}) {
  const errors = [];
  const r = { quality: int(b.ratingQuality), time: int(b.ratingTimeliness), comm: int(b.ratingCommunication) };
  for (const [k, v] of [['ratingQuality', r.quality], ['ratingTimeliness', r.time], ['ratingCommunication', r.comm]]) {
    if (!isStars(v)) errors.push(`${k} must be 1 to 5`);
  }
  needNote(errors, r.quality, b.qualityComment, 'qualityComment');
  needNote(errors, r.time, b.timelinessComment, 'timelinessComment');
  needNote(errors, r.comm, b.communicationComment, 'communicationComment');
  if (errors.length) throw E.badRequest('Invalid feedback', errors);
  return tx(async (t) => {
    const { wr, grant } = await mayAnswer(t, user, wrId);
    if (wr.status !== 'COMPLETED') throw E.unprocessable('Feedback is given when the project is completed', 'NOT_COMPLETED');
    const done = await one(`SELECT id FROM task_feedback WHERE work_request_id = ? AND deleted_at IS NULL AND (? IS NULL OR created_at >= ?)`,
      [wr.id, wr.completed_at, wr.completed_at], t);
    if (done) throw E.conflict('Feedback for this project was already given', 'ALREADY_GIVEN');
    const last = await one(`SELECT id, task_no FROM tasks WHERE work_request_id = ? AND deleted_at IS NULL AND status = 'COMPLETED'
                             ORDER BY completed_at DESC, id DESC LIMIT 1`, [wr.id], t);
    if (!last) throw E.unprocessable('No approved task on this project', 'NO_TASK');
    const id = await insert('task_feedback', { tenant_id: wr.tenant_id, task_id: last.id, work_request_id: wr.id, user_id: user.id,
      rating_functionality: r.quality, rating_timeliness: r.time, rating_communication: r.comm,
      rating_functionality_comment: text(b.qualityComment), rating_timeliness_comment: text(b.timelinessComment),
      rating_communication_comment: text(b.communicationComment), comments: text(b.comments), question: 'project_completed (item 63)' }, t);
    await exec("UPDATE feedback_asks SET status = 'GIVEN', user_id = ?, answered_at = UTC_TIMESTAMP(3) WHERE ask_key = ?", [user.id, `project:${wr.id}`], t);
    await audit.logEvent('FEEDBACK.SUBMITTED', { entityType: 'work_request', entityId: wr.id, entityLabel: `${wr.request_no} ${wr.title}`.slice(0, 255),
      workRequestId: wr.id, taskId: last.id, divisionId: wr.handling_division_id, roleCode: grant.role_code,
      after: { feedback_id: id, quality: r.quality, timeliness: r.time, communication: r.comm } }, t);
    await require('./notify.service').tell(t, { user, workRequest: wr, to: ['manager'], eventCode: 'FEEDBACK.SUBMITTED', version: `fb${id}`,
      title: `The requester rated the project: ${wr.request_no} ${wr.title}`, linkPath: `/work-requests/${wr.public_id}#feedback` });
    return { id, workRequestId: wr.id, taskId: last.id };
  });
}

async function openAsk(t, user, askId) {
  const ask = await one("SELECT * FROM feedback_asks WHERE id = ? AND tenant_id = ? AND kind = 'output'", [askId, user.tenantId], t);
  if (!ask) throw E.notFound('Feedback');
  const { wr, grant } = await mayAnswer(t, user, ask.work_request_id); // locks the project first, like every other step
  const row = await one(`SELECT k.*, tk.task_no, tk.title AS task_title, c.change_no FROM feedback_asks k JOIN tasks tk ON tk.id = k.task_id
                           LEFT JOIN change_requests c ON c.id = k.change_request_id WHERE k.id = ? FOR UPDATE`, [ask.id], t);
  if (row.status !== 'PENDING') throw E.conflict('This feedback was already given', 'ALREADY_GIVEN');
  return { ask: row, wr, grant };
}

// one approved task or change: stars + comment
async function giveOutput(user, askId, b = {}) {
  const rating = int(b.rating);
  if (!isStars(rating)) throw E.badRequest('Invalid feedback', ['rating must be 1 to 5']);
  const errors = []; needNote(errors, rating, b.comments, 'comments');
  if (errors.length) throw E.badRequest('Invalid feedback', errors);
  return tx(async (t) => {
    const { ask, wr, grant } = await openAsk(t, user, askId);
    await exec("UPDATE feedback_asks SET status = 'GIVEN', rating = ?, comments = ?, user_id = ?, answered_at = UTC_TIMESTAMP(3) WHERE id = ?",
      [rating, text(b.comments), user.id, ask.id], t);
    await audit.logEvent('FEEDBACK.SUBMITTED', { entityType: 'task', entityId: ask.task_id, entityLabel: about(ask).slice(0, 255), workRequestId: wr.id, taskId: ask.task_id,
      divisionId: wr.handling_division_id, roleCode: grant.role_code, after: { feedback_ask_id: ask.id, kind: 'output', output: rating } }, t);
    await require('./notify.service').tell(t, { user, workRequest: wr, to: ['manager'], eventCode: 'FEEDBACK.SUBMITTED', version: `fo${ask.id}`,
      title: `The requester gave ${rating} of 5 stars: ${about(ask)}`.slice(0, 250), linkPath: `/work-requests/${wr.public_id}#feedback` });
    return { id: ask.id, rating };
  });
}

// "Later": at most MAX_LATER times per feedback, then it must be given
async function postpone(t, { user, wr, grant, ask, label, taskId = null }) {
  if (Number(ask.later_count) >= MAX_LATER) throw E.unprocessable('You used "Later" 3 times. Please give the feedback now.', 'NO_LATER_LEFT');
  await exec(`UPDATE feedback_asks SET later_count = later_count + 1, later_until = ${NEXT_DAY} WHERE id = ?`, [ask.id], t);
  const used = Number(ask.later_count) + 1;
  await audit.logEvent('FEEDBACK.POSTPONED', { entityType: taskId ? 'task' : 'work_request', entityId: taskId || wr.id, entityLabel: label.slice(0, 255), workRequestId: wr.id,
    taskId, divisionId: wr.handling_division_id, roleCode: grant.role_code, after: { kind: ask.kind, later_used: used, later_left: MAX_LATER - used } }, t);
  return { later_left: MAX_LATER - used };
}
const laterOutput = (user, askId) => tx(async (t) => {
  const { ask, wr, grant } = await openAsk(t, user, askId);
  return postpone(t, { user, wr, grant, ask, label: about(ask), taskId: ask.task_id });
});
const laterProject = (user, wrId) => tx(async (t) => {
  const { wr, grant } = await mayAnswer(t, user, wrId);
  if (!(await dueFor(user, t)).some((x) => Number(x.id) === Number(wr.id))) throw E.conflict('This project does not wait for your feedback', 'NOT_DUE');
  await exec("INSERT IGNORE INTO feedback_asks (tenant_id, kind, ask_key, work_request_id) VALUES (?, 'project', ?, ?)", [wr.tenant_id, `project:${wr.id}`, wr.id], t);
  const ask = await one('SELECT * FROM feedback_asks WHERE ask_key = ? FOR UPDATE', [`project:${wr.id}`], t);
  return postpone(t, { user, wr, grant, ask, label: `${wr.request_no} ${wr.title}` });
});

// item 90 (user 2026-12-11): the feedback given on a project, shown on the project page (read-only).
// The PMT side and the managers / leads / admin see it; artists do not (it is the client's view of the team).
// item 146: the 0-10 answer (recommendation_score) is not shown any more (NPS hidden)
const FB_COLS = `f.id, f.work_request_id, f.task_id, f.rating_functionality AS quality, f.rating_timeliness AS on_time,
  f.rating_communication AS communication, f.comments,
  f.rating_functionality_comment AS quality_comment, f.rating_timeliness_comment AS on_time_comment, f.rating_communication_comment AS communication_comment,
  f.created_at, u.name AS given_by`;
const OUT_COLS = `k.id, k.work_request_id, k.task_id, 'output' AS kind, k.rating AS output, k.comments, k.answered_at AS created_at, u.name AS given_by,
  tk.task_no, tk.title AS task_title, c.change_no, r.revision_no`;
const OUT_FROM = `FROM feedback_asks k JOIN users u ON u.id = k.user_id JOIN tasks tk ON tk.id = k.task_id AND tk.deleted_at IS NULL
  LEFT JOIN change_requests c ON c.id = k.change_request_id LEFT JOIN task_revisions r ON r.id = k.revision_id`;
const newest = (a, b) => new Date(b.created_at) - new Date(a.created_at);
async function forProject(wr, roleCode) {
  if (!roleCode || roleCode === 'ARTIST') return [];
  const [project, outputs] = await Promise.all([
    select(`SELECT ${FB_COLS} FROM task_feedback f JOIN users u ON u.id = f.user_id
             WHERE f.work_request_id = ? AND f.deleted_at IS NULL ORDER BY f.created_at DESC`, [wr.id]),
    select(`SELECT ${OUT_COLS} ${OUT_FROM} WHERE k.work_request_id = ? AND k.kind = 'output' AND k.status = 'GIVEN' ORDER BY k.answered_at DESC`, [wr.id])]);
  return [...project, ...outputs];
}

// item 90: "My feedback" for the PMT: what they (or their leave backup, for their projects) gave + what is still due
async function mine(user) {
  const own = await owners(user);
  const [projects, outputs, waiting] = await Promise.all([
    select(`SELECT ${FB_COLS}, w.public_id, w.request_no, w.title, w.brand, d.name AS division
      FROM task_feedback f JOIN users u ON u.id = f.user_id JOIN work_requests w ON w.id = f.work_request_id
      LEFT JOIN divisions d ON d.id = w.handling_division_id
     WHERE f.tenant_id = ? AND f.deleted_at IS NULL AND w.deleted_at IS NULL AND w.requester_user_id IN (${marks(own)})
     ORDER BY f.created_at DESC LIMIT 500`, [user.tenantId, ...own]),
    select(`SELECT ${OUT_COLS}, w.public_id, w.request_no, w.title, w.brand ${OUT_FROM} JOIN work_requests w ON w.id = k.work_request_id
     WHERE k.tenant_id = ? AND k.kind = 'output' AND k.status = 'GIVEN' AND w.deleted_at IS NULL AND w.requester_user_id IN (${marks(own)})
     ORDER BY k.answered_at DESC LIMIT 500`, [user.tenantId, ...own]),
    due(user)]);
  const avg = (list, k) => (list.length ? Math.round((list.reduce((s, x) => s + Number(x[k]), 0) / list.length) * 10) / 10 : null);
  return { given: [...projects, ...outputs].sort(newest), due: waiting.items,
    summary: { total: projects.length + outputs.length, output: avg(outputs, 'output'), quality: avg(projects, 'quality'), on_time: avg(projects, 'on_time'),
      communication: avg(projects, 'communication') } };
}

// everything that waits for my feedback; prompt = opens by itself now ("Later" was not pressed today)
async function due(user) {
  const [outputs, projects] = await Promise.all([outputsDue(user), dueFor(user)]);
  return { items: [
    ...outputs.map((x) => ({ kind: 'output', ask_id: x.ask_id, id: x.id, public_id: x.public_id, request_no: x.request_no, title: x.title,
      task_no: x.task_no, task_title: x.task_title, change_no: x.change_no, revision_no: x.revision_no, ...later(x) })),
    ...projects.map((x) => ({ kind: 'project', id: x.id, public_id: x.public_id, request_no: x.request_no, title: x.title, completed_at: x.completed_at, ...later(x) }))] };
}

// ---- item 146 (user 2026-12-21): "old migrated data ke liye feedback ke liye admin and CM ko rights do to manually send feedback to requesters"
// Who: an admin, a manager or the Creative Head of the project's team. Not a Creative Lead (also not while covering an away manager).
const ASKERS = ['MANAGER', 'CREATIVE_HEAD', 'TENANT_ADMIN', 'PLATFORM_ADMIN'];
async function mayAsk(user, wr, t) {
  const list = (await rbac.grants(user, 'work_request.accept', t)).filter((g) => !g.cover && ASKERS.includes(g.role_code));
  const ok = [];
  for (const g of list) {
    const u = { ...user, _grants: { 'work_request.accept': [g] }, _cover: { absents: [], leadDivs: [] } };
    if (await rbac.allows(u, 'work_request.accept', wrs.scopeOf(wr), t)) ok.push(g);
  }
  return ok[0] || null;
}
async function mustAsk(user, wr, t) {
  const g = await mayAsk(user, wr, t);
  if (!g) {
    throw E.forbidden('Only an admin or a manager of this project can ask for feedback', { code: 'SECURITY.PERMISSION_DENIED', permissionCode: 'feedback.ask',
      resourceType: 'work_request', resourceId: wr.id });
  }
  return g;
}

// approved outputs of a project: the current version of a completed task, and every version the requester approved in the app
async function approvedOutputs(wrId, t) {
  return select(`SELECT r.id AS revision_id, r.revision_no, tk.id AS task_id, tk.task_no, tk.title AS task_title, c.id AS change_request_id, c.change_no,
                        r.closed_at AS approved_at, k.status AS ask_status, k.asked_by
                   FROM task_revisions r JOIN tasks tk ON tk.id = r.task_id AND tk.deleted_at IS NULL
                   LEFT JOIN change_requests c ON c.revision_id = r.id AND c.deleted_at IS NULL
                   LEFT JOIN feedback_asks k ON k.ask_key = CONCAT('output:', r.id)
                  WHERE tk.work_request_id = ? AND r.status = 'completed'
                    AND ((tk.status = 'COMPLETED' AND tk.current_revision_id = r.id)
                         OR EXISTS (SELECT 1 FROM review_decisions d WHERE d.revision_id = r.id AND d.stage = 'pmt' AND d.decision = 'approved'))
                  ORDER BY tk.id, r.revision_no`, [wrId], t);
}

// project feedback: given / asked (by itself or by hand) / not completed / can be asked
async function projectState(wr, t) {
  const [[fb], [pk], legacy, [doneTask]] = await Promise.all([
    select('SELECT COUNT(*) AS n FROM task_feedback WHERE work_request_id = ? AND deleted_at IS NULL', [wr.id], t),
    select('SELECT status FROM feedback_asks WHERE ask_key = ?', [`project:${wr.id}`], t),
    select("SELECT 1 AS x FROM legacy_id_mappings WHERE target_table = 'work_requests' AND target_id = ? LIMIT 1", [wr.id], t),
    select("SELECT 1 AS x FROM tasks WHERE work_request_id = ? AND deleted_at IS NULL AND status = 'COMPLETED' LIMIT 1", [wr.id], t)]);
  if (Number(fb.n)) return 'given';
  if (wr.status !== 'COMPLETED' || !doneTask) return 'not_completed';
  return pk || !legacy.length ? 'asked' : 'can'; // a project finished in the app is asked by itself
}

// what can still be asked on this project (the dialog of the project page)
async function askOptions(user, wrId) {
  const wr = await one(`SELECT * FROM work_requests WHERE ${isNaN(wrId) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`, [wrId, user.tenantId]);
  if (!wr) throw E.notFound('Work request');
  await mustAsk(user, wr);
  const [req] = await select("SELECT name, (status = 'active' AND deleted_at IS NULL) AS active FROM users WHERE id = ?", [wr.requester_user_id]);
  const outputs = (await approvedOutputs(wr.id)).map((o) => ({ revision_id: o.revision_id, task_no: o.task_no, task_title: o.task_title, change_no: o.change_no,
    revision_no: o.revision_no, approved_at: o.approved_at, state: o.ask_status === 'GIVEN' ? 'given' : o.ask_status ? 'asked' : 'can' }));
  return { requester: { name: req ? req.name : null, active: Boolean(req && Number(req.active)) }, project: { state: await projectState(wr) }, outputs };
}

async function requesterActive(wr, t) {
  const r = await one("SELECT id, name FROM users WHERE id = ? AND status = 'active' AND deleted_at IS NULL", [wr.requester_user_id], t);
  if (!r) throw E.unprocessable('The requester of this project is not active any more, so nobody can give the feedback.', 'REQUESTER_INACTIVE');
  return r;
}

// one project: ask about the whole project and / or the chosen approved outputs
async function askByHand(user, wrId, b = {}) {
  const wantProject = Boolean(b.project);
  const revIds = [...new Set([].concat(b.revisionIds || []).map(Number).filter(Boolean))];
  const note = text(b.note); if (note && note.length > 255) throw E.badRequest('Invalid ask', ['note is too long (max 255)']);
  if (!wantProject && !revIds.length) throw E.badRequest('Invalid ask', ['Choose the project or at least one task / change']);
  return tx(async (t) => {
    const wr = await wrs.lock(t, user, wrId);
    const grant = await mustAsk(user, wr, t);
    await requesterActive(wr, t);
    const out = { project: false, outputs: 0 };
    if (wantProject) {
      const st = await projectState(wr, t);
      if (st !== 'can') throw E.conflict(st === 'given' ? 'The requester already gave feedback on this project' : st === 'asked' ? 'The project feedback was already asked' : 'The project is not completed', 'NOT_ASKABLE');
      await exec(`INSERT INTO feedback_asks (tenant_id, kind, ask_key, work_request_id, asked_by, ask_note) VALUES (?, 'project', ?, ?, ?, ?)`,
        [wr.tenant_id, `project:${wr.id}`, wr.id, user.id, note], t);
      out.project = true;
    }
    if (revIds.length) {
      const can = new Map((await approvedOutputs(wr.id, t)).filter((o) => !o.ask_status).map((o) => [Number(o.revision_id), o]));
      const bad = revIds.filter((id) => !can.has(id));
      if (bad.length) throw E.conflict('Some of these tasks / changes are not approved, or were already asked', 'NOT_ASKABLE');
      for (const id of revIds) {
        const o = can.get(id);
        await exec(`INSERT INTO feedback_asks (tenant_id, kind, ask_key, work_request_id, task_id, revision_id, change_request_id, asked_by, ask_note)
                    VALUES (?, 'output', ?, ?, ?, ?, ?, ?, ?)`, [wr.tenant_id, `output:${id}`, wr.id, o.task_id, id, o.change_request_id || null, user.id, note], t);
      }
      out.outputs = revIds.length;
    }
    await audit.logEvent('FEEDBACK.ASKED', { entityType: 'work_request', entityId: wr.id, entityLabel: `${wr.request_no} ${wr.title}`.slice(0, 255), workRequestId: wr.id,
      divisionId: wr.handling_division_id, roleCode: grant.role_code, after: { project: out.project, outputs: out.outputs, revision_ids: revIds, note } }, t);
    await require('./notify.service').tell(t, { user, workRequest: wr, to: ['pmt'], eventCode: 'FEEDBACK.ASKED', version: `ask${Date.now()}`,
      title: `Please give your feedback: ${wr.request_no} ${wr.title}`.slice(0, 250), linkPath: `/work-requests/${wr.public_id}#feedback` });
    return out;
  });
}

// Dashboard list: completed projects without feedback that can be asked (old D-Map projects first of all)
async function askList(user, q = {}) {
  const f = await rbac.scopeFilter(user, 'work_request.accept', 'w', { ignoreRoles: ['CREATIVE_LEAD'], noCover: true });
  const search = q.q ? `%${String(q.q).trim().slice(0, 80)}%` : null;
  const rows = await select(`SELECT w.id, w.public_id, w.request_no, w.title, w.brand, w.completed_at, u.name AS requester, d.name AS division,
                                    EXISTS (SELECT 1 FROM legacy_id_mappings lm WHERE lm.target_table = 'work_requests' AND lm.target_id = w.id) AS old_dmap
                               FROM work_requests w JOIN users u ON u.id = w.requester_user_id AND u.status = 'active' AND u.deleted_at IS NULL
                               LEFT JOIN divisions d ON d.id = w.handling_division_id
                              WHERE w.tenant_id = ? AND w.deleted_at IS NULL AND w.status = 'COMPLETED' AND ${f.sql}
                                AND NOT EXISTS (SELECT 1 FROM task_feedback tf WHERE tf.work_request_id = w.id AND tf.deleted_at IS NULL)
                                AND NOT EXISTS (SELECT 1 FROM feedback_asks k WHERE k.ask_key = CONCAT('project:', w.id))
                                AND EXISTS (SELECT 1 FROM legacy_id_mappings lm WHERE lm.target_table = 'work_requests' AND lm.target_id = w.id)
                                AND EXISTS (SELECT 1 FROM tasks tk WHERE tk.work_request_id = w.id AND tk.deleted_at IS NULL AND tk.status = 'COMPLETED')
                                ${search ? 'AND (w.request_no LIKE ? OR w.title LIKE ? OR w.brand LIKE ? OR u.name LIKE ?)' : ''}
                              ORDER BY w.completed_at DESC, w.id DESC LIMIT 200`,
  [user.tenantId, ...f.params, ...(search ? [search, search, search, search] : [])]);
  return { items: rows.map((r) => ({ ...r, old_dmap: Boolean(Number(r.old_dmap)) })) };
}

// Dashboard: ask the project feedback of several old projects at once (at most 50)
async function askMany(user, b = {}) {
  const ids = [...new Set([].concat(b.workRequestIds || []).map(Number).filter(Boolean))];
  if (!ids.length) throw E.badRequest('Invalid ask', ['Choose at least one project']);
  if (ids.length > 50) throw E.badRequest('Invalid ask', ['At most 50 projects at once']);
  const done = []; const skipped = [];
  for (const id of ids) {
    try { await askByHand(user, id, { project: true, note: b.note }); done.push(id); }
    catch (e) { skipped.push({ id, reason: e.message }); }
  }
  return { asked: done.length, skipped };
}

module.exports = { mayAsk, askOptions, askByHand, askList, askMany, give, giveOutput, laterOutput, laterProject, askOutput, due, needed, dueFor, forProject, mine, MAX_LATER };
