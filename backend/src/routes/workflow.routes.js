'use strict';
const router = require('express').Router();
const h = require('../utils/handler');
const wrs = require('../services/workRequest.service');
const tasks = require('../services/task.service');
const rawFiles = require('../services/rawFile.service');
const qc = require('../services/qc.service');
const { select, exec } = require('../utils/db');

// --- work requests ------------------------------------------------------
router.get('/work-requests', h((req) => wrs.list(req.user, req.query)));
router.get('/work-requests/my-brands', h((req) => wrs.myBrands(req.user))); // item 175: own brands for the request form
router.get('/work-requests/filter-options', h((req) => wrs.filterOptions(req.user))); // item 119 (D3)
router.get('/work-requests/name-check', h((req) => wrs.nameCheck(req.user, req.query))); // item 215: same project name not allowed
router.post('/work-requests', h(async (req, res) => { res.status(201); return wrs.create(req.user, req.body || {}); }));
// item 105 (T1): a manager starts a project for a requester; the search of the form
router.post('/work-requests/for-requester', h(async (req, res) => { res.status(201); return wrs.createFor(req.user, req.body || {}); }));
router.get('/me/requesters', h((req) => require('../services/requester.service').search(req.user, req.query)));
router.get('/work-requests/:id', h((req) => wrs.get(req.user, req.params.id)));
router.put('/work-requests/:id', h((req) => wrs.update(req.user, req.params.id, req.body || {})));
router.put('/work-requests/:id/details', h((req) => wrs.update(req.user, req.params.id, req.body || {}, { byManager: true }))); // item 152 B: manager corrects details, reason required
// soft delete only (deleted_at), reason in the body or ?reason= (user 2026-12-08)
router.delete('/work-requests/:id', h((req) => wrs.remove(req.user, req.params.id, { reason: (req.body && req.body.reason) || req.query.reason })));
router.post('/work-requests/:id/transitions/:code', h((req) => wrs.transition(req.user, req.params.id, req.params.code, req.body || {})));
router.put('/work-requests/:id/brief-received', h((req) => require('../services/brief.service').set(req.user, req.params.id, req.body || {}))); // item 144
router.get('/work-requests/:id/assignees', h((req) => tasks.assignees(req.user, req.params.id, req.query)));
router.get('/work-requests/:id/task-types', h((req) => tasks.taskTypes(req.user, req.params.id, req.query))); // item 61
router.get('/work-requests/:id/activity', h((req) => wrs.activity(req.user, req.params.id, req.query)));
router.get('/work-requests/:id/task-managers', h((req) => tasks.taskManagers(req.user, req.params.id)));
router.post('/work-requests/:id/feedback', h((req) => require('../services/feedback.service').give(req.user, req.params.id, req.body || {}))); // item 63
router.post('/work-requests/:id/feedback/later', h((req) => require('../services/feedback.service').laterProject(req.user, req.params.id))); // item 145
router.post('/feedback-asks/:id', h((req) => require('../services/feedback.service').giveOutput(req.user, req.params.id, req.body || {})));
router.post('/feedback-asks/:id/later', h((req) => require('../services/feedback.service').laterOutput(req.user, req.params.id)));
// item 146: an admin / manager asks the requester by hand (old work)
router.get('/work-requests/:id/feedback/ask', h((req) => require('../services/feedback.service').askOptions(req.user, req.params.id)));
router.post('/work-requests/:id/feedback/ask', h((req) => require('../services/feedback.service').askByHand(req.user, req.params.id, req.body || {})));
router.get('/feedback/to-ask', h((req) => require('../services/feedback.service').askList(req.user, req.query)));
router.post('/feedback/ask', h((req) => require('../services/feedback.service').askMany(req.user, req.body || {})));
router.get('/me/feedback-due', h((req) => require('../services/feedback.service').due(req.user)));
router.get('/me/feedback', h((req) => require('../services/feedback.service').mine(req.user))); // item 90
// item 88: company holidays (everyone may read; the Super Admin adds / removes)
router.get('/holidays', h((req) => require('../services/holiday.service').list(req.user, req.query)));
router.post('/holidays', h(async (req, res) => { res.status(201); return require('../services/holiday.service').add(req.user, req.body || {}); }));
router.delete('/holidays/:id', h((req) => require('../services/holiday.service').remove(req.user, req.params.id)));
// item 168: the yearly list from Excel (sheets Regional + Optional): ?apply=1 saves, else a preview; the format / the list of a year
const holidayUpload = (req, res, next) => require('multer')({ storage: require('multer').memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 5, fieldSize: 200 } })
  .single('file')(req, res, (err) => next(err ? require('../utils/errors').E.badRequest(err.code === 'LIMIT_FILE_SIZE' ? 'The file is larger than 5 MB' : 'Upload one .xlsx file') : undefined));
router.post('/holidays/import', holidayUpload, h((req) => require('../services/holiday.service').importFile(req.user, req.file, { apply: ['1', 'true'].includes(String(req.query.apply || (req.body && req.body.apply) || '')) })));
router.get('/holidays/template', h((req, res) => require('../services/holiday.service').template(req.user, req.query, res)));
router.post('/work-requests/:id/transfer', h((req) => wrs.transfer(req.user, req.params.id, req.body || {}))); // item 65
router.post('/work-requests/:id/forward', h((req) => tasks.forwardMany(req.user, req.params.id, req.body || {})));
router.post('/work-requests/:id/tasks', h(async (req, res) => { res.status(201); return tasks.create(req.user, req.params.id, req.body || {}); }));
// item 78: task templates (a ready set of tasks for the project's team)
const tpls = () => require('../services/taskTemplate.service');
router.get('/work-requests/:id/task-templates', h((req) => tpls().list(req.user, req.params.id)));
router.post('/work-requests/:id/task-templates', h(async (req, res) => { res.status(201); return tpls().save(req.user, req.params.id, req.body || {}); }));
router.post('/work-requests/:id/tasks/from-template', h(async (req, res) => { res.status(201); return tpls().use(req.user, req.params.id, req.body || {}); }));
router.delete('/task-templates/:templateId', h((req) => tpls().remove(req.user, req.params.templateId)));
// item 98: the Task templates page (templates kept without a project)
router.get('/task-templates', h((req) => tpls().listAll(req.user, req.query)));
router.get('/task-templates/task-types', h((req) => tpls().typesOf(req.user, req.query.divisionId)));
router.get('/task-templates/:templateId', h((req) => tpls().getOne(req.user, req.params.templateId)));
router.post('/task-templates', h(async (req, res) => { res.status(201); return tpls().create(req.user, req.body || {}); }));
router.put('/task-templates/:templateId', h((req) => tpls().update(req.user, req.params.templateId, req.body || {})));

// --- tasks ---------------------------------------------------------------
router.get('/tasks', h((req) => tasks.list(req.user, req.query)));
router.get('/tasks/:id', h((req) => tasks.get(req.user, req.params.id)));
router.get('/changes/:changeId', h((req) => require('../services/change.service').get(req.user, req.params.changeId))); // item 96: one change
router.get('/tasks/:id/submit-form', h((req) => tasks.submitForm(req.user, req.params.id)));
router.put('/tasks/:id/links', h((req) => require('../services/links.service').update(req.user, req.params.id, req.body || {}))); // item 73
router.put('/tasks/:id/deadline', h((req) => require('../services/deadline.service').change(req.user, req.params.id, req.body || {}))); // item 105
router.delete('/tasks/:id', h((req) => tasks.remove(req.user, req.params.id, { reason: (req.body && req.body.reason) || req.query.reason })));
router.post('/tasks/:id/transitions/:code', h((req) => tasks.transition(req.user, req.params.id, req.params.code,
  { ...(req.body || {}), idempotencyKey: req.get('Idempotency-Key') || undefined })));
// item 47: QC questions about the client (creative side only)
router.get('/qc/pending', h((req) => qc.pending(req.user)));
router.get('/tasks/:id/qc', h((req) => qc.forTask(req.user, req.params.id)));
router.post('/tasks/:id/qc', h((req) => qc.answer(req.user, req.params.id, req.body || {})));
router.put('/tasks/:id/details', h((req) => tasks.editTask(req.user, req.params.id, req.body || {}))); // item 153 / 156: "Edit task"
router.get('/me/review-block', h((req) => require('../services/reviewWait.service').blocked(req.user))); // item 161
router.post('/tasks/:id/review-extra-days', h((req) => require('../services/reviewWait.service').extend(req.user, req.params.id, req.body || {}))); // item 161
router.get('/me/change-checks', h((req) => require('../services/changeCheck.service').pending(req.user))); // item 160
router.post('/changes/:changeId/requester-check', h((req) => require('../services/changeCheck.service').answer(req.user, req.params.changeId, req.body || {}))); // item 160
router.post('/changes/:changeId/dispute-decision', h((req) => require('../services/changeCheck.service').decide(req.user, req.params.changeId, req.body || {}))); // item 160
router.put('/changes/:changeId/details', h(async (req) => { // item 153: "Edit change"
  const cr = await require('../services/change.service').find(req.user, req.params.changeId);
  return tasks.editChange(req.user, cr.revision_id, req.body || {}, { needReason: true });
}));
router.put('/tasks/:id/complexity', h((req) => tasks.setComplexity(req.user, req.params.id, req.body || {}))); // item 46
// item 49: raw file (side request, the task does not move)
router.post('/tasks/:id/raw-file/answer', h((req) => rawFiles.answer(req.user, req.params.id, req.body || {})));
router.get('/me/raw-files', h((req) => rawFiles.waiting(req.user))); // item 105 (U19)
router.post('/tasks/:id/raw-file/opened', h((req) => rawFiles.opened(req.user, req.params.id)));
router.post('/tasks/:id/qc/later', h((req) => qc.later(req.user, req.params.id))); // item 105 (U18)
router.post('/tasks/:id/raw-file/share', h((req) => rawFiles.share(req.user, req.params.id, req.body || {})));

// --- state machine (for the UI: badges, buttons) -------------------------
router.get('/workflow', h(async () => ({
  states: await select('SELECT entity_type, code, label, is_initial, is_terminal, waiting_on, badge_color, sort_order FROM workflow_states ORDER BY entity_type, sort_order'),
  transitions: await select(`SELECT entity_type, transition_code, from_state, to_state, permission_code, actor_kind, requires_reason
                               FROM workflow_transitions WHERE permission_code IS NOT NULL ORDER BY entity_type, id`),
})));

// --- my notifications (bell) ----------------------------------------------
router.get('/notifications', h(async (req) => {
  const rows = await select(`SELECT id, event_code, title, body, link_path, work_request_id, task_id, status, read_at, created_at, recipient_user_id, correlation_id
                               FROM notifications WHERE recipient_user_id = ? AND tenant_id = ? AND channel = 'in_app' AND cleared_at IS NULL ORDER BY id DESC LIMIT ?`,
  [req.user.id, req.user.tenantId, Math.min(Number(req.query.limit) || 30, 100)]);
  // item 163 (user 2026-12-23): each item also has `card` = task name / project - IDs / what happened / due · priority · by / extra (same as the alert)
  const cards = await require('../services/notifyCard.service').cards(rows);
  return { items: rows.map(({ body: _b, recipient_user_id: _r, correlation_id: _c, ...n }) => ({ ...n, card: cards.get(Number(n.id)) || null })) };
}));
router.post('/notifications/:id/read', h(async (req) => {
  const r = await exec(`UPDATE notifications SET read_at = COALESCE(read_at, UTC_TIMESTAMP(3)) WHERE id = ? AND recipient_user_id = ?`,
    [req.params.id, req.user.id]);
  return { ok: r.affectedRows === 1 };
}));

// mark every notification of mine as read (bell: "Mark all read")
router.post('/notifications/read-all', h(async (req) => {
  const r = await exec(`UPDATE notifications SET read_at = UTC_TIMESTAMP(3)
                         WHERE recipient_user_id = ? AND tenant_id = ? AND channel = 'in_app' AND read_at IS NULL`, [req.user.id, req.user.tenantId]);
  return { marked: r.affectedRows };
}));

// 103.8 (user 2026-12-17): "Clear all" / clear one. The row stays in the database (admin, logs, no second reminder); my bell no longer shows it.
// upToId = the newest one the person saw: a notification that arrives in the same moment is not lost.
const clearMine = async (req, where, params, meta) => {
  const r = await exec(`UPDATE notifications SET cleared_at = UTC_TIMESTAMP(3), read_at = COALESCE(read_at, UTC_TIMESTAMP(3))
                         WHERE recipient_user_id = ? AND tenant_id = ? AND channel = 'in_app' AND cleared_at IS NULL AND ${where}`, [req.user.id, req.user.tenantId, ...params]);
  if (r.affectedRows) {
    await require('../services/audit.service').logSafe('NOTIFICATION.CLEARED', { action: 'clear', entityType: 'user', entityId: req.user.id,
      entityLabel: req.user.name, metadata: { cleared: r.affectedRows, ...meta } });
  }
  return { cleared: r.affectedRows };
};
router.post('/notifications/clear-all', h((req) => {
  const upTo = Number((req.body || {}).upToId);
  return Number.isInteger(upTo) && upTo > 0 ? clearMine(req, 'id <= ?', [upTo], { up_to_id: upTo }) : clearMine(req, '1 = 1', [], {});
}));
router.post('/notifications/:id/clear', h((req) => clearMine(req, 'id = ?', [Number(req.params.id) || 0], { notification_id: Number(req.params.id) || null })));

module.exports = router;
