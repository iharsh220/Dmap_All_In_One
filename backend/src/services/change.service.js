'use strict';
/*
 * Item 96 (user 2026-12-14): one page per change.
 * URL in the browser: /tasks/<task uuid>/v<round>/changes/<change uuid>.
 * GET /changes/:id (public_id or number) returns ONE change: what was asked, its round's deliveries,
 * decisions, assignments and steps, plus the chain of the task (Task -> Change 1 -> Change 2 ...).
 * Access = the task's own rules (tasks.get checks task.view, artist scope, PMT hides artist names).
 */
const { one } = require('../utils/db');
const { E } = require('../utils/errors');
const tasks = require('./task.service');

const UUID = /^[0-9a-f-]{36}$/i;

// a change by public_id or number, inside the user's tenant (no access check here)
async function find(user, id, t) {
  const s = String(id || '');
  if (!UUID.test(s) && !/^\d{1,10}$/.test(s)) throw E.notFound('Change');
  const cr = await one(`SELECT id, public_id, task_id, revision_id, work_request_id FROM change_requests
                         WHERE ${UUID.test(s) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`, [s, user.tenantId], t);
  if (!cr) throw E.notFound('Change');
  return cr;
}

const pathOf = (taskPublicId, revisionNo, changePublicId) => `/tasks/${taskPublicId}/v${revisionNo}/changes/${changePublicId}`;

async function get(user, id) {
  const cr = await find(user, id);
  const t = await tasks.get(user, cr.task_id); // access + all rounds (already hidden for the PMT)
  const c = (t.changes || []).find((x) => Number(x.id) === Number(cr.id));
  if (!c) throw E.notFound('Change');
  const rev = t.revisions.find((r) => Number(r.id) === Number(c.revision_id)) || {};
  const next = t.revisions.find((r) => Number(r.revision_no) > Number(rev.revision_no));
  const inRound = (x) => Number(x.revision_id) === Number(c.revision_id);
  const submissions = t.submissions.filter(inRound);
  const subIds = new Set(submissions.map((s) => Number(s.id)));
  const decisions = t.decisions.filter((d) => subIds.has(Number(d.submission_id)));
  const assignments = t.assignments.filter(inRound);
  // the steps of this round: from the moment it was opened until the next round opened
  const from = rev.opened_at ? new Date(rev.opened_at).getTime() : 0;
  const to = next && next.opened_at ? new Date(next.opened_at).getTime() : Infinity;
  const history = t.history.filter((x) => { const at = new Date(x.occurred_at).getTime(); return at >= from && at < to; });
  // "Change N" = round N+1, the same number the project page shows
  const ordered = [...t.changes].sort((a, b) => Number(a.revision_no) - Number(b.revision_no));
  const chain = [{ kind: 'task', label: 'Task', version: 'v1', status: t.revisions[0] ? t.revisions[0].status : null, path: `/tasks/${t.public_id}` },
    ...ordered.map((x) => ({ kind: 'change', label: `Change ${Number(x.revision_no) - 1}`, change_no: x.change_no, public_id: x.public_id, version: `v${x.revision_no}`,
      status: x.status, reason: x.reason, requested_at: x.requested_at, requested_by_name: x.requested_by_name,
      current: Boolean(x.current), selected: Number(x.id) === Number(c.id), path: pathOf(t.public_id, x.revision_no, x.public_id) }))];
  const active = assignments.filter((a) => ['PENDING', 'ACCEPTED'].includes(a.status)).pop() || null;
  const doneBy = !active ? [...assignments].reverse().find((a) => a.status === 'COMPLETED') || null : null;
  // item 129: a stopped (cancelled) change still shows who had it
  const stoppedBy = !active && !doneBy ? [...assignments].reverse().find((a) => a.status === 'RELEASED' && a.assignment_role !== 'delegated_manager') || null : null;
  return {
    change: { ...c, number: Number(rev.revision_no) - 1, version: `v${rev.revision_no}`, path: pathOf(t.public_id, rev.revision_no, c.public_id) },
    revision: rev, submissions, decisions, assignments, history, chain,
    artist: active ? active.assignee_name : doneBy ? doneBy.assignee_name : stoppedBy ? stoppedBy.assignee_name : null, artist_done: Boolean(doneBy), artist_stopped: Boolean(stoppedBy),
    // actions only while this change is the task's current round; older changes are read-only
    is_current: Boolean(c.current),
    // item 160: the requester answers a change the manager raised; the creative manager decides after a "not genuine"
    can_answer_check: c.requester_check === 'waiting' && Boolean(await one('SELECT 1 AS x FROM work_requests WHERE id = ? AND requester_user_id = ?', [cr.work_request_id, user.id])),
    can_decide_dispute: c.requester_check === 'not_genuine' && !c.dispute_decision && Boolean(c.current) && t.can_edit === true,
    task: t,
  };
}

module.exports = { get, find, pathOf };
