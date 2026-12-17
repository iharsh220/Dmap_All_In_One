'use strict';
/*
 * Item 63 (user 2026-12-10): client feedback is compulsory when a project is completed.
 * "jab pmt ne approve kiya, project complete hua, to feedback aana chahiye, compulsory hai, vo for client."
 *
 * - Who: the requester (PMT) of the project, or their active leave backup (same rule as approving).
 * - When: the project is COMPLETED and no feedback was given since it was (last) completed.
 *   (Reopened for changes and completed again -> feedback is asked again for the new round.)
 * - What: the same form as the legacy feedback (task_feedback, shown on the Dashboard "Feedback" page):
 *   3 ratings 1-5 (quality of work, on time, communication) + "how likely to recommend" 0-10 + comments.
 *   Saved once per project against the task whose approval completed it.
 * - Compulsory: the project page opens the form and it cannot be closed; "My work" shows a "Feedback needed" card
 *   until it is given. Other work is NOT blocked.
 * - Logged: FEEDBACK.SUBMITTED.
 */
const { one, select, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const rbac = require('./rbac.service');
const audit = require('./audit.service');
const wrs = require('./workRequest.service');

// projects of mine (or handed over to me) that are completed and still wait for my feedback
async function dueFor(user, t) {
  const owners = [user.id, ...(await rbac.coveredRequesters(user).catch(() => []))].map(Number);
  return select(`SELECT w.id, w.public_id, w.request_no, w.title, w.completed_at FROM work_requests w
                  WHERE w.tenant_id = ? AND w.deleted_at IS NULL AND w.status = 'COMPLETED'
                    AND w.requester_user_id IN (${owners.map(() => '?').join(',')})
                    -- user 2026-12-14 (item 97): once given, not asked again when the project is completed again after a reopen
                    AND NOT EXISTS (SELECT 1 FROM task_feedback f WHERE f.work_request_id = w.id AND f.deleted_at IS NULL)
                    -- B-02 (user 2026-12-17): a project that was finished in the old D-Map is never asked; finished here = asked as always
                    AND (NOT EXISTS (SELECT 1 FROM legacy_id_mappings lm WHERE lm.target_table = 'work_requests' AND lm.target_id = w.id)
                         OR EXISTS (SELECT 1 FROM status_history sh WHERE sh.entity_type = 'work_request' AND sh.entity_id = w.id
                                      AND sh.transition_code = 'complete' AND sh.source = 'app'))
                  ORDER BY w.completed_at DESC, w.id DESC LIMIT 50`, [user.tenantId, ...owners], t);
}

async function needed(user, wr) {
  if (!user || wr.status !== 'COMPLETED') return false;
  const due = await dueFor(user);
  return due.some((x) => Number(x.id) === Number(wr.id));
}

const int = (v) => (v === undefined || v === null || v === '' ? NaN : Number(v));
async function give(user, wrId, b = {}) {
  const errors = [];
  const r = { quality: int(b.ratingQuality), time: int(b.ratingTimeliness), comm: int(b.ratingCommunication), nps: int(b.recommendation) };
  for (const [k, v] of [['ratingQuality', r.quality], ['ratingTimeliness', r.time], ['ratingCommunication', r.comm]]) {
    if (!Number.isInteger(v) || v < 1 || v > 5) errors.push(`${k} must be 1 to 5`);
  }
  if (!Number.isInteger(r.nps) || r.nps < 0 || r.nps > 10) errors.push('recommendation must be 0 to 10');
  if (errors.length) throw E.badRequest('Invalid feedback', errors);
  const text = (v) => (v ? String(v).trim().slice(0, 2000) || null : null);
  return tx(async (t) => {
    const wr = await wrs.lock(t, user, wrId);
    const grant = await rbac.authorize(user, 'feedback.create', wrs.scopeOf(wr), { resourceType: 'work_request', resourceId: wr.id });
    await require('./workflow.service').ownProjectOnly(user, false, grant, wr);
    if (wr.status !== 'COMPLETED') throw E.unprocessable('Feedback is given when the project is completed', 'NOT_COMPLETED');
    const done = await one(`SELECT id FROM task_feedback WHERE work_request_id = ? AND deleted_at IS NULL AND (? IS NULL OR created_at >= ?)`,
      [wr.id, wr.completed_at, wr.completed_at], t);
    if (done) throw E.conflict('Feedback for this project was already given', 'ALREADY_GIVEN');
    const last = await one(`SELECT id, task_no FROM tasks WHERE work_request_id = ? AND deleted_at IS NULL AND status = 'COMPLETED'
                             ORDER BY completed_at DESC, id DESC LIMIT 1`, [wr.id], t);
    if (!last) throw E.unprocessable('No approved task on this project', 'NO_TASK');
    const id = await insert('task_feedback', { tenant_id: wr.tenant_id, task_id: last.id, work_request_id: wr.id, user_id: user.id,
      rating_functionality: r.quality, rating_timeliness: r.time, rating_communication: r.comm, recommendation_score: r.nps,
      rating_functionality_comment: text(b.qualityComment), rating_timeliness_comment: text(b.timelinessComment),
      rating_communication_comment: text(b.communicationComment), comments: text(b.comments), question: 'project_completed (item 63)' }, t);
    await audit.logEvent('FEEDBACK.SUBMITTED', { entityType: 'work_request', entityId: wr.id, entityLabel: `${wr.request_no} ${wr.title}`.slice(0, 255),
      workRequestId: wr.id, taskId: last.id, divisionId: wr.handling_division_id, roleCode: grant.role_code,
      after: { feedback_id: id, quality: r.quality, timeliness: r.time, communication: r.comm, recommendation: r.nps } }, t);
    await require('./notify.service').tell(t, { user, workRequest: wr, to: ['manager'], eventCode: 'FEEDBACK.SUBMITTED', version: `fb${id}`,
      title: `The requester rated the project: ${wr.request_no} ${wr.title}`, linkPath: `/work-requests/${wr.public_id}#feedback` });
    return { id, workRequestId: wr.id, taskId: last.id };
  });
}

// item 90 (user 2026-12-11): the feedback given on a project, shown on the project page (read-only).
// The PMT side and the managers / leads / admin see it; artists do not (it is the client's view of the team).
const FB_COLS = `f.id, f.work_request_id, f.task_id, f.rating_functionality AS quality, f.rating_timeliness AS on_time,
  f.rating_communication AS communication, f.recommendation_score AS recommendation, f.comments, f.created_at, u.name AS given_by`;
async function forProject(wr, roleCode) {
  if (!roleCode || roleCode === 'ARTIST') return [];
  return select(`SELECT ${FB_COLS} FROM task_feedback f JOIN users u ON u.id = f.user_id
                  WHERE f.work_request_id = ? AND f.deleted_at IS NULL ORDER BY f.created_at DESC`, [wr.id]);
}

// item 90: "My feedback" for the PMT: what they (or their leave backup, for their projects) gave + what is still due
async function mine(user) {
  const owners = [user.id, ...(await rbac.coveredRequesters(user).catch(() => []))].map(Number);
  const given = await select(`SELECT ${FB_COLS}, w.public_id, w.request_no, w.title, w.brand, d.name AS division
      FROM task_feedback f JOIN users u ON u.id = f.user_id JOIN work_requests w ON w.id = f.work_request_id
      LEFT JOIN divisions d ON d.id = w.handling_division_id
     WHERE f.tenant_id = ? AND f.deleted_at IS NULL AND w.deleted_at IS NULL
       AND w.requester_user_id IN (${owners.map(() => '?').join(',')})
     ORDER BY f.created_at DESC LIMIT 500`, [user.tenantId, ...owners]);
  const avg = (k) => (given.length ? Math.round((given.reduce((s, x) => s + Number(x[k]), 0) / given.length) * 10) / 10 : null);
  return { given, due: (await due(user)).items,
    summary: { total: given.length, quality: avg('quality'), on_time: avg('on_time'), communication: avg('communication'), recommendation: avg('recommendation') } };
}

async function due(user) {
  const items = await dueFor(user);
  return { items: items.map((x) => ({ id: x.id, public_id: x.public_id, request_no: x.request_no, title: x.title, completed_at: x.completed_at })) };
}

module.exports = { give, due, needed, dueFor, forProject, mine };
