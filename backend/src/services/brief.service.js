'use strict';
/*
 * Item 144 (user 2026-12-21): "Did you receive the brief from the requester?"
 * Asked when a manager / creative lead accepts the project and when a creative user accepts a task; whoever says "not yet"
 * (or was not asked) ticks it later on the project or task page. One answer per person and project, logged every time it changes.
 */
const { one, select, exec, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const rbac = require('./rbac.service');
const audit = require('./audit.service');

const OPEN = ['REQUESTED', 'MANAGER_ACCEPTED', 'IN_PROGRESS', 'ON_HOLD'];
const WORKING = ['MANAGER_ACCEPTED', 'IN_PROGRESS', 'ON_HOLD'];
const isAnswer = (v) => v === true || v === false;

// the side this person is on for this project: 'manager' | 'lead' | 'artist' | null (requester, admin, others)
async function sideOf(user, wr, t) {
  const onIt = await one(`SELECT 1 AS ok FROM task_assignments ta JOIN tasks tk ON tk.id = ta.task_id AND tk.deleted_at IS NULL
     WHERE tk.work_request_id = ? AND ta.assignee_user_id = ? AND ta.assignment_role = 'artist' AND ta.status IN ('PENDING','ACCEPTED','COMPLETED') LIMIT 1`, [wr.id, user.id], t);
  let g = null;
  const scope = await require('./workRequest.service').viewScope(wr, t);
  try { g = await rbac.authorize(user, 'work_request.accept', scope, { t }); } catch (_) { /* not a manager here */ }
  if (g && (g.role_code === 'CREATIVE_LEAD' || g.cover)) return 'lead';
  // item 146: a Creative Lead who does not cover a manager still answers for the brief (lead side)
  if (!g) { try { const v = await rbac.authorize(user, 'work_request.view', scope, { t }); if (v.role_code === 'CREATIVE_LEAD') return 'lead'; } catch (_) { /* no */ } }
  if (g && !['TENANT_ADMIN', 'PLATFORM_ADMIN'].includes(g.role_code)) return 'manager';
  return onIt ? 'artist' : null;
}

// inside the transaction of the step (accept, artist_accept) or of set()
async function record(t, { user, wr, side, received, grant = null }) {
  if (!isAnswer(received)) return null;
  const old = await one('SELECT received FROM brief_receipts WHERE work_request_id = ? AND user_id = ? FOR UPDATE', [wr.id, user.id], t);
  if (old && Boolean(Number(old.received)) === received) return { received };
  await exec(`INSERT INTO brief_receipts (tenant_id, work_request_id, user_id, side, received, received_at, answered_at)
     VALUES (?, ?, ?, ?, ?, IF(? = 1, UTC_TIMESTAMP(3), NULL), UTC_TIMESTAMP(3))
     ON DUPLICATE KEY UPDATE received = VALUES(received), received_at = VALUES(received_at), answered_at = VALUES(answered_at)`,
  [wr.tenant_id, wr.id, user.id, side, received ? 1 : 0, received ? 1 : 0], t);
  await audit.logEvent('WORK_REQUEST.BRIEF_ANSWERED', { action: 'brief_received', entityType: 'work_request', entityId: wr.id, entityPublicId: wr.public_id,
    entityLabel: `${wr.request_no} ${wr.title}`.slice(0, 255), workRequestId: wr.id, divisionId: wr.handling_division_id, roleCode: grant ? grant.role_code : undefined,
    changedFields: ['brief_received'], before: { brief_received: old ? Boolean(Number(old.received)) : null }, after: { brief_received: received }, metadata: { side } }, t);
  return { received };
}

// PUT /work-requests/:id/brief-received { received: true | false }
async function set(user, id, body = {}) {
  if (!isAnswer(body.received)) throw E.badRequest('Say yes or not yet', ['received must be true or false']);
  return tx(async (t) => {
    const wr = await one(`SELECT * FROM work_requests WHERE ${isNaN(id) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL FOR UPDATE`, [id, user.tenantId], t);
    if (!wr) throw E.notFound('Work request');
    const side = await sideOf(user, wr, t);
    if (!side) throw E.forbidden('Only the managers and the creative users of this project can answer this', { code: 'SECURITY.SCOPE_VIOLATION', resourceType: 'work_request', resourceId: wr.id });
    if (!WORKING.includes(wr.status)) throw E.unprocessable('This can be answered while the project is open', 'PROJECT_NOT_OPEN');
    return record(t, { user, wr, side, received: body.received });
  });
}

// for the project and task pages. The requester never sees the name of a creative user
async function forProject(user, wr, { hideNames = false } = {}) {
  const rows = await select(`SELECT b.user_id, u.name, b.side, b.received, b.received_at, b.answered_at FROM brief_receipts b JOIN users u ON u.id = b.user_id
     WHERE b.work_request_id = ? ORDER BY b.side = 'artist', b.id`, [wr.id]);
  const open = WORKING.includes(wr.status);
  if (open) { // the people who have the project now and did not answer yet
    const now = await select(`SELECT x.user_id, u.name, x.side FROM (
        SELECT m.manager_user_id AS user_id, 'manager' AS side FROM work_request_managers m WHERE m.work_request_id = ? AND m.released_at IS NULL
        UNION SELECT ta.assignee_user_id, 'artist' FROM task_assignments ta JOIN tasks tk ON tk.id = ta.task_id AND tk.deleted_at IS NULL
          WHERE tk.work_request_id = ? AND ta.assignment_role = 'artist' AND ta.status IN ('PENDING','ACCEPTED')) x JOIN users u ON u.id = x.user_id ORDER BY x.side = 'artist', u.name`, [wr.id, wr.id]);
    const seen = new Set(rows.map((r) => Number(r.user_id)));
    for (const p of now) { if (seen.has(Number(p.user_id))) continue; seen.add(Number(p.user_id)); rows.push({ ...p, received: null, received_at: null, answered_at: null }); }
  }
  const mineRow = rows.find((r) => Number(r.user_id) === Number(user.id)) || null;
  const side = OPEN.includes(wr.status) ? await sideOf(user, wr) : null;
  const yes = (r) => (r.received === null ? null : Boolean(Number(r.received)));
  const mgrs = hideNames ? await rbac.managersAmong(rows.map((r) => r.user_id)) : null;
  return { show: open || rows.some((r) => r.received !== null),
    mine: side ? { can: open, received: mineRow ? yes(mineRow) : null, received_at: mineRow ? mineRow.received_at : null } : null,
    people: rows.map((r) => ({ name: mgrs && !mgrs.has(Number(r.user_id)) && r.side === 'artist' ? rbac.CREATIVE_TEAM : r.name, side: r.side, received: yes(r), received_at: r.received_at,
      me: Number(r.user_id) === Number(user.id) })) };
}

module.exports = { record, set, forProject, sideOf, isAnswer };
