'use strict';
/*
 * Item 36 phase C: Edit / Delete / Cancel buttons of the admin Work grids (legacy URLs and JSON),
 * done through the new app's own services, so the same rules, permissions and logs apply:
 *   edit client / project  -> workRequest.update   (the requester before a manager accepts; the Super Admin also later, B-35)
 *   edit task / change     -> task.editDetails / editChange (texts, difficulty) + deadline.change (with a reason), B-34
 *                             status, people and counts still change only through the steps on the task page
 *   delete client / project -> workRequest.remove  ; delete task -> task.remove ; delete change -> 422
 *   cancel project          -> workRequest transition "cancel" (open tasks are cancelled with it)
 * Status changes are never written directly (they go through the workflow).
 */
const { select, one } = require('../../utils/db');
const { E } = require('../../utils/errors');
const wrs = require('../workRequest.service');
const tasks = require('../task.service');
const dl = require('../deadline.service');
const M = require('./legacyMap');

const idOf = (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 1) throw E.badRequest('Invalid id'); return n; };
const ISO = (v) => (v ? String(v).replace(' ', 'T').slice(0, 19) + 'Z' : null);

async function wrRow(user, id) {
  const w = await one(`SELECT wr.*, ${M.wrStatus('wr')} AS lstatus, u.name AS client_name, u.email AS client_email, d.name AS client_division
    FROM work_requests wr LEFT JOIN users u ON u.id = wr.requester_user_id LEFT JOIN divisions d ON d.id = wr.requester_division_id
    WHERE wr.id = ? AND wr.tenant_id = ? AND wr.deleted_at IS NULL`, [id, user.tenantId]);
  if (!w) throw E.notFound('Request');
  return w;
}

const CLOSED = ['COMPLETED', 'CANCELLED'];
async function taskRow(user, id) {
  const t = await one(`SELECT t.*, ${M.taskStatus('t')} AS lstatus FROM tasks t WHERE t.id = ? AND t.tenant_id = ? AND t.deleted_at IS NULL`, [id, user.tenantId]);
  if (!t) throw E.notFound('Task');
  return t;
}
async function changeRow(user, revisionId) {
  const c = await one(`SELECT c.*, r.revision_no, DATE_FORMAT(COALESCE(r.deadline, c.deadline), '%Y-%m-%d') AS deadline FROM change_requests c JOIN task_revisions r ON r.id = c.revision_id
     WHERE c.revision_id = ? AND c.tenant_id = ? AND c.deleted_at IS NULL`, [revisionId, user.tenantId]);
  if (!c) throw E.notFound('Change');
  return { c, t: await taskRow(user, c.task_id) };
}
const roundDate = async (t) => dl.current(t, await dl.roundOf(undefined, t)) || null;
// the date moves only when another one was sent; the reason is then needed (same rule as on the task page)
async function moveDate(user, t, had, b) {
  const v = b.deadline === undefined || b.deadline === null ? '' : String(b.deadline).slice(0, 10);
  if (!v || v === had) return false;
  if (!String(b.reason || '').trim()) throw E.badRequest('Write why the deadline changes', ['reason is required']);
  await dl.change(user, t.id, { deadline: v, reason: b.reason, rowVersion: t.row_version });
  return true;
}

async function editGet(user, type, idRaw) {
  const id = idOf(idRaw);
  if (type === 'client' || type === 'project') {
    const w = await wrRow(user, id);
    return { success: true, data: undefined, record: { id: w.id, requested_at: ISO(w.requested_at), project_name: w.title, brand: w.brand, priority: w.priority, status: w.lstatus,
      client_name: w.client_name, client_email: w.client_email, client_division: w.client_division, user_id: w.requester_user_id, remarks: w.remarks,
      description: w.description, about_project: null }, clientUsers: [] };
  }
  if (type === 'task') {
    const t = await taskRow(user, id);
    return { success: true, record: { id: t.id, task_no: t.task_no, task_name: t.title, description: t.description, complexity: t.complexity, status: t.lstatus,
      deadline: await roundDate(t), can_move_deadline: !CLOSED.includes(t.status), round: Number(t.current_revision_no) } };
  }
  if (type === 'issue' || type === 'change') {
    const { c, t } = await changeRow(user, id);
    const now = Number(t.current_revision_id) === id;
    return { success: true, record: { id, change_no: c.change_no, version: `V${c.revision_no}`, task_name: t.title, reason: c.reason, description: c.description, status: String(c.status).toLowerCase(),
      deadline: c.deadline, can_move_deadline: now && !CLOSED.includes(t.status) } };
  }
  if (type === 'request-types' || type === 'project-types' || type === 'creative-manager') return { success: true, data: [] };
  throw E.badRequest('Unknown record type');
}

async function editPut(user, type, idRaw, b = {}) {
  const id = idOf(idRaw);
  if (type === 'client' || type === 'project') {
    const w = await wrRow(user, id);
    if (b.status && b.status !== w.lstatus) throw E.unprocessable('The status changes through the request steps in D-Map (accept, defer, cancel …), not here.', 'USE_STEPS');
    const out = await wrs.update(user, id, { rowVersion: w.row_version, title: b.project_name, brand: b.brand, priority: b.priority, remarks: b.remarks, description: b.description || undefined }, { byAdmin: true });
    return { success: true, message: 'Updated', data: out };
  }
  if (type === 'task') {
    const t = await taskRow(user, id);
    const moved = await moveDate(user, t, await roundDate(t), b);
    const out = await tasks.editDetails(user, id, { title: b.task_name, description: b.description, complexity: b.complexity, reason: b.reason });
    return { success: true, message: moved || out.changed.length ? 'Updated' : 'Nothing changed', data: { ...out, deadlineMoved: moved } };
  }
  if (type === 'issue' || type === 'change') {
    const { c, t } = await changeRow(user, id);
    if (Number(t.current_revision_id) !== id && b.deadline && String(b.deadline).slice(0, 10) !== c.deadline) throw E.unprocessable('This change is finished. Its deadline cannot be changed.', 'CHANGE_CLOSED');
    const moved = await moveDate(user, t, c.deadline, b);
    const out = await tasks.editChange(user, id, { changeReason: b.change_reason, description: b.description, reason: b.reason });
    return { success: true, message: moved || out.changed.length ? 'Updated' : 'Nothing changed', data: { ...out, deadlineMoved: moved } };
  }
  throw E.badRequest('Unknown record type');
}

async function deletePreview(user, type, idRaw) {
  const id = idOf(idRaw);
  if (type === 'client' || type === 'project') {
    const w = await wrRow(user, id);
    const ts = await select(`SELECT t.id, t.title AS task_name, (SELECT COUNT(*) FROM task_revisions r WHERE r.task_id = t.id AND r.revision_no > 1) AS issue_count
      FROM tasks t WHERE t.work_request_id = ? AND t.deleted_at IS NULL ORDER BY t.id`, [id]);
    return { success: true, preview: { record: { id: w.id, project_name: w.title, client_name: w.client_name, client_division: w.client_division }, tasks: ts.map((t) => ({ ...t, issue_count: Number(t.issue_count) })) } };
  }
  if (type === 'task') {
    const t = await one(`SELECT t.id, t.title AS task_name, ${M.taskStatus('t')} AS status FROM tasks t WHERE t.id = ? AND t.tenant_id = ? AND t.deleted_at IS NULL`, [id, user.tenantId]);
    if (!t) throw E.notFound('Task');
    const issues = await select("SELECT id, 'mod' AS assignment_type, revision_no AS version FROM task_revisions WHERE task_id = ? AND revision_no > 1 ORDER BY revision_no", [id]);
    return { success: true, preview: { record: { ...t, issue_count: issues.length }, issues } };
  }
  if (type === 'issue' || type === 'change') throw E.unprocessable('A change is part of its task in D-Map: cancel it from the task page, or delete the whole task.', 'USE_TASK_PAGE');
  throw E.badRequest('Unknown record type');
}

async function remove(user, type, idRaw, reason) {
  const id = idOf(idRaw);
  const why = String(reason || '').trim(); // B-28: the reason the person wrote, never a made-up one
  if (!why && ['client', 'project', 'task'].includes(type)) throw E.badRequest('Write why it is deleted', ['reason is required']);
  if (type === 'client' || type === 'project') { await wrs.remove(user, id, { reason: why }); return { success: true, message: 'Deleted' }; }
  if (type === 'task') { await tasks.remove(user, id, { reason: why }); return { success: true, message: 'Deleted' }; }
  if (type === 'issue' || type === 'change') throw E.unprocessable('A change is part of its task in D-Map: cancel it from the task page, or delete the whole task.', 'USE_TASK_PAGE');
  throw E.badRequest('Unknown record type');
}

// what a cancellation does today (legacy categories)
async function cancelPreview(user, idRaw) {
  const id = idOf(idRaw);
  const w = await wrRow(user, id);
  const blockers = [];
  if (['completed', 'cancelled', 'rejected'].includes(w.lstatus)) blockers.push(`The project is already ${w.lstatus}.`);
  const ts = await select('SELECT t.id, t.title, t.status, t.current_revision_no FROM tasks t WHERE t.work_request_id = ? AND t.deleted_at IS NULL ORDER BY t.id', [id]);
  const cat = (s) => (s === 'CANCELLED' ? 'closed' : s === 'COMPLETED' ? 'completed' : ['MANAGER_REVIEW', 'PMT_REVIEW'].includes(s) ? 'in_progress'
    : ['UNASSIGNED', 'ASSIGNED', 'ARTIST_ACCEPTED', 'CHANGES_REQUESTED', 'CHANGE_ACCEPTED'].includes(s) ? 'not_started' : 'in_progress');
  const items = ts.map((t) => ({ kind: t.current_revision_no > 1 ? 'change' : 'task', id: t.id, task_id: t.id, name: t.title, version: t.current_revision_no > 1 ? `V${t.current_revision_no}` : null,
    status: t.status.toLowerCase(), category: cat(t.status) }));
  const count = (kind) => items.filter((i) => i.kind === kind).reduce((o, i) => { o[i.category] = (o[i.category] || 0) + 1; return o; }, {});
  const notify = await select(`SELECT DISTINCT u.name FROM users u WHERE u.id IN (
      SELECT requester_user_id FROM work_requests WHERE id = ? UNION SELECT manager_user_id FROM work_request_managers WHERE work_request_id = ? AND released_at IS NULL
      UNION SELECT ta.assignee_user_id FROM task_assignments ta JOIN tasks t ON t.id = ta.task_id WHERE t.work_request_id = ? AND ${M.ASSIGNED})`, [id, id, id]);
  return { success: true, data: { can_cancel: !blockers.length, blockers, cancel_date: new Date().toISOString().slice(0, 10), summary: { tasks: count('task'), changes: count('change') }, items, notify } };
}

async function cancel(user, idRaw, b = {}) {
  const id = idOf(idRaw);
  const reason = String(b.reason || '').trim();
  if (reason.length < 5) throw E.badRequest('Write the reason for the cancellation (at least 5 characters).');
  const before = await cancelPreview(user, id);
  const w = await wrRow(user, id);
  await wrs.transition(user, id, 'cancel', { reason, rowVersion: w.row_version });
  return { success: true, message: 'Project cancelled', data: { summary: before.data.summary } };
}

module.exports = { editGet, editPut, deletePreview, remove, cancelPreview, cancel };
