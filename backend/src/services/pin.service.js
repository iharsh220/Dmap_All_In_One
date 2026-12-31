'use strict';
/*
 * Personal pins (D-031): a user pins work requests / tasks they are working on.
 * Pinned items come first in that user's lists. A user can only pin what they
 * may see (same scope rules as the lists). Max 50 pins per user.
 * Events: USER.PIN_ADDED / USER.PIN_REMOVED (audit_logs).
 */
const { one, select, exec, insert } = require('../utils/db');
const { E } = require('../utils/errors');
const rbac = require('./rbac.service');
const audit = require('./audit.service');
const myTurn = require('./myTurn.service');

const MAX_PINS = 50;
// URL name -> entity type
const TYPES = { 'work-requests': 'work_request', tasks: 'task' };

function typeOf(urlType) {
  const t = TYPES[urlType];
  if (!t) throw E.badRequest('Type must be work-requests or tasks');
  return t;
}

// the record, only if this user may see it (same rules as the list)
async function visible(user, type, id) {
  const key = isNaN(id) ? 'public_id' : 'id';
  if (type === 'work_request') {
    const f = await rbac.scopeFilter(user, 'work_request.view', 'wr', { wrDelegated: 'wr' });
    return one(`SELECT wr.id, wr.request_no AS no, wr.title FROM work_requests wr
                 WHERE wr.${key} = ? AND wr.tenant_id = ? AND wr.deleted_at IS NULL AND ${f.sql}`, [id, user.tenantId, ...f.params]);
  }
  const f = await rbac.scopeFilter(user, 'task.view', 'wr', { artistTaskAlias: 't', taskAlias: 't' });
  return one(`SELECT t.id, t.task_no AS no, t.title FROM tasks t JOIN work_requests wr ON wr.id = t.work_request_id
               WHERE t.${key} = ? AND t.tenant_id = ? AND t.deleted_at IS NULL AND ${f.sql}`, [id, user.tenantId, ...f.params]);
}

async function pin(user, urlType, id) {
  const type = typeOf(urlType);
  const rec = await visible(user, type, id);
  if (!rec) throw E.notFound(type === 'task' ? 'Task' : 'Work request');
  const had = await one('SELECT id FROM user_pins WHERE user_id = ? AND entity_type = ? AND entity_id = ?', [user.id, type, rec.id]);
  if (had) return { pinned: true, entityType: type, id: rec.id };
  const [{ n }] = await select('SELECT COUNT(*) AS n FROM user_pins WHERE user_id = ?', [user.id]);
  if (Number(n) >= MAX_PINS) throw E.unprocessable(`You can pin at most ${MAX_PINS} items. Unpin something first.`, 'PIN_LIMIT');
  await insert('user_pins', { tenant_id: user.tenantId, user_id: user.id, entity_type: type, entity_id: rec.id });
  await audit.logSafe('USER.PIN_ADDED', { entityType: type, entityId: rec.id, entityLabel: rec.no, ...(type === 'task' ? { taskId: rec.id } : { workRequestId: rec.id }) });
  return { pinned: true, entityType: type, id: rec.id };
}

async function unpin(user, urlType, id) {
  const type = typeOf(urlType);
  const key = isNaN(id) ? 'public_id' : 'id';
  const table = type === 'task' ? 'tasks' : 'work_requests';
  const rec = await one(`SELECT id FROM ${table} WHERE ${key} = ? AND tenant_id = ?`, [id, user.tenantId]);
  const n = rec ? (await exec('DELETE FROM user_pins WHERE user_id = ? AND entity_type = ? AND entity_id = ?', [user.id, type, rec.id])).affectedRows : 0;
  if (n) await audit.logSafe('USER.PIN_REMOVED', { entityType: type, entityId: rec.id, ...(type === 'task' ? { taskId: rec.id } : { workRequestId: rec.id }) });
  return { pinned: false, entityType: type, id: rec ? rec.id : null };
}

// my pins (only those I can still see), newest pin first
async function list(user) {
  const wf = await rbac.scopeFilter(user, 'work_request.view', 'wr', { wrDelegated: 'wr' });
  const tf = await rbac.scopeFilter(user, 'task.view', 'wr', { artistTaskAlias: 't', taskAlias: 't' });
  const [requests, tasks] = await Promise.all([
    select(`SELECT wr.id, wr.public_id, wr.request_no, wr.title, wr.status, ${require('../utils/phase').wrDeadlineSql('wr')} AS due_date, up.created_at AS pinned_at
              FROM user_pins up JOIN work_requests wr ON wr.id = up.entity_id
             WHERE up.user_id = ? AND up.entity_type = 'work_request' AND wr.deleted_at IS NULL AND ${wf.sql}
             ORDER BY up.id DESC`, [user.id, ...wf.params]),
    select(`SELECT t.id, t.public_id, t.task_no, t.title, t.status, ${require('./deadline.service').ROUND_SQL('t')} AS deadline, wr.request_no, up.created_at AS pinned_at,
                   t.current_revision_no, (SELECT c.public_id FROM change_requests c WHERE c.revision_id = t.current_revision_id AND c.deleted_at IS NULL LIMIT 1) AS change_public_id,
                   t.is_internal, t.legacy_closed -- item 153 / 164: the "Internal" tag
              FROM user_pins up JOIN tasks t ON t.id = up.entity_id JOIN work_requests wr ON wr.id = t.work_request_id
             WHERE up.user_id = ? AND up.entity_type = 'task' AND t.deleted_at IS NULL AND ${tf.sql}
             ORDER BY up.id DESC`, [user.id, ...tf.params]),
  ]);
  return { workRequests: requests, tasks };
}

// badge numbers for the menu: waiting for me, pinned, unread notifications
async function summary(user) {
  const wf = await rbac.scopeFilter(user, 'work_request.view', 'wr', { wrDelegated: 'wr' });
  const tf = await rbac.scopeFilter(user, 'task.view', 'wr', { artistTaskAlias: 't', taskAlias: 't' });
  const wt = await myTurn.workRequest(user, 'wr');
  const tt = await myTurn.task(user, 't', 'wr');
  const [[a], [b], [c], [d], [e]] = await Promise.all([
    select(`SELECT COUNT(*) AS n FROM work_requests wr WHERE wr.tenant_id = ? AND wr.deleted_at IS NULL AND ${wf.sql} AND ${wt.sql} = 1`,
      [user.tenantId, ...wf.params, ...wt.params]),
    select(`SELECT COUNT(*) AS n FROM tasks t JOIN work_requests wr ON wr.id = t.work_request_id
             WHERE t.tenant_id = ? AND t.deleted_at IS NULL AND ${tf.sql} AND ${tt.sql} = 1`, [user.tenantId, ...tf.params, ...tt.params]),
    // item 149: the same pins as the lists and the Pinned tabs (not deleted, still visible to me); before: every pin row
    select(`SELECT (SELECT COUNT(*) FROM user_pins up JOIN work_requests wr ON wr.id = up.entity_id
                     WHERE up.user_id = ? AND up.entity_type = 'work_request' AND wr.deleted_at IS NULL AND ${wf.sql})
                 + (SELECT COUNT(*) FROM user_pins up JOIN tasks t ON t.id = up.entity_id JOIN work_requests wr ON wr.id = t.work_request_id
                     WHERE up.user_id = ? AND up.entity_type = 'task' AND t.deleted_at IS NULL AND ${tf.sql}) AS n`,
      [user.id, ...wf.params, user.id, ...tf.params]),
    select("SELECT COUNT(*) AS n FROM notifications WHERE recipient_user_id = ? AND tenant_id = ? AND channel = 'in_app' AND read_at IS NULL AND cleared_at IS NULL", [user.id, user.tenantId]),
    // item 222: the Requests menu badge = the rows of the "Acceptance pending" tab (to accept + sent back for details), the same
    // filter as that list (phase acceptance_pending,details_needed); an accepted project waiting for tasks is not counted there
    select(`SELECT COUNT(*) AS n FROM work_requests wr WHERE wr.tenant_id = ? AND wr.deleted_at IS NULL AND ${wf.sql} AND wr.status IN ('REQUESTED','DEFERRED')`,
      [user.tenantId, ...wf.params]),
  ]);
  // item 58: unread comments on my work (badge on Profile / Comments)
  const unreadComments = await require('./commentFeed.service').unreadCount(user).catch(() => 0);
  const fbItems = (await require('./feedback.service').due(user).catch(() => ({ items: [] }))).items; // item 63 / 145
  const feedbackDue = fbItems.length; const feedbackPrompt = fbItems.filter((x) => x.prompt).length;
  const away = await require('./cover.service').awaySummary(user).catch(() => ({ away: null, covering: [], coverKey: '' })); // item 146
  return { myTurn: { workRequests: Number(a.n), tasks: Number(b.n) }, pendingRequests: Number(e.n), pinned: Number(c.n), unreadNotifications: Number(d.n), unreadComments, feedbackDue, feedbackPrompt, away: away.away, covering: away.covering, coverKey: away.coverKey,
    reviewBlocked: (await require('./reviewWait.service').blocked(user).catch(() => ({ items: [] }))).items.length, // item 161
    changeChecks: (await require('./changeCheck.service').pending(user).catch(() => ({ items: [] }))).items.length, // item 160
    // item 223: the What's new window is due at 09:00 (India) when D-Map is open (at most once a day)
    whatsNewDue: await require('./whatsNew.service').due(user).catch(() => 0),
    qcDue: await require('./qc.service').popupCount(user).catch(() => 0), rawFiles: (await require('./rawFile.service').waiting(user).catch(() => ({ total: 0 }))).total }; // item 105
}

// live updates for the app (D-035): badge numbers + my in-app notifications newer than afterId.
// Without afterId only the newest id is returned (first call: nothing old pops up).
async function updates(user, q = {}) {
  const s = await summary(user);
  const [{ latest }] = await select("SELECT COALESCE(MAX(id), 0) AS latest FROM notifications WHERE recipient_user_id = ? AND tenant_id = ? AND channel = 'in_app'",
    [user.id, user.tenantId]);
  const after = Number(q.afterId);
  const items = Number.isInteger(after) && after >= 0 && q.afterId !== undefined && q.afterId !== ''
    ? await select(`SELECT id, event_code, title, link_path, work_request_id, task_id, read_at, created_at FROM notifications
                     WHERE recipient_user_id = ? AND tenant_id = ? AND channel = 'in_app' AND id > ? ORDER BY id DESC LIMIT 10`, [user.id, user.tenantId, after])
    : [];
  // B-26: an open project / task page asks "did a step happen here?" (watch = id of the project); only a number, and only when I may see it
  let watch;
  if (Number(q.watch) > 0) {
    const wr = await require('../utils/db').one('SELECT * FROM work_requests WHERE id = ? AND tenant_id = ?', [Number(q.watch), user.tenantId]);
    const wrs = require('./workRequest.service');
    if (wr && await wrs.maySee(user, wr)) watch = { id: wr.id, step: wr.deleted_at ? 0 : await wrs.lastStep(wr.id) };
  }
  return { summary: s, latestId: Number(latest), items, ...(watch ? { watch } : {}) };
}

module.exports = { pin, unpin, list, summary, updates, MAX_PINS };
