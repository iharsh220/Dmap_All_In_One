'use strict';
/*
 * Master data CRUD (docs/ADMIN_API.md): organization (departments, divisions,
 * locations, designations, job roles) and work catalog (request / project /
 * task / change types), plus request type -> handling division routing.
 * Rows are never deleted: deactivate instead (old records keep their links).
 * Writes need org.manage / catalog.manage at tenant scope.
 * Events: ORG.* / CATALOG.* (audit_logs) with before/after + changed fields.
 * GET /reference/:type returns active rows for dropdowns (any signed-in user).
 */
const { one, select, exec, insert, tx } = require('../../utils/db');
const { E } = require('../../utils/errors');
const { checker } = require('../../utils/validate');
const rbac = require('../rbac.service');
const audit = require('../audit.service');

const S = (max, required) => ({ type: 'str', max, required });
const TEXT = { type: 'str', max: 5000 };
const SORT = { col: 'sort_order', type: 'int' };
const QUANT = { type: 'str', max: 100 };

const TYPES = {
  departments: { table: 'departments', perm: 'org.manage', label: 'name', events: { create: 'ORG.DEPARTMENT_CREATED', other: 'ORG.DEPARTMENT_UPDATED' },
    fields: { name: S(100, true), description: TEXT, sortOrder: SORT } },
  divisions: { table: 'divisions', perm: 'org.manage', label: 'name',
    events: { create: 'ORG.DIVISION_CREATED', other: 'ORG.DIVISION_UPDATED', deactivate: 'ORG.DIVISION_DEACTIVATED' },
    fields: { departmentId: { col: 'department_id', type: 'ref', ref: 'departments', required: true }, code: S(40), name: S(100, true),
      description: TEXT, divisionKind: { col: 'division_kind', type: 'enum', values: ['creative', 'business', 'support'] }, sortOrder: SORT } },
  locations: { table: 'locations', perm: 'org.manage', label: 'name', events: { other: 'ORG.LOCATION_CHANGED' },
    fields: { name: S(100, true), locationType: { col: 'location_type', type: 'enum', values: ['HO', 'HQ', 'Field', 'Other'] }, description: TEXT } },
  designations: { table: 'designations', perm: 'org.manage', label: 'name', events: { other: 'ORG.DESIGNATION_CHANGED' },
    fields: { name: S(100, true), category: S(50, true) } },
  'job-roles': { table: 'job_roles', perm: 'org.manage', label: 'title', events: { other: 'ORG.JOB_ROLE_CHANGED' },
    fields: { title: S(100, true), departmentId: { col: 'department_id', type: 'ref', ref: 'departments' }, level: S(50),
      description: TEXT, defaultRoleCode: { col: 'default_role_code', type: 'role' } } },
  'request-types': { table: 'request_types', perm: 'catalog.manage', label: 'name', events: { other: 'CATALOG.REQUEST_TYPE_CHANGED' },
    fields: { name: S(100, true), description: TEXT, sortOrder: SORT } },
  'project-types': { table: 'project_types', perm: 'catalog.manage', label: 'name', events: { other: 'CATALOG.PROJECT_TYPE_CHANGED' },
    fields: { name: S(100, true), description: TEXT, quantification: QUANT } },
  'task-types': { table: 'task_types', perm: 'catalog.manage', label: 'name', events: { other: 'CATALOG.TASK_TYPE_CHANGED' },
    fields: { name: S(100, true), description: TEXT, quantification: QUANT } },
  'change-types': { table: 'change_types', perm: 'catalog.manage', label: 'name', events: { other: 'CATALOG.CHANGE_TYPE_CHANGED' },
    fields: { name: S(100, true), description: TEXT, quantification: QUANT } },
};
const colOf = (k, f) => f.col || k;
const eventFor = (cfg, kind) => cfg.events[kind] || cfg.events.other;
const singular = (cfg) => cfg.table.replace(/s$/, '');

function typeOf(type) {
  const cfg = TYPES[type];
  if (!cfg) throw E.notFound(`Master data type '${type}' (use one of: ${Object.keys(TYPES).join(', ')})`);
  return cfg;
}

// body -> { col: value } for the given fields, with validation
async function toRow(cfg, b, tenantId, { creating }, t) {
  const v = checker(singular(cfg).replace('_', ' '));
  const row = {};
  for (const [k, f] of Object.entries(cfg.fields)) {
    const val = b[k];
    if (val === undefined) { if (creating && f.required) v.errors.push(`${k} is required`); continue; }
    if (f.type === 'str') {
      v.str(val, k, { required: f.required, max: f.max });
      row[colOf(k, f)] = val === null || String(val).trim() === '' ? null : String(val).trim();
    } else if (f.type === 'int') {
      v.need(Number.isInteger(Number(val)), `${k} must be a whole number`);
      row[colOf(k, f)] = Number(val);
    } else if (f.type === 'enum') {
      v.oneOf(val, k, f.values, { required: f.required });
      row[colOf(k, f)] = val;
    } else if (f.type === 'ref') {
      v.int(val, k, { required: f.required });
      if (val !== null && Number(val) > 0) {
        const r = await one(`SELECT id FROM ${f.ref} WHERE id = ? AND tenant_id = ?`, [val, tenantId], t);
        v.need(r, `${k}: unknown ${f.ref.replace(/s$/, '')} ${val}`);
      }
      row[colOf(k, f)] = val === null ? null : Number(val);
    } else if (f.type === 'role') {
      if (val) {
        const r = await one('SELECT id FROM roles WHERE code = ? AND (tenant_id IS NULL OR tenant_id = ?)', [String(val).toUpperCase(), tenantId], t);
        v.need(r, `${k}: unknown role ${val}`);
      }
      row[colOf(k, f)] = val ? String(val).toUpperCase() : null;
    }
    if (f.required && row[colOf(k, f)] === null) v.errors.push(`${k} cannot be empty`);
  }
  v.done();
  return row;
}

async function list(actor, type, q = {}) {
  const cfg = typeOf(type);
  await rbac.requireTenantScope(actor, cfg.perm);
  const where = ['tenant_id = ?']; const p = [actor.tenantId];
  if (q.status) { where.push('status = ?'); p.push(String(q.status)); }
  if (q.q) { where.push(`${cfg.label} LIKE ?`); p.push(`%${String(q.q).trim().slice(0, 100)}%`); }
  const items = await select(`SELECT * FROM ${cfg.table} WHERE ${where.join(' AND ')} ORDER BY status, ${cfg.label}, id`, p);
  if (type === 'request-types' && items.length) {
    const m = await select(`SELECT rtd.request_type_id, rtd.division_id, d.name FROM request_type_divisions rtd
                              JOIN divisions d ON d.id = rtd.division_id WHERE rtd.tenant_id = ?`, [actor.tenantId]);
    for (const it of items) it.divisions = m.filter((x) => x.request_type_id === it.id).map((x) => ({ id: x.division_id, name: x.name }));
  }
  return { items };
}

async function lockRow(t, cfg, actor, id) {
  const row = await one(`SELECT * FROM ${cfg.table} WHERE id = ? AND tenant_id = ? FOR UPDATE`, [id, actor.tenantId], t);
  if (!row) throw E.notFound(singular(cfg).replace('_', ' '));
  return row;
}

async function nameTaken(t, cfg, actor, row, id) {
  if (!row[cfg.label] || cfg.table === 'task_types') return; // task type names are not unique (legacy)
  const dup = await one(`SELECT id FROM ${cfg.table} WHERE tenant_id = ? AND ${cfg.label} = ? AND id <> ?`, [actor.tenantId, row[cfg.label], id || 0], t);
  if (dup) throw E.conflict(`'${row[cfg.label]}' already exists`, 'DUPLICATE');
}

const auditFields = (g, cfg, id, label, extra) => ({ roleCode: g.role_code, scopeType: g.scope_type, scopeId: g.scope_id,
  entityType: singular(cfg), entityId: id, entityLabel: String(label || '').slice(0, 255),
  divisionId: cfg.table === 'divisions' ? id : null, ...extra });

async function create(actor, type, b = {}) {
  const cfg = typeOf(type);
  const g = await rbac.requireTenantScope(actor, cfg.perm, { resourceType: singular(cfg) });
  return tx(async (t) => {
    const row = await toRow(cfg, b, actor.tenantId, { creating: true }, t);
    await nameTaken(t, cfg, actor, row);
    const id = await insert(cfg.table, { tenant_id: actor.tenantId, ...row }, t);
    await audit.logEvent(eventFor(cfg, 'create'), auditFields(g, cfg, id, row[cfg.label], { action: 'create', after: row }), t);
    return { id, ...row, status: 'active' };
  });
}

async function update(actor, type, id, b = {}) {
  const cfg = typeOf(type);
  const g = await rbac.requireTenantScope(actor, cfg.perm, { resourceType: singular(cfg), resourceId: id });
  return tx(async (t) => {
    const cur = await lockRow(t, cfg, actor, id);
    const row = await toRow(cfg, b, actor.tenantId, { creating: false }, t);
    const fields = Object.keys(row).filter((k) => String(row[k]) !== String(cur[k]));
    if (!fields.length) return { id: cur.id, changed: [] };
    await nameTaken(t, cfg, actor, row, cur.id);
    await exec(`UPDATE ${cfg.table} SET ${fields.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`, [...fields.map((f) => row[f]), cur.id], t);
    await audit.logEvent(eventFor(cfg, 'update'), auditFields(g, cfg, cur.id, row[cfg.label] || cur[cfg.label], {
      action: 'update', changedFields: fields, before: Object.fromEntries(fields.map((f) => [f, cur[f]])),
      after: Object.fromEntries(fields.map((f) => [f, row[f]])) }), t);
    return { id: cur.id, changed: fields };
  });
}

async function setStatus(actor, type, id, action, b = {}) {
  const cfg = typeOf(type);
  const g = await rbac.requireTenantScope(actor, cfg.perm, { resourceType: singular(cfg), resourceId: id });
  if (action === 'deactivate') checker('request').str(b.reason, 'reason', { required: true, max: 255 }).done();
  const status = action === 'activate' ? 'active' : 'inactive';
  return tx(async (t) => {
    const cur = await lockRow(t, cfg, actor, id);
    if (cur.status === status) throw E.conflict(`Already ${status}`, 'NO_CHANGE');
    await exec(`UPDATE ${cfg.table} SET status = ? WHERE id = ?`, [status, cur.id], t);
    await audit.logEvent(eventFor(cfg, action), auditFields(g, cfg, cur.id, cur[cfg.label], {
      action, reason: b.reason ? String(b.reason).trim() : null, changedFields: ['status'],
      before: { status: cur.status }, after: { status } }), t);
    return { id: cur.id, status };
  });
}

// request type -> handling divisions (routing of new requests). Replaces the whole set.
async function setRequestTypeDivisions(actor, id, b = {}) {
  const g = await rbac.requireTenantScope(actor, 'catalog.manage', { resourceType: 'request_type', resourceId: id });
  const ids = Array.isArray(b.divisionIds) ? [...new Set(b.divisionIds.map(Number))] : null;
  checker('mapping').need(ids && ids.length && ids.every((x) => x > 0), 'divisionIds must be a non-empty list of division ids').done();
  return tx(async (t) => {
    const rt = await lockRow(t, TYPES['request-types'], actor, id);
    const found = await select(`SELECT id FROM divisions WHERE tenant_id = ? AND id IN (${ids.map(() => '?').join(',')})`, [actor.tenantId, ...ids], t);
    if (found.length !== ids.length) throw E.badRequest('Invalid mapping', ['divisionIds: unknown division in the list']);
    const before = (await select('SELECT division_id FROM request_type_divisions WHERE request_type_id = ? ORDER BY division_id', [rt.id], t))
      .map((r) => Number(r.division_id));
    const add = ids.filter((x) => !before.includes(x));
    const del = before.filter((x) => !ids.includes(x));
    if (!add.length && !del.length) return { id: rt.id, divisionIds: before, changed: false };
    if (del.length) await exec(`DELETE FROM request_type_divisions WHERE request_type_id = ? AND division_id IN (${del.map(() => '?').join(',')})`, [rt.id, ...del], t);
    for (const d of add) await insert('request_type_divisions', { tenant_id: actor.tenantId, request_type_id: rt.id, division_id: d }, t);
    await audit.logEvent('CATALOG.MAPPING_CHANGED', { roleCode: g.role_code, scopeType: g.scope_type, scopeId: g.scope_id,
      entityType: 'request_type', entityId: rt.id, entityLabel: rt.name, action: 'map_divisions',
      before: { division_ids: before }, after: { division_ids: ids }, metadata: { added: add, removed: del } }, t);
    return { id: rt.id, divisionIds: ids, changed: true };
  });
}

// active rows for dropdowns; no admin permission needed
async function reference(actor, type) {
  // "How planned" earliest needed-by dates (user 2026-12-08)
  if (type === 'lead-times') { // item 88; item 105 (U5): the holidays too, the calendar blocks them
    const hol = require('../holiday.service');
    const today = require('../../utils/leadTime').todayIndia();
    return { ...require('../../utils/leadTime').table(undefined, await hol.set(actor.tenantId)),
      holidays: (await hol.list(actor, { kind: 'regional' })).items.filter((x) => x.date >= today).map((x) => ({ date: x.date, name: x.name })) };
  }
  // item 186 (user 2026-12-24): turnaround times per type of work (Digilabs Turnaround Times.xlsx), shown on the request form
  if (type === 'turnaround-times') {
    const rows = await select(`SELECT t.request_type_id, t.sheet_name, t.task_label, t.low_text, t.medium_text, t.high_text, t.ultra_text
                                 FROM turnaround_times t JOIN request_types rt ON rt.id = t.request_type_id AND rt.status = 'active'
                                WHERE t.tenant_id = ? AND t.status = 'active' ORDER BY t.request_type_id, t.sort_order, t.id`, [actor.tenantId])
      .catch(async (e) => { await audit.logError(e, { level: 'warn', source: 'reference.turnaround_times' }); return []; }); // before the patch: no table, the form simply shows no table
    const by = new Map();
    for (const r of rows) {
      if (!by.has(r.request_type_id)) by.set(r.request_type_id, { requestTypeId: r.request_type_id, sheet: r.sheet_name, rows: [] });
      by.get(r.request_type_id).rows.push({ task: r.task_label, low: r.low_text, medium: r.medium_text, high: r.high_text, ultra: r.ultra_text });
    }
    return { levels: ['Low', 'Medium', 'High', 'Ultra'], items: [...by.values()] };
  }
  // legacy "about project" checkboxes on the request form
  if (type === 'brief-options') {
    const rows = await select(`SELECT option_group, label FROM brief_options WHERE tenant_id = ? AND status = 'active'
                                ORDER BY option_group, sort_order, label`, [actor.tenantId]);
    return { output_devices: rows.filter((r) => r.option_group === 'output_devices').map((r) => r.label),
      target_audience: rows.filter((r) => r.option_group === 'target_audience').map((r) => r.label) };
  }
  const cfg = typeOf(type);
  const extra = { divisions: ', department_id, code, division_kind', 'job-roles': ', department_id', locations: ', location_type',
    designations: ', category', 'request-types': ', description', 'project-types': ', description' }[type] || '';
  const items = await select(`SELECT id, ${cfg.label} AS name${extra} FROM ${cfg.table}
                                WHERE tenant_id = ? AND status = 'active' ORDER BY ${cfg.fields.sortOrder ? 'sort_order, ' : ''}${cfg.label}`, [actor.tenantId]);
  if (type === 'request-types' && items.length) {
    const m = await select(`SELECT rtd.request_type_id, rtd.division_id FROM request_type_divisions rtd
                              JOIN divisions d ON d.id = rtd.division_id AND d.status = 'active' WHERE rtd.tenant_id = ?`, [actor.tenantId]);
    const pt = await select(`SELECT rtp.request_type_id, rtp.project_type_id FROM request_type_project_types rtp
                               JOIN project_types p ON p.id = rtp.project_type_id AND p.status = 'active' WHERE p.tenant_id = ?`, [actor.tenantId]);
    for (const it of items) {
      it.divisionIds = m.filter((x) => x.request_type_id === it.id).map((x) => x.division_id);
      it.projectTypeIds = pt.filter((x) => x.request_type_id === it.id).map((x) => x.project_type_id);
    }
  }
  // item 172 (user 2026-12-24): the request form shows, under each project type, its task types (Master data > Project types > Task types)
  if (type === 'project-types' && items.length) {
    const tt = await select(`SELECT ptt.project_type_id, t.name FROM project_type_task_types ptt
                               JOIN task_types t ON t.id = ptt.task_type_id AND t.status = 'active' AND t.tenant_id = ?
                              ORDER BY t.name`, [actor.tenantId]);
    for (const it of items) it.taskTypes = tt.filter((x) => Number(x.project_type_id) === Number(it.id)).map((x) => x.name);
  }
  return { items };
}

module.exports = { TYPES, list, create, update, setStatus, setRequestTypeDivisions, reference };
