'use strict';
/*
 * Admin log viewer (docs/LOG_VIEWER.md).
 *   audit        audit_logs          audit.view. Division-scoped managers see only their
 *                                    divisions and no sensitive events.
 *   auth         auth_events         security_log.view, tenant scope
 *   security     security_events     〃
 *   api          api_request_logs    〃
 *   errors       error_logs          〃  (stack only in the detail)
 *   data-access  data_access_logs    〃  (who opened / downloaded / exported what)
 *   client       client_events       〃
 * Every list / detail / summary / export is itself logged (DATA.*_LOG_VIEWED /
 * DATA.AUDIT_LOG_EXPORTED), so "who looked at the logs" can always be answered.
 * If that row cannot be written, nothing is shown.
 * Read-only: DB triggers keep the log tables append-only anyway.
 * Times in and out are UTC. Default window: last 7 days, max 366 days.
 */
const { one, select, exec, tx } = require('../../utils/db');
const { E } = require('../../utils/errors');
const { checker, paging } = require('../../utils/validate');
const rbac = require('../rbac.service');
const audit = require('../audit.service');

const DAY = 86400000;
const MAX_EXPORT = 10000;

// filter name in the query string -> column ([column, 'int'] for numbers)
const KINDS = {
  audit: {
    table: 'audit_logs', perm: 'audit.view', viewEvent: 'DATA.AUDIT_LOG_VIEWED', resource: 'audit_log', userCol: 'actor_user_id',
    filters: { eventCode: 'event_code', category: 'category', outcome: 'outcome', severity: 'severity', actorType: 'actor_type',
      actorUserId: ['actor_user_id', 'int'], entityType: 'entity_type', entityId: ['entity_id', 'int'], workRequestId: ['work_request_id', 'int'],
      taskId: ['task_id', 'int'], divisionId: ['division_id', 'int'], projectId: ['project_id', 'int'], correlationId: 'correlation_id', errorCode: 'error_code' },
    search: ['x.entity_label', 'x.reason', 'x.actor_name'],
    list: `x.id, x.occurred_at, x.event_code, x.category, x.action, x.outcome, x.severity, x.actor_type, x.actor_user_id, x.actor_name,
           x.actor_role_code, x.actor_scope_type, x.actor_scope_id, x.entity_type, x.entity_id, x.entity_public_id, x.entity_label,
           x.division_id, x.project_id, x.work_request_id, x.task_id, x.reason, x.changed_fields, x.error_code, x.correlation_id,
           x.ip_address, x.http_method, x.http_route, x.source`,
    json: ['changed_fields', 'before_data', 'after_data', 'metadata'],
  },
  auth: {
    table: 'auth_events', perm: 'security_log.view', viewEvent: 'DATA.SECURITY_LOG_VIEWED', resource: 'auth_log', userCol: 'user_id',
    filters: { eventCode: 'event_code', outcome: 'outcome', userId: ['user_id', 'int'], failureReason: 'failure_reason', ip: 'ip_address',
      authMethod: 'auth_method', correlationId: 'correlation_id' },
    search: ['x.email_attempted'],
    list: 'x.id, x.occurred_at, x.event_code, x.outcome, x.user_id, x.email_attempted, x.failure_reason, x.session_id, x.auth_method, x.ip_address, x.user_agent, x.correlation_id',
    json: ['metadata'],
  },
  security: {
    table: 'security_events', perm: 'security_log.view', viewEvent: 'DATA.SECURITY_LOG_VIEWED', resource: 'security_log', userCol: 'user_id',
    filters: { eventCode: 'event_code', severity: 'severity', userId: ['user_id', 'int'], ip: 'ip_address', permissionCode: 'permission_code',
      resourceType: 'resource_type', resourceId: ['resource_id', 'int'], route: 'http_route', correlationId: 'correlation_id' },
    search: [],
    list: 'x.id, x.occurred_at, x.event_code, x.severity, x.user_id, x.ip_address, x.http_method, x.http_route, x.permission_code, x.resource_type, x.resource_id, x.correlation_id',
    json: ['details'],
  },
  api: {
    table: 'api_request_logs', perm: 'security_log.view', viewEvent: 'DATA.SECURITY_LOG_VIEWED', resource: 'api_log', userCol: 'user_id',
    filters: { method: 'http_method', route: 'http_route', status: ['status_code', 'int'], userId: ['user_id', 'int'], ip: 'ip_address',
      errorCode: 'error_code', requestId: 'request_id', correlationId: 'correlation_id' },
    search: ['x.http_path'],
    list: `x.id, x.occurred_at, x.request_id, x.correlation_id, x.user_id, x.http_method, x.http_route, x.http_path, x.query_keys, x.status_code,
           x.duration_ms, x.request_bytes, x.response_bytes, x.ip_address, x.error_code, x.server_host`,
    json: [],
  },
  errors: {
    table: 'error_logs', perm: 'security_log.view', viewEvent: 'DATA.SECURITY_LOG_VIEWED', resource: 'error_log', userCol: 'user_id',
    filters: { level: 'level', source: 'source', errorCode: 'error_code', errorClass: 'error_class', fingerprint: 'fingerprint',
      userId: ['user_id', 'int'], route: 'http_route', requestId: 'request_id', correlationId: 'correlation_id' },
    search: ['x.message'],
    list: 'x.id, x.occurred_at, x.level, x.source, x.error_code, x.error_class, x.message, x.user_id, x.http_method, x.http_route, x.request_id, x.correlation_id, x.server_host, x.fingerprint',
    json: [],
  },
  'data-access': {
    table: 'data_access_logs', perm: 'security_log.view', viewEvent: 'DATA.SECURITY_LOG_VIEWED', resource: 'data_access_log', userCol: 'user_id',
    filters: { eventCode: 'event_code', accessType: 'access_type', outcome: 'outcome', userId: ['user_id', 'int'], resourceType: 'resource_type',
      resourceId: ['resource_id', 'int'], workRequestId: ['work_request_id', 'int'], taskId: ['task_id', 'int'], divisionId: ['division_id', 'int'],
      correlationId: 'correlation_id' },
    search: [],
    list: `x.id, x.occurred_at, x.event_code, x.access_type, x.outcome, x.user_id, x.user_role_code, x.resource_type, x.resource_id, x.division_id,
           x.work_request_id, x.task_id, x.record_count, x.export_format, x.filters, x.bytes_sent, x.ip_address, x.correlation_id`,
    json: ['filters'],
  },
  client: {
    table: 'client_events', perm: 'security_log.view', viewEvent: 'DATA.SECURITY_LOG_VIEWED', resource: 'client_log', userCol: 'user_id',
    filters: { eventName: 'event_name', userId: ['user_id', 'int'] },
    search: ['x.page_path'],
    list: 'x.id, x.occurred_at, x.received_at, x.user_id, x.session_id, x.event_name, x.page_path, x.element, x.viewport, x.details, x.ip_address',
    json: ['details'],
  },
};

const parseJson = (v) => { if (v == null || typeof v !== 'string') return v; try { return JSON.parse(v); } catch (_) { return v; } };
const shape = (kind, row) => { for (const c of KINDS[kind].json) if (c in row) row[c] = parseJson(row[c]); return row; };

function kindOf(kind) {
  if (!Object.prototype.hasOwnProperty.call(KINDS, kind)) throw E.notFound(`Log type "${String(kind).slice(0, 40)}"`);
  return KINDS[kind];
}

// 'YYYY-MM-DD' or ISO time; a date-only "to" means the end of that day (UTC)
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
function parseWhen(v, field, endOfDay) {
  const s = String(v).trim();
  const d = DATE_ONLY.test(s) ? new Date(`${s}T00:00:00.000Z`) : new Date(s);
  if (Number.isNaN(d.getTime())) throw E.badRequest('Invalid filter', [`${field}: date or ISO time (UTC) expected`]);
  return endOfDay && DATE_ONLY.test(s) ? new Date(d.getTime() + DAY - 1) : d;
}
function timeWindow(q) {
  const to = q.to ? parseWhen(q.to, 'to', true) : new Date();
  const from = q.from ? parseWhen(q.from, 'from') : new Date(to.getTime() - 7 * DAY);
  if (from > to) throw E.badRequest('Invalid filter', ['from: must be before to']);
  if (to - from > 366 * DAY) throw E.badRequest('Invalid filter', ['from/to: at most 366 days at once']);
  return { from, to };
}

// who may read what: { grant, divisions (null = all), platform, sensitiveOk }
async function access(actor, k) {
  if (k.perm === 'audit.view') {
    const divisions = await rbac.visibleDivisions(actor, 'audit.view'); // 403 (logged) without any grant
    const list = await rbac.grants(actor, 'audit.view');
    const grant = list.find((g) => g.scope_type === 'platform') || list.find((g) => g.scope_type === 'tenant') || list[0];
    return { grant, divisions, platform: grant.scope_type === 'platform', sensitiveOk: divisions === null };
  }
  const grant = await rbac.requireTenantScope(actor, k.perm, { resourceType: k.resource });
  return { grant, divisions: null, platform: grant.scope_type === 'platform', sensitiveOk: true };
}

function buildWhere(kind, k, acc, actor, q, { withWindow = true } = {}) {
  const where = []; const p = [];
  // platform admins also see rows without a tenant (process start, platform jobs)
  if (acc.platform) { where.push('(x.tenant_id = ? OR x.tenant_id IS NULL)'); p.push(actor.tenantId); } else { where.push('x.tenant_id = ?'); p.push(actor.tenantId); }
  let win = null;
  if (withWindow) { win = timeWindow(q); where.push('x.occurred_at BETWEEN ? AND ?'); p.push(win.from, win.to); }
  const errs = [];
  for (const [name, def] of Object.entries(k.filters)) {
    if (q[name] === undefined || q[name] === '') continue;
    const [col, type] = Array.isArray(def) ? def : [def, 'str'];
    // comma list = any of these values
    const vals = String(q[name]).split(',').map((s) => s.trim()).filter(Boolean).slice(0, 50);
    if (!vals.length) continue;
    if (type === 'int' && vals.some((v) => !/^\d{1,18}$/.test(v))) { errs.push(`${name}: number expected`); continue; }
    if (vals.some((v) => v.length > 255)) { errs.push(`${name}: too long`); continue; }
    where.push(vals.length === 1 ? `x.${col} = ?` : `x.${col} IN (${vals.map(() => '?').join(',')})`);
    p.push(...vals.map((v) => (type === 'int' ? Number(v) : v)));
  }
  // B-01 (Dashboard > Logs): a person by name or email, a project by its number
  if (q.person) {
    const s = `%${String(q.person).trim().slice(0, 100).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    where.push(`x.${k.userCol} IN (SELECT pu.id FROM users pu WHERE pu.tenant_id = ? AND (pu.name LIKE ? OR pu.email LIKE ?))`); p.push(actor.tenantId, s, s);
  }
  if (q.project) {
    if (!k.filters.workRequestId) errs.push('project: not possible for this log');
    else { where.push('x.work_request_id IN (SELECT pw.id FROM work_requests pw WHERE pw.tenant_id = ? AND (pw.request_no = ? OR pw.public_id = ?))'); p.push(actor.tenantId, String(q.project).trim().slice(0, 60), String(q.project).trim().slice(0, 60)); }
  }
  if (kind === 'api' && q.statusClass) {
    const c = String(q.statusClass).toLowerCase();
    if (!/^[1-5]xx$/.test(c)) errs.push('statusClass: 2xx / 3xx / 4xx / 5xx');
    else { where.push('x.status_code BETWEEN ? AND ?'); p.push(Number(c[0]) * 100, Number(c[0]) * 100 + 99); }
  }
  if (kind === 'api' && q.minMs !== undefined && q.minMs !== '') {
    if (!/^\d{1,7}$/.test(String(q.minMs))) errs.push('minMs: number expected');
    else { where.push('x.duration_ms >= ?'); p.push(Number(q.minMs)); }
  }
  if (q.q && k.search.length) {
    const s = `%${String(q.q).trim().slice(0, 100).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    where.push(`(${k.search.map((c) => `${c} LIKE ?`).join(' OR ')})`);
    k.search.forEach(() => p.push(s));
  }
  if (errs.length) throw E.badRequest('Invalid filter', errs);
  if (kind === 'audit') {
    if (acc.divisions) {
      if (!acc.divisions.length) where.push('1 = 0');
      else { where.push(`x.division_id IN (${acc.divisions.map(() => '?').join(',')})`); p.push(...acc.divisions); }
    }
    if (!acc.sensitiveOk) where.push('x.event_code NOT IN (SELECT code FROM audit_event_types WHERE is_sensitive = 1)');
  }
  return { where: where.join(' AND '), p, win };
}

// filters as stored in the "who viewed" row (short values only)
function filtersOf(k, q, win) {
  const f = {};
  for (const n of [...Object.keys(k.filters), 'q', 'person', 'project', 'statusClass', 'minMs', 'limit', 'offset', 'format']) {
    if (q[n] !== undefined && q[n] !== '') f[n] = String(q[n]).slice(0, 100);
  }
  if (win) { f.from = win.from.toISOString(); f.to = win.to.toISOString(); }
  return f;
}

async function logView(k, acc, { recordCount, filters, resourceId = null, accessType = 'search', exportFormat = null, event = k.viewEvent }) {
  // logEvent (not logSafe): if this row cannot be written the request fails and nothing is shown
  await audit.logEvent(event, { accessType, resourceType: k.resource, resourceId, recordCount, filters, exportFormat, roleCode: acc.grant.role_code });
}

// ------------------------------------------------------------------ list
async function list(actor, kind, q = {}) {
  const k = kindOf(kind);
  const acc = await access(actor, k);
  const { limit, offset } = paging(q);
  const w = buildWhere(kind, k, acc, actor, q);
  const [{ total }] = await select(`SELECT COUNT(*) AS total FROM ${k.table} x WHERE ${w.where}`, w.p);
  const rows = await select(`SELECT ${k.list}, u.name AS user_name, u.email AS user_email FROM ${k.table} x
                               LEFT JOIN users u ON u.id = x.${k.userCol}
                              WHERE ${w.where} ORDER BY x.occurred_at DESC, x.id DESC LIMIT ? OFFSET ?`, [...w.p, limit, offset]);
  await logView(k, acc, { recordCount: rows.length, filters: filtersOf(k, q, w.win) });
  return { items: rows.map((r) => shape(kind, r)), total: Number(total), limit, offset, from: w.win.from, to: w.win.to };
}

// ------------------------------------------------------------------ detail
async function get(actor, kind, id) {
  const k = kindOf(kind);
  const acc = await access(actor, k);
  const w = buildWhere(kind, k, acc, actor, {}, { withWindow: false });
  const row = await one(`SELECT x.*, u.name AS user_name, u.email AS user_email FROM ${k.table} x LEFT JOIN users u ON u.id = x.${k.userCol}
                          WHERE x.id = ? AND ${w.where}`, [id, ...w.p]);
  if (!row) throw E.notFound('Log entry');
  await logView(k, acc, { recordCount: 1, resourceId: id, accessType: 'view', filters: { id } });
  shape(kind, row);
  if (kind === 'audit') {
    // what else the same request / job wrote (only for tenant-wide viewers)
    row.related = row.correlation_id && !acc.divisions
      ? await select(`SELECT id, occurred_at, event_code, entity_type, entity_id, entity_label FROM audit_logs
                       WHERE correlation_id = ? AND tenant_id = ? AND id <> ? ORDER BY id LIMIT 50`, [row.correlation_id, actor.tenantId, id])
      : [];
  }
  return row;
}

// ------------------------------------------------------------------ export (audit)
const CSV_COLS = ['id', 'occurred_at', 'event_code', 'category', 'outcome', 'severity', 'actor_type', 'actor_user_id', 'actor_name', 'actor_role_code',
  'entity_type', 'entity_id', 'entity_label', 'division_id', 'work_request_id', 'task_id', 'reason', 'changed_fields', 'ip_address', 'http_route', 'correlation_id'];
// quoted cells; text starting with = + - @ gets a leading ' so Excel never runs it as a formula
function cell(v) {
  if (v == null) return '';
  let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function exportAudit(actor, q, res) {
  const k = KINDS.audit;
  const format = String(q.format || 'csv').toLowerCase();
  if (!['csv', 'json'].includes(format)) throw E.badRequest('Invalid filter', ['format: csv or json']);
  const grant = await rbac.requireTenantScope(actor, 'audit.export', { resourceType: 'audit_log' });
  const acc = { grant, divisions: null, platform: grant.scope_type === 'platform', sensitiveOk: true };
  const w = buildWhere('audit', k, acc, actor, q);
  const rows = await select(`SELECT ${k.list}, x.before_data, x.after_data, x.metadata FROM ${k.table} x WHERE ${w.where}
                              ORDER BY x.occurred_at, x.id LIMIT ?`, [...w.p, MAX_EXPORT + 1]);
  const truncated = rows.length > MAX_EXPORT;
  if (truncated) rows.pop();
  await logView(k, acc, { recordCount: rows.length, filters: { ...filtersOf(k, q, w.win), truncated }, accessType: 'export',
    exportFormat: format, event: 'DATA.AUDIT_LOG_EXPORTED' });
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
  res.setHeader('Content-Disposition', `attachment; filename="audit-log-${stamp}.${format}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Export-Rows', String(rows.length));
  res.setHeader('X-Export-Truncated', String(truncated));
  if (format === 'json') {
    res.type('application/json').send(JSON.stringify({ from: w.win.from, to: w.win.to, truncated, items: rows.map((r) => shape('audit', r)) }));
    return;
  }
  const lines = [CSV_COLS.join(',')];
  for (const r of rows) lines.push(CSV_COLS.map((c) => cell(c === 'changed_fields' ? parseJson(r[c]) : r[c])).join(','));
  // BOM so Excel opens UTF-8 names correctly
  res.type('text/csv; charset=utf-8').send(`﻿${lines.join('\r\n')}\r\n`);
}

// ------------------------------------------------------------------ summary (security dashboard)
async function summary(actor, q = {}) {
  const grant = await rbac.requireTenantScope(actor, 'security_log.view', { resourceType: 'security_log' });
  const hours = Math.min(Math.max(Math.floor(Number(q.hours)) || 24, 1), 24 * 31);
  const since = new Date(Date.now() - hours * 3600000);
  const T = actor.tenantId;
  const [logins] = await select(`SELECT SUM(event_code = 'AUTH.LOGIN_SUCCEEDED') ok, SUM(event_code = 'AUTH.LOGIN_FAILED') failed,
                                        SUM(event_code = 'AUTH.ACCOUNT_LOCKED') locked,
                                        COUNT(DISTINCT CASE WHEN event_code = 'AUTH.LOGIN_FAILED' THEN ip_address END) failed_ips
                                   FROM auth_events WHERE tenant_id = ? AND occurred_at >= ?`, [T, since]);
  const topFailed = await select(`SELECT email_attempted, failure_reason, COUNT(*) n, MAX(occurred_at) last_at FROM auth_events
                                   WHERE tenant_id = ? AND event_code = 'AUTH.LOGIN_FAILED' AND occurred_at >= ?
                                   GROUP BY email_attempted, failure_reason ORDER BY n DESC LIMIT 10`, [T, since]);
  const security = await select(`SELECT event_code, COUNT(*) n, MAX(occurred_at) last_at FROM security_events
                                  WHERE tenant_id = ? AND occurred_at >= ? GROUP BY event_code ORDER BY n DESC`, [T, since]);
  const [api] = await select(`SELECT COUNT(*) total, SUM(status_code BETWEEN 400 AND 499) c4xx, SUM(status_code >= 500) c5xx,
                                     ROUND(AVG(duration_ms)) avg_ms, MAX(duration_ms) max_ms
                                FROM api_request_logs WHERE tenant_id = ? AND occurred_at >= ?`, [T, since]);
  const slowRoutes = await select(`SELECT http_method, http_route, COUNT(*) n, ROUND(AVG(duration_ms)) avg_ms, MAX(duration_ms) max_ms
                                     FROM api_request_logs WHERE tenant_id = ? AND occurred_at >= ? AND http_route IS NOT NULL
                                    GROUP BY http_method, http_route HAVING COUNT(*) >= 3 ORDER BY avg_ms DESC LIMIT 5`, [T, since]);
  const errors = await select(`SELECT fingerprint, MAX(error_class) error_class, MAX(source) source, COUNT(*) n, MAX(occurred_at) last_at,
                                      MAX(LEFT(message, 300)) sample_message
                                 FROM error_logs WHERE (tenant_id = ? OR tenant_id IS NULL) AND occurred_at >= ?
                                GROUP BY fingerprint ORDER BY n DESC LIMIT 10`, [T, since]);
  const outbox = await select("SELECT status, COUNT(*) n FROM outbox_jobs WHERE tenant_id = ? AND status IN ('PENDING','FAILED','DEAD') GROUP BY status", [T]);
  const [jobs] = await select(`SELECT COUNT(*) runs, SUM(r.status = 'FAILED') failed FROM scheduled_job_runs r JOIN scheduled_jobs j ON j.id = r.scheduled_job_id
                                WHERE (j.tenant_id = ? OR j.tenant_id IS NULL) AND r.started_at >= ?`, [T, since]);
  const num = (o) => Object.fromEntries(Object.entries(o || {}).map(([a, b]) => [a, Number(b || 0)]));
  await audit.logEvent('DATA.SECURITY_LOG_VIEWED', { accessType: 'view', resourceType: 'log_summary', recordCount: 1, filters: { hours }, roleCode: grant.role_code });
  return {
    hours, since,
    logins: { ...num(logins), topFailed },
    security,
    api: { ...num(api), slowRoutes },
    errors,
    jobs: { outbox: { PENDING: 0, FAILED: 0, DEAD: 0, ...Object.fromEntries(outbox.map((o) => [o.status, Number(o.n)])) },
      scheduledRuns: Number(jobs.runs || 0), scheduledFailed: Number(jobs.failed || 0) },
  };
}

// ------------------------------------------------------------------ event catalog (filter dropdown)
async function eventTypes(actor) {
  const divisions = await rbac.visibleDivisions(actor, 'audit.view');
  const rows = await select(`SELECT code, category, description, severity, log_table, is_sensitive FROM audit_event_types
                              WHERE is_active = 1 ${divisions ? 'AND is_sensitive = 0' : ''} ORDER BY category, code`);
  return { items: rows.map((r) => ({ ...r, is_sensitive: Boolean(r.is_sensitive) })) };
}

// ------------------------------------------------------------------ retention
async function retention(actor) {
  await rbac.requireTenantScope(actor, 'audit.view', { resourceType: 'log_retention' });
  const rows = await select(`SELECT p.log_table, p.retain_days, p.legal_hold, p.batch_size, p.last_purged_at, p.updated_by, p.updated_at,
                                    (SELECT r.rows_deleted FROM log_purge_runs r WHERE r.tenant_id = p.tenant_id AND r.log_table = p.log_table ORDER BY r.id DESC LIMIT 1) AS last_rows_deleted,
                                    (SELECT r.status FROM log_purge_runs r WHERE r.tenant_id = p.tenant_id AND r.log_table = p.log_table ORDER BY r.id DESC LIMIT 1) AS last_status
                               FROM log_retention_policies p WHERE p.tenant_id = ? ORDER BY p.log_table`, [actor.tenantId]);
  return { items: rows.map((r) => ({ ...r, legal_hold: Boolean(r.legal_hold) })), minDays: 30, maxDays: 3650 };
}

async function setRetention(actor, table, b = {}) {
  const v = checker('retention');
  if (b.retainDays !== undefined) v.need(Number.isInteger(b.retainDays) && b.retainDays >= 30 && b.retainDays <= 3650, 'retainDays: whole number 30 - 3650');
  if (b.legalHold !== undefined) v.need(typeof b.legalHold === 'boolean', 'legalHold: true or false');
  v.need(b.retainDays !== undefined || b.legalHold !== undefined, 'retainDays or legalHold is required');
  v.str(b.reason, 'reason', { required: true, max: 255 }).done();
  const grant = await rbac.requireTenantScope(actor, 'audit.retention_manage', { resourceType: 'log_retention' });
  return tx(async (t) => {
    const cur = await one('SELECT * FROM log_retention_policies WHERE tenant_id = ? AND log_table = ? FOR UPDATE', [actor.tenantId, String(table).slice(0, 40)], t);
    if (!cur) throw E.notFound('Retention policy');
    const days = b.retainDays !== undefined ? b.retainDays : cur.retain_days;
    const hold = b.legalHold !== undefined ? (b.legalHold ? 1 : 0) : Number(cur.legal_hold);
    if (days === cur.retain_days && hold === Number(cur.legal_hold)) throw E.conflict('Nothing changed', 'NO_CHANGE');
    await exec('UPDATE log_retention_policies SET retain_days = ?, legal_hold = ?, updated_by = ? WHERE id = ?', [days, hold, actor.id, cur.id], t);
    const common = { roleCode: grant.role_code, scopeType: grant.scope_type, scopeId: grant.scope_id, entityType: 'log_retention_policy',
      entityId: cur.id, entityLabel: cur.log_table, reason: String(b.reason).trim() };
    if (days !== cur.retain_days) {
      await audit.logEvent('AUDIT.RETENTION_CHANGED', { ...common, changedFields: ['retain_days'],
        before: { retain_days: cur.retain_days }, after: { retain_days: days } }, t);
    }
    if (hold !== Number(cur.legal_hold)) {
      await audit.logEvent('AUDIT.LEGAL_HOLD_CHANGED', { ...common, changedFields: ['legal_hold'],
        before: { legal_hold: Boolean(Number(cur.legal_hold)) }, after: { legal_hold: Boolean(hold) } }, t);
    }
    return { logTable: cur.log_table, retainDays: days, legalHold: Boolean(hold) };
  });
}

async function purgeRuns(actor, q = {}) {
  await rbac.requireTenantScope(actor, 'audit.view', { resourceType: 'log_retention' });
  const { limit, offset } = paging(q);
  const where = ['tenant_id = ?']; const p = [actor.tenantId];
  if (q.table) { where.push('log_table = ?'); p.push(String(q.table).slice(0, 40)); }
  const w = where.join(' AND ');
  const [{ total }] = await select(`SELECT COUNT(*) total FROM log_purge_runs WHERE ${w}`, p);
  const items = await select(`SELECT id, log_table, cutoff_before, rows_deleted, status, requested_by, started_at, finished_at, error_message
                                FROM log_purge_runs WHERE ${w} ORDER BY id DESC LIMIT ? OFFSET ?`, [...p, limit, offset]);
  return { items, total: Number(total), limit, offset };
}

module.exports = { list, get, exportAudit, summary, eventTypes, retention, setRetention, purgeRuns, KINDS };
