'use strict';
/*
 * The single entry point for event logging.
 *   logEvent('TASK.SUBMITTED', { entity..., before, after }, t)
 * - the code must exist in audit_event_types (catalog) - unknown codes throw,
 *   so no event can be logged without being documented;
 * - the catalog decides the target table (audit_logs / auth_events /
 *   security_events / data_access_logs) and the default severity;
 * - request context (tenant, user, ip, correlation id, route) is added
 *   automatically; payloads are redacted.
 * Pass a transaction `t` for business events so the log commits or rolls
 * back with the change. Without `t`, write failures never break the request
 * (they go to stderr) - use logSafe for that.
 */
const { insert, select } = require('../utils/db');
const ctx = require('../utils/context');
const { redact, redactStack } = require('../utils/redact');
const crypto = require('crypto');
const os = require('os');

let catalog = null;
async function loadCatalog(force = false) {
  if (catalog && !force) return catalog;
  const rows = await select('SELECT code, category, severity, log_table, is_active FROM audit_event_types');
  catalog = new Map(rows.map((r) => [r.code, r]));
  return catalog;
}
function eventType(code) {
  const ev = catalog && catalog.get(code);
  if (!ev) throw new Error(`Audit event code not in catalog: ${code}`);
  return ev;
}
// B-29: no log row without the role. A caller that does not name it: the role that allowed this request, else the person's highest role.
async function roleFor(d, c) {
  if (d.roleCode) return d.roleCode;
  const id = d.actorUserId ?? c.userId;
  if (!id || d.actorType === 'system') return null;
  if (Number(id) === Number(c.userId) && c.roleCode) return c.roleCode;
  try {
    const [r] = await select(`SELECT r.code FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
        WHERE g.user_id = ? AND g.revoked_at IS NULL AND g.valid_from <= UTC_TIMESTAMP(3) AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3)) ORDER BY r.priority LIMIT 1`, [id]);
    return r ? r.code : null;
  } catch (_) { return null; }
}
const j = (v) => (v === undefined || v === null ? null : redact(v));

async function logEvent(code, d = {}, t) {
  await loadCatalog();
  const ev = eventType(code);
  const c = ctx.get();
  const tenantId = d.tenantId !== undefined ? d.tenantId : c.tenantId || null;
  const base = { tenant_id: tenantId, event_code: code, correlation_id: c.correlationId || null };

  switch (ev.log_table) {
    case 'auth_events':
      return insert('auth_events', {
        ...base, outcome: d.outcome || 'success', user_id: d.userId ?? c.userId ?? null,
        email_attempted: d.email || null, failure_reason: d.failureReason || null,
        session_id: d.sessionId ?? c.sessionId ?? null, auth_method: d.authMethod || null,
        ip_address: c.ip || null, user_agent: c.userAgent || null, metadata: j(d.metadata),
      }, t);
    case 'security_events':
      return insert('security_events', {
        ...base, severity: d.severity || ev.severity, user_id: d.userId ?? c.userId ?? null,
        ip_address: c.ip || null, user_agent: c.userAgent || null, http_method: c.method || null,
        http_route: c.route || null, permission_code: d.permissionCode || null,
        resource_type: d.resourceType || null, resource_id: d.resourceId || null, details: j(d.details),
      }, t);
    case 'data_access_logs':
      return insert('data_access_logs', {
        ...base, access_type: d.accessType || 'view', outcome: d.outcome || 'success',
        user_id: d.userId ?? c.userId ?? null, user_role_code: d.roleCode || null,
        resource_type: d.resourceType || 'unknown', resource_id: d.resourceId || null,
        division_id: d.divisionId || null, work_request_id: d.workRequestId || null, task_id: d.taskId || null,
        record_count: d.recordCount ?? null, export_format: d.exportFormat || null, filters: j(d.filters),
        ip_address: c.ip || null, user_agent: c.userAgent || null,
      }, t);
    default:
      return insert('audit_logs', {
        ...base, category: ev.category, action: d.action || code.split('.')[1].toLowerCase().slice(0, 40),
        outcome: d.outcome || 'success', severity: d.severity || ev.severity,
        actor_type: d.actorType || (c.userId ? 'user' : 'system'),
        actor_user_id: d.actorUserId ?? c.userId ?? null, actor_name: d.actorName ?? c.userName ?? null,
        actor_role_code: await roleFor(d, c), actor_scope_type: d.scopeType || null, actor_scope_id: d.scopeId ?? null,
        entity_type: d.entityType || null, entity_id: d.entityId ?? null, entity_public_id: d.entityPublicId || null,
        entity_label: d.entityLabel || null, division_id: d.divisionId || null, project_id: d.projectId || null,
        work_request_id: d.workRequestId || null, task_id: d.taskId || null, reason: d.reason || null,
        changed_fields: d.changedFields || null, before_data: j(d.before), after_data: j(d.after),
        // item 146: a Creative Lead acting for an away manager: the row says for whom
        metadata: j(c.onBehalf && d.actorType !== 'system' && !(d.metadata && d.metadata.on_behalf_of) ? { ...(d.metadata || {}), on_behalf_of: c.onBehalf } : d.metadata),
        error_code: d.errorCode || null, request_id: c.requestId || null,
        session_id: c.sessionId || null, ip_address: c.ip || null, user_agent: c.userAgent || null,
        http_method: c.method || null, http_route: c.route || null, source: 'app',
      }, t);
  }
}

// fire-and-forget variant: never throws
async function logSafe(code, d = {}) {
  try { await logEvent(code, d); } catch (e) { console.error(`[audit] could not write ${code}: ${e.message}`); }
}

async function logError(err, extra = {}) {
  try {
    const c = ctx.get();
    const message = String(err && err.message ? err.message : err).slice(0, 2000);
    const cls = (err && err.constructor && err.constructor.name) || 'Error';
    await insert('error_logs', {
      tenant_id: c.tenantId || null, level: ({ warning: 'warn', warn: 'warn', fatal: 'fatal' })[extra.level] || 'error', source: extra.source || 'api',
      error_code: (err && err.code) || null, error_class: cls.slice(0, 100), message,
      stack: redactStack(err && err.stack), user_id: c.userId || null, http_method: c.method || null,
      http_route: c.route || null, request_id: c.requestId || null, correlation_id: c.correlationId || null,
      server_host: os.hostname().slice(0, 100),
      fingerprint: crypto.createHash('sha256').update(cls + '|' + message.replace(/\d+/g, '#')).digest('hex'),
    });
  } catch (e) { console.error('[error_logs] write failed:', e.message, '| original:', err && err.message); }
}

module.exports = { logEvent, logSafe, logError, loadCatalog };
