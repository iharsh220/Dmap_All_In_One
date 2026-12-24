'use strict';
/*
 * Item 158 (user 2026-12-23): "Email logs visible for admin: which mail was sent to whom, sortable and filtered on project,
 * task, change, requester or Digilabs user, so the admin can see the status of the emails."
 * Answers: name + full email for the admin; every mail (sent, failed, waiting, and the ones not sent: mail off, bell only,
 * in CC ...); Excel download; the content of a mail; "Send again" for a failed mail.
 *
 * One row = one notifications row (one person, one event): its email part has the status of that row
 * (SENT / FAILED / PENDING + QUEUED = waiting / SKIPPED + skip_reason). SMTP attempts: notification_deliveries.
 * Logged: every search + export + opened mail (data_access_logs), "Send again" (JOB.RETRIED_MANUALLY, reason).
 * No table change.
 */
const ExcelJS = require('exceljs');
const { one, select } = require('../../utils/db');
const { E } = require('../../utils/errors');
const { paging } = require('../../utils/validate');
const rbac = require('../rbac.service');
const audit = require('../audit.service');

// what the admin reads for each status (SKIPPED: by its reason)
const LABEL = {
  SENT: 'Sent', FAILED: 'Failed', PENDING: 'Waiting', QUEUED: 'Waiting',
  mail_disabled: 'Not sent: mail is off', bell_only: 'Bell only (no email for this step)', pmt_in_app_only: 'Bell only (requester gets no email for this step)',
  in_cc: 'In CC of the team email', inactive_user: 'Not sent: user inactive', opted_out: 'Not sent: user turned it off',
  not_in_allow_list: 'Not sent: not in the test allow list', template_inactive: 'Not sent: email template switched off',
};
const labelOf = (r) => (r.status === 'SKIPPED' ? LABEL[r.skip_reason] || `Not sent: ${String(r.skip_reason || 'skipped').replace(/_/g, ' ')}` : LABEL[r.status] || r.status);
// the status filter of the page -> SQL
const STATUS = {
  sent: "n.status = 'SENT'", failed: "n.status = 'FAILED'", waiting: "n.status IN ('PENDING','QUEUED')",
  mail_off: "n.status = 'SKIPPED' AND n.skip_reason = 'mail_disabled'",
  bell_only: "n.status = 'SKIPPED' AND n.skip_reason IN ('bell_only','pmt_in_app_only')",
  in_cc: "n.status = 'SKIPPED' AND n.skip_reason = 'in_cc'",
  not_sent: "n.status = 'SKIPPED' AND n.skip_reason NOT IN ('mail_disabled','bell_only','pmt_in_app_only','in_cc')",
};
const SORT = { when: 'n.created_at', to: 'u.name', project: 'wr.request_no', task: 'tk.task_no', change: 'cr.change_no', requester: 'ru.name', status: 'n.status', event: 'n.event_code' };
const like = (v) => `%${String(v).trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const FROM = `FROM notifications n
  JOIN users u ON u.id = n.recipient_user_id
  LEFT JOIN work_requests wr ON wr.id = n.work_request_id
  LEFT JOIN users ru ON ru.id = wr.requester_user_id
  LEFT JOIN tasks tk ON tk.id = n.task_id
  LEFT JOIN change_requests cr ON cr.id = n.change_request_id`;
const COLS = `n.id, n.created_at, n.sent_at, n.event_code, n.title, n.status, n.skip_reason, n.outbox_job_id, n.source,
  u.id AS to_id, u.name AS to_name, u.email AS to_email,
  wr.id AS work_request_id, wr.public_id AS work_request_public_id, wr.request_no, wr.title AS project,
  ru.name AS requester_name, ru.email AS requester_email,
  tk.id AS task_id, tk.public_id AS task_public_id, tk.task_no, tk.title AS task, cr.change_no,
  (SELECT COUNT(*) FROM notification_deliveries d WHERE d.notification_id = n.id AND d.channel = 'email') AS tries,
  (SELECT d.error_message FROM notification_deliveries d WHERE d.notification_id = n.id AND d.channel = 'email' ORDER BY d.id DESC LIMIT 1) AS last_error,
  (SELECT d.smtp_code FROM notification_deliveries d WHERE d.notification_id = n.id AND d.channel = 'email' ORDER BY d.id DESC LIMIT 1) AS smtp_code`;

function where(actor, q) {
  const w = ['n.tenant_id = ?']; const p = [actor.tenantId];
  const day = (v) => (v ? new Date(String(v)) : null); // the page sends the India day as a UTC instant
  const from = day(q.from); const to = day(q.to);
  if (from && !Number.isNaN(from.getTime())) { w.push('n.created_at >= ?'); p.push(from); }
  if (to && !Number.isNaN(to.getTime())) { w.push('n.created_at <= ?'); p.push(to); }
  if (q.status) {
    if (!STATUS[q.status]) throw E.badRequest('Invalid filter', [`status: ${Object.keys(STATUS).join(', ')}`]);
    w.push(`(${STATUS[q.status]})`);
  }
  const text = (v, cols) => { if (v && String(v).trim()) { w.push(`(${cols.map((c) => `${c} LIKE ?`).join(' OR ')})`); cols.forEach(() => p.push(like(v))); } };
  text(q.person, ['u.name', 'u.email']); // the person who got it (a Digilabs user or a requester)
  text(q.requester, ['ru.name', 'ru.email']);
  text(q.project, ['wr.request_no', 'wr.title']);
  text(q.task, ['tk.task_no', 'tk.title']);
  text(q.change, ['cr.change_no']);
  text(q.event, ['n.event_code', 'n.title']);
  return { sql: w.join(' AND '), p };
}
const orderOf = (q) => `${SORT[q.sort] || SORT.when} ${String(q.dir || '').toLowerCase() === 'asc' ? 'ASC' : 'DESC'}, n.id DESC`;
const shape = (r) => ({ ...r, tries: Number(r.tries || 0), status_label: labelOf(r), can_resend: r.status === 'FAILED' && Boolean(r.outbox_job_id) });
const filtersOf = (q) => Object.fromEntries(['from', 'to', 'status', 'person', 'requester', 'project', 'task', 'change', 'event', 'sort', 'dir'].filter((k) => q[k]).map((k) => [k, String(q[k]).slice(0, 100)]));

// GET /admin/email-log
async function list(actor, q = {}) {
  const grant = await rbac.requireTenantScope(actor, 'job.view', { resourceType: 'email_log' });
  const { limit, offset } = paging(q);
  const w = where(actor, q);
  const [{ total }] = await select(`SELECT COUNT(*) AS total ${FROM} WHERE ${w.sql}`, w.p);
  const rows = await select(`SELECT ${COLS} ${FROM} WHERE ${w.sql} ORDER BY ${orderOf(q)} LIMIT ? OFFSET ?`, [...w.p, limit, offset]);
  await audit.logEvent('DATA.REPORT_VIEWED', { accessType: 'search', resourceType: 'email_log', recordCount: rows.length, filters: filtersOf(q), roleCode: grant.role_code });
  return { items: rows.map(shape), total: Number(total), limit, offset, statuses: Object.keys(STATUS) };
}

// GET /admin/email-log/:id : the row, every SMTP attempt and the mail as it is written (subject + body)
async function get(actor, id) {
  const grant = await rbac.requireTenantScope(actor, 'job.view', { resourceType: 'email_log', resourceId: id });
  const r = await one(`SELECT ${COLS}, n.body, n.link_path, n.template_code, n.tenant_id, n.payload ${FROM} WHERE n.id = ? AND n.tenant_id = ?`, [Number(id), actor.tenantId]);
  if (!r) throw E.notFound('Email');
  const attempts = await select(`SELECT attempt_no, status, smtp_code, error_message, duration_ms, attempted_at, provider_message_id
                                   FROM notification_deliveries WHERE notification_id = ? AND channel = 'email' ORDER BY attempt_no`, [r.id]); // item 163: email log = email tries only
  const vars = await one(`SELECT wr.request_no, wr.title AS project, wr.brand, wr.priority, tk.task_no, tk.title AS task,
                                 DATE_FORMAT(COALESCE(${require('../deadline.service').ROUND_SQL('tk')}, IF(tk.id IS NULL, ${require('../../utils/phase').wrDeadlineSql('wr')}, NULL)), '%d %b %Y') AS deadline, cr.change_no
                            FROM notifications x LEFT JOIN work_requests wr ON wr.id = x.work_request_id LEFT JOIN tasks tk ON tk.id = x.task_id
                            LEFT JOIN change_requests cr ON cr.id = x.change_request_id WHERE x.id = ?`, [r.id]);
  let content = null;
  try {
    const msg = await require('../mail.service').render(r, { name: r.to_name }, vars || {});
    content = msg ? { subject: msg.subject, html: require('../../email-templates').inlineImages(msg.html), text: msg.text } : null; // item 183: images shown
  } catch (_) { content = null; }
  let cc = [];
  try { const pl = r.payload ? (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) : {}; cc = Array.isArray(pl.cc) ? pl.cc : []; } catch (_) { cc = []; }
  await audit.logEvent('DATA.REPORT_VIEWED', { accessType: 'view', resourceType: 'email_log', resourceId: r.id, recordCount: 1, roleCode: grant.role_code });
  const rest = { ...r }; delete rest.payload; delete rest.tenant_id;
  return { ...shape(rest), cc, attempts, content, template_note: content ? 'Shown with the email template of today.' : 'No email is written for this step (bell only or template switched off): title and text only.' };
}

// GET /admin/email-log/export : the same filters, as an Excel file (max 20 000 rows)
const MAX = 20000;
async function exportXlsx(actor, q, res) {
  const grant = await rbac.requireTenantScope(actor, 'job.view', { resourceType: 'email_log' });
  const w = where(actor, q);
  const rows = (await select(`SELECT ${COLS} ${FROM} WHERE ${w.sql} ORDER BY ${orderOf(q)} LIMIT ?`, [...w.p, MAX + 1])).map(shape);
  const truncated = rows.length > MAX; if (truncated) rows.pop();
  await audit.logEvent('DATA.LIST_EXPORTED', { accessType: 'export', resourceType: 'email_log', recordCount: rows.length, filters: { ...filtersOf(q), truncated }, exportFormat: 'xlsx', roleCode: grant.role_code });
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Emails');
  const ist = (v) => (v ? new Date(v).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
  ws.columns = [['Made (IST)', 20], ['Sent (IST)', 20], ['To', 24], ['To email', 30], ['Mail', 50], ['Event', 30], ['Status', 34], ['Tries', 7], ['Error', 40],
    ['Project', 14], ['Project name', 34], ['Requester', 24], ['Requester email', 30], ['Task', 12], ['Task name', 30], ['Change', 12]].map(([header, width]) => ({ header, width }));
  ws.getRow(1).font = { bold: true };
  // cells starting with = + - @ would run as formulas in Excel: kept as text
  const safe = (v) => { const s = v === null || v === undefined ? '' : String(v); return /^[=+\-@]/.test(s) ? `'${s}` : s; };
  for (const r of rows) {
    ws.addRow([ist(r.created_at), ist(r.sent_at), r.to_name, r.to_email, r.title, r.event_code, r.status_label, r.tries, r.last_error, r.request_no, r.project,
      r.requester_name, r.requester_email, r.task_no, r.task, r.change_no].map((v, i) => (i === 7 ? v : safe(v))));
  }
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="dmap-emails-${stamp}.xlsx"`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Export-Rows', String(rows.length));
  res.setHeader('X-Export-Truncated', String(truncated));
  res.send(buf);
}

// POST /admin/email-log/:id/resend { reason } : a failed mail gets a fresh set of tries (the normal "retry" of its job, logged)
async function resend(actor, id, b = {}) {
  await rbac.requireTenantScope(actor, 'job.retry', { resourceType: 'email_log', resourceId: id }); // who first, then what
  const reason = String(b.reason || '').trim();
  if (!reason) throw E.badRequest('Write why you send it again', ['reason is required']);
  const n = await one('SELECT id, status, outbox_job_id FROM notifications WHERE id = ? AND tenant_id = ?', [Number(id), actor.tenantId]);
  if (!n) throw E.notFound('Email');
  if (n.status !== 'FAILED' || !n.outbox_job_id) throw E.unprocessable('Only a failed email can be sent again', 'NOT_FAILED');
  if (!require('../../config/env').mail.enabled) throw E.unprocessable('Email is switched off on this server (MAIL_DELIVERY_ENABLED=false)', 'MAIL_OFF');
  const job = await one('SELECT status, available_at FROM outbox_jobs WHERE id = ?', [n.outbox_job_id]);
  // FAILED = a try failed and the next one waits (sent again now); DEAD = no tries left. Queued / running = leave it.
  if (job && !['FAILED', 'DEAD'].includes(job.status)) throw E.conflict('D-Map is trying to send it right now. Look again in a few minutes.', 'STILL_TRYING');
  const out = await require('./jobs.service').retryOutbox(actor, n.outbox_job_id, { reason: `Email ${n.id} sent again: ${reason}`.slice(0, 255) });
  return { id: n.id, status: 'QUEUED', job: out };
}

module.exports = { list, get, exportXlsx, resend, LABEL, STATUS };
