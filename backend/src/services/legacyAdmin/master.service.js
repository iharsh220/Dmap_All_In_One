'use strict';
/*
 * Item 36 phase F: the legacy Master data page (frontend/admin/master-data.html) on the new org / catalog tables.
 *   Super Admin   view + create / edit / set inactive + links (through services/admin/masterData.service.js: ORG.* / CATALOG.* events)
 *   manager/lead  view only (work setup + departments / divisions) and "Request a change" (master_data_requests, emailed)
 *   others        403
 * D-Map never deletes master rows (old work keeps its links): Delete answers 422 "set it to inactive".
 * Links (many-to-many) are the catalog link tables; saved with CATALOG.MAPPING_CHANGED / ORG.DESIGNATION_CHANGED.
 */
const { one, select, exec, insert, tx } = require('../../utils/db');
const { E } = require('../../utils/errors');
const audit = require('../audit.service');
const notify = require('../notify.service');
const master = require('../admin/masterData.service');
const { jobRoleId, isHead } = require('./common.service');

const STATE = { name: 'state', label: 'Status', type: 'select', options: ['active', 'inactive'], default: 'active' };
const NAME = { name: 'name', label: 'Name', type: 'text', required: true, max: 100 };
const DESC = { name: 'description', label: 'Description', type: 'textarea' };
const QUANT = { name: 'quantification', label: 'Quantification', type: 'text', max: 100 };

// legacy key -> table, new admin type, fields, links, usage
const ENT = {
  department: { table: 'departments', type: 'departments', label: 'Departments', singular: 'Department', icon: 'building', col: 'name', people: false,
    help: 'Top level of the organisation. Divisions and job roles belong to a department.',
    fields: [NAME, DESC, STATE], links: [],
    usage: [['Divisions', 'SELECT COUNT(*) n FROM divisions WHERE department_id = ?'], ['Users', 'SELECT COUNT(*) n FROM users WHERE department_id = ? AND deleted_at IS NULL'],
      ['Job roles', 'SELECT COUNT(*) n FROM job_roles WHERE department_id = ?']] },
  division: { table: 'divisions', type: 'divisions', label: 'Divisions', singular: 'Division', icon: 'diagram-2', col: 'name',
    help: 'A team inside a department. Requests of a request type go to the managers of its divisions.',
    fields: [NAME, { name: 'departmentId', col: 'department_id', label: 'Department', type: 'ref', ref: 'department', required: true, scopeParent: true },
      { name: 'code', label: 'Code', type: 'text', max: 40 }, { name: 'divisionKind', col: 'division_kind', label: 'Kind', type: 'select', options: ['creative', 'business', 'support'], default: 'business' }, DESC, STATE],
    links: [{ key: 'request_types', label: 'Request types', target: 'request_type', table: 'request_type_divisions', own: 'division_id', other: 'request_type_id' }],
    usage: [['Members', 'SELECT COUNT(*) n FROM division_members WHERE division_id = ? AND valid_to IS NULL'], ['Requests', 'SELECT COUNT(*) n FROM work_requests WHERE handling_division_id = ?'],
      ['Tasks', 'SELECT COUNT(*) n FROM tasks WHERE handling_division_id = ?']] },
  designation: { table: 'designations', type: 'designations', label: 'Designations', singular: 'Designation', icon: 'person-badge', col: 'name', people: true,
    help: 'Picked at registration. The job role comes from the designation and the department.',
    fields: [NAME, { name: 'category', label: 'Category', type: 'text', required: true, max: 50 }, STATE], links: [],
    mapping: { label: 'Departments and job roles' },
    usage: [['Users', 'SELECT COUNT(*) n FROM users WHERE designation_id = ? AND deleted_at IS NULL']] },
  job_role: { table: 'job_roles', type: 'job-roles', label: 'Job roles', singular: 'Job role', icon: 'person-gear', col: 'title', people: true,
    help: 'HR title of a user (not a permission).',
    fields: [{ name: 'title', label: 'Title', type: 'text', required: true, max: 100 }, { name: 'departmentId', col: 'department_id', label: 'Department', type: 'ref', ref: 'department', scopeParent: true },
      { name: 'level', label: 'Level', type: 'text', max: 50 }, { name: 'defaultRoleCode', col: 'default_role_code', label: 'Default access role', type: 'select',
        options: ['', 'CREATIVE_HEAD', 'MANAGER', 'CREATIVE_LEAD', 'ARTIST', 'PMT', 'AUDITOR'] }, DESC, STATE], links: [],
    usage: [['Users', 'SELECT COUNT(*) n FROM users WHERE job_role_id = ? AND deleted_at IS NULL'], ['Designation links', 'SELECT COUNT(*) n FROM designation_job_roles WHERE job_role_id = ?']] },
  request_type: { table: 'request_types', type: 'request-types', label: 'Request types', singular: 'Request type', icon: 'inbox', col: 'name',
    help: 'What a client asks for. Its divisions handle it; its project types can be picked on the request.',
    fields: [NAME, DESC, STATE],
    links: [{ key: 'divisions', label: 'Divisions', target: 'division', table: 'request_type_divisions', own: 'request_type_id', other: 'division_id', min: 1 },
      { key: 'project_types', label: 'Project types', target: 'project_type', table: 'request_type_project_types', own: 'request_type_id', other: 'project_type_id' }],
    usage: [['Requests', 'SELECT COUNT(*) n FROM work_requests WHERE request_type_id = ?'], ['Tasks', 'SELECT COUNT(*) n FROM tasks WHERE request_type_id = ?']] },
  project_type: { table: 'project_types', type: 'project-types', label: 'Project types', singular: 'Project type', icon: 'kanban', col: 'name',
    help: 'Kind of project inside a request type. Its task types can be added to the project.',
    fields: [NAME, QUANT, DESC, STATE],
    links: [{ key: 'request_types', label: 'Request types', target: 'request_type', table: 'request_type_project_types', own: 'project_type_id', other: 'request_type_id' },
      { key: 'task_types', label: 'Task types', target: 'task_type', table: 'project_type_task_types', own: 'project_type_id', other: 'task_type_id' }],
    usage: [['Requests', 'SELECT COUNT(*) n FROM work_requests WHERE project_type_id = ?']] },
  task_type: { table: 'task_types', type: 'task-types', label: 'Task types', singular: 'Task type', icon: 'list-check', col: 'name',
    help: 'One piece of work of a project type. Its change types can be asked on a change.',
    fields: [NAME, QUANT, DESC, STATE],
    links: [{ key: 'project_types', label: 'Project types', target: 'project_type', table: 'project_type_task_types', own: 'task_type_id', other: 'project_type_id' },
      { key: 'change_types', label: 'Change types', target: 'change_type', table: 'task_type_change_types', own: 'task_type_id', other: 'change_type_id' }],
    usage: [['Tasks', 'SELECT COUNT(*) n FROM tasks WHERE task_type_id = ?'], ['Daily report entries', 'SELECT COUNT(*) n FROM work_reports WHERE task_type_id = ? AND deleted_at IS NULL']] },
  change_type: { table: 'change_types', type: 'change-types', label: 'Change types', singular: 'Change type', icon: 'arrow-repeat', col: 'name',
    help: 'Kind of change a client can ask on a task.',
    fields: [NAME, QUANT, DESC, STATE],
    links: [{ key: 'task_types', label: 'Task types', target: 'task_type', table: 'task_type_change_types', own: 'change_type_id', other: 'task_type_id' }],
    usage: [['Changes', 'SELECT COUNT(*) n FROM change_request_types WHERE change_type_id = ?']] },
};
const ACTIONS = { add: 'Add a new row', change: 'Change a row', remove: 'Remove a row', other: 'Something else' };

async function access(user) {
  const r = await jobRoleId(user);
  if (r === 0) throw E.forbidden('Master data is for the Super Admin and managers', { code: 'SECURITY.PERMISSION_DENIED' });
  return { all: r === 1 };
}
function entity(key, s) {
  const e = ENT[key];
  if (!e || (!s.all && e.people)) throw E.notFound('Master data table');
  return e;
}
const labelSql = (e) => (e.col === 'title' ? 'title' : 'name');

async function myDepartments(user) {
  if (await isHead(user)) return select("SELECT DISTINCT dp.id, dp.name FROM divisions d JOIN departments dp ON dp.id = d.department_id WHERE d.tenant_id = ? AND d.division_kind = 'creative' ORDER BY dp.name", [user.tenantId]); // item 105 (T2)
  return select(`SELECT DISTINCT dp.id, dp.name FROM division_members dm JOIN divisions d ON d.id = dm.division_id JOIN departments dp ON dp.id = d.department_id
                  WHERE dm.user_id = ? AND dm.valid_to IS NULL ORDER BY dp.name`, [user.id]);
}

async function meta(user) {
  const s = await access(user);
  const entities = [];
  for (const [key, e] of Object.entries(ENT)) {
    if (!s.all && e.people) continue;
    const [{ n }] = await select(`SELECT COUNT(*) n FROM ${e.table} WHERE tenant_id = ?`, [user.tenantId]);
    entities.push({ key, label: e.label, singular: e.singular, icon: e.icon, help: e.help, count: Number(n), hasState: true, canCreate: s.all,
      fields: e.fields.map(({ col, ...f }) => f), links: e.links.map((l) => ({ key: l.key, label: l.label, target: l.target, min: l.min || 0 })),
      mapping: e.mapping || null });
  }
  return { success: true, data: { scope: { all: s.all, departments: s.all ? [] : await myDepartments(user) }, entities } };
}

async function linksOf(user, e, ids) {
  const out = {};
  for (const l of e.links) {
    const t = ENT[l.target];
    const rows = ids.length ? await select(`SELECT x.${l.own} AS owner, x.${l.other} AS id, t.${labelSql(t)} AS label FROM ${l.table} x
        JOIN ${t.table} t ON t.id = x.${l.other} WHERE x.${l.own} IN (${ids.map(() => '?').join(',')}) ORDER BY t.${labelSql(t)}`, ids) : [];
    out[l.key] = rows;
  }
  return out;
}

async function usage(e, id) {
  const parts = [];
  for (const [label, sql] of e.usage) { const [{ n }] = await select(sql, [id]); parts.push({ label, count: Number(n) }); }
  return { total: parts.reduce((a, p) => a + p.count, 0), parts };
}

async function mappingOf(id) {
  return select(`SELECT dj.department_id, dp.name AS department, dj.job_role_id AS jobrole_id, jr.title AS jobrole FROM designation_job_roles dj
                   JOIN departments dp ON dp.id = dj.department_id JOIN job_roles jr ON jr.id = dj.job_role_id WHERE dj.designation_id = ? ORDER BY dp.name, jr.title`, [id]);
}

async function shapeRows(user, e, raw, s) {
  const refs = {};
  for (const f of e.fields.filter((x) => x.type === 'ref')) {
    const t = ENT[f.ref];
    refs[f.name] = new Map((await select(`SELECT id, ${labelSql(t)} AS label FROM ${t.table} WHERE tenant_id = ?`, [user.tenantId])).map((r) => [Number(r.id), r.label]));
  }
  const links = await linksOf(user, e, raw.map((r) => r.id));
  const out = [];
  for (const r of raw) {
    const row = { id: r.id, label: r[e.col], state: r.status, updated_at: r.updated_at, canEdit: s.all, canDelete: false, protected: null };
    for (const f of e.fields) {
      if (f.name === 'state') continue;
      const v = r[f.col || f.name];
      row[f.name] = v === undefined ? null : v;
      if (f.type === 'ref') row[`${f.name}__label`] = v ? refs[f.name].get(Number(v)) || null : null;
    }
    row.links = Object.fromEntries(e.links.map((l) => [l.key, links[l.key].filter((x) => x.owner === r.id).map((x) => ({ id: x.id, label: x.label }))]));
    row.usage = await usage(e, r.id);
    if (e.mapping) row.mapping = await mappingOf(r.id);
    out.push(row);
  }
  return out;
}

async function list(user, key, q) {
  const s = await access(user);
  const e = entity(key, s);
  if (q.lite) {
    const extra = e.table === 'job_roles' || e.table === 'divisions' ? ', department_id' : '';
    const rows = await select(`SELECT id, ${e.col} AS label, status AS state${extra} FROM ${e.table} WHERE tenant_id = ? ${q.all ? '' : "AND status = 'active'"} ORDER BY ${e.col}, id`, [user.tenantId]);
    return { success: true, data: rows };
  }
  const raw = await select(`SELECT * FROM ${e.table} WHERE tenant_id = ? ORDER BY status, ${e.col}, id`, [user.tenantId]);
  const data = await shapeRows(user, e, raw, s);
  await audit.logSafe('DATA.REPORT_VIEWED', { entityType: 'report', entityLabel: 'Admin master data', details: { page: 'master-data', table: key, rows: data.length } });
  return { success: true, data };
}

async function get(user, key, id) {
  const s = await access(user);
  const e = entity(key, s);
  const raw = await select(`SELECT * FROM ${e.table} WHERE tenant_id = ? AND id = ?`, [user.tenantId, Number(id)]);
  if (!raw.length) throw E.notFound(e.singular);
  const [row] = await shapeRows(user, e, raw, s);
  const sections = e.links.map((l) => ({ title: l.label, entity: l.target, rows: row.links[l.key], add: { entity: l.target, preset: { links: { [(ENT[l.target].links.find((x) => x.target === key) || {}).key]: [row.id] } } } }));
  if (key === 'department') {
    const divs = await select("SELECT id, name AS label, status FROM divisions WHERE department_id = ? ORDER BY name", [row.id]);
    sections.push({ title: 'Divisions', entity: 'division', rows: divs.map((d) => ({ id: d.id, label: d.label, sub: d.status === 'active' ? '' : 'Inactive' })), add: { entity: 'division', preset: { departmentId: row.id } } });
    if (s.all) {
      const jr = await select("SELECT id, title AS label, status FROM job_roles WHERE department_id = ? ORDER BY title", [row.id]);
      sections.push({ title: 'Job roles', entity: 'job_role', rows: jr.map((d) => ({ id: d.id, label: d.label, sub: d.status === 'active' ? '' : 'Inactive' })), add: { entity: 'job_role', preset: { departmentId: row.id } } });
    }
  }
  if (e.mapping) sections.push({ title: 'Departments and job roles', entity: 'job_role', rows: row.mapping.map((m) => ({ id: m.jobrole_id, label: m.jobrole, sub: m.department })) });
  return { success: true, data: { row, sections } };
}

// replace a link set; returns true when something changed
async function setLinks(t, user, e, l, id, ids) {
  const before = (await select(`SELECT ${l.other} AS x FROM ${l.table} WHERE ${l.own} = ?`, [id], t)).map((r) => Number(r.x));
  const want = [...new Set(ids.map(Number).filter((x) => x > 0))];
  if (want.length) {
    const tt = ENT[l.target];
    const ok = await select(`SELECT id FROM ${tt.table} WHERE tenant_id = ? AND id IN (${want.map(() => '?').join(',')})`, [user.tenantId, ...want], t);
    if (ok.length !== want.length) throw E.badRequest('Invalid links', [`${l.label}: unknown row in the list`]);
  }
  const add = want.filter((x) => !before.includes(x)); const del = before.filter((x) => !want.includes(x));
  if (!add.length && !del.length) return false;
  if (del.length) await exec(`DELETE FROM ${l.table} WHERE ${l.own} = ? AND ${l.other} IN (${del.map(() => '?').join(',')})`, [id, ...del], t);
  for (const x of add) await insert(l.table, { tenant_id: user.tenantId, [l.own]: id, [l.other]: x }, t);
  await audit.logEvent('CATALOG.MAPPING_CHANGED', { entityType: e.table.replace(/s$/, ''), entityId: id, action: `map_${l.key}`,
    before: { [l.key]: before }, after: { [l.key]: want }, metadata: { added: add, removed: del } }, t);
  return true;
}

async function setMapping(t, user, id, mapping) {
  const rows = (Array.isArray(mapping) ? mapping : []).map((m) => ({ d: Number(m.department_id), j: Number(m.jobrole_id) })).filter((m) => m.d > 0 && m.j > 0);
  if (!rows.length) throw E.badRequest('Invalid designation', ['Pick a department and its job role on every row']);
  const before = (await select('SELECT department_id d, job_role_id j FROM designation_job_roles WHERE designation_id = ?', [id], t)).map((r) => `${r.d}:${r.j}`).sort();
  const after = [...new Set(rows.map((m) => `${m.d}:${m.j}`))].sort();
  if (before.join() === after.join()) return false;
  await exec('DELETE FROM designation_job_roles WHERE designation_id = ?', [id], t);
  await exec('DELETE FROM designation_departments WHERE designation_id = ?', [id], t);
  for (const k of after) { const [d, j] = k.split(':').map(Number); await insert('designation_job_roles', { tenant_id: user.tenantId, designation_id: id, job_role_id: j, department_id: d }, t); }
  for (const d of [...new Set(after.map((k) => Number(k.split(':')[0])))]) await insert('designation_departments', { tenant_id: user.tenantId, designation_id: id, department_id: d }, t);
  await audit.logEvent('ORG.DESIGNATION_CHANGED', { entityType: 'designation', entityId: id, action: 'map_departments_job_roles', before: { mapping: before }, after: { mapping: after } }, t);
  return true;
}

async function save(user, key, id, b = {}) {
  const s = await access(user);
  const e = entity(key, s);
  if (!s.all) throw E.forbidden('Only the Super Admin can change master data. Use "Request a change".', { code: 'SECURITY.PERMISSION_DENIED' });
  const body = {};
  for (const f of e.fields) {
    if (f.name === 'state' || b[f.name] === undefined) continue;
    let v = b[f.name];
    if (f.type === 'ref') v = v === '' || v === null ? null : Number(v);
    else if (v === '') v = null;
    body[f.name] = v;
  }
  for (const l of e.links) {
    if (l.min && b.links && Array.isArray(b.links[l.key]) && b.links[l.key].length < l.min) throw E.badRequest('Invalid links', [`${l.label}: pick at least ${l.min}`]);
  }
  let rowId = id ? Number(id) : null;
  if (rowId) await master.update(user, e.type, rowId, body);
  else rowId = (await master.create(user, e.type, body)).id;
  if (b.state && ['active', 'inactive'].includes(b.state)) {
    const cur = await one(`SELECT status FROM ${e.table} WHERE id = ?`, [rowId]);
    if (cur && cur.status !== b.state) {
      await master.setStatus(user, e.type, rowId, b.state === 'active' ? 'activate' : 'deactivate', { reason: 'Set from the Dashboard master data page' });
    }
  }
  await tx(async (t) => {
    for (const l of e.links) if (b.links && Array.isArray(b.links[l.key])) await setLinks(t, user, e, l, rowId, b.links[l.key]);
    if (e.mapping && b.mapping !== undefined) await setMapping(t, user, rowId, b.mapping);
  });
  const out = await get(user, key, rowId);
  return { success: true, message: id ? 'Saved' : `${e.singular} created`, data: { row: out.data.row } };
}

async function remove(user, key) {
  const s = await access(user);
  const e = entity(key, s);
  throw E.unprocessable(`D-Map keeps every ${e.singular.toLowerCase()} so old work keeps its links. Set it to inactive instead.`, 'KEEP_MASTER_ROWS');
}

// ---------------- change requests (manager -> Super Admin) ----------------
const REQ_SELECT = `SELECT r.*, LOWER(r.status) AS status, u.name AS requested_by_name, u.email AS requested_by_email,
    (SELECT dp.name FROM division_members dm JOIN divisions d ON d.id = dm.division_id JOIN departments dp ON dp.id = d.department_id
      WHERE dm.user_id = r.requested_by AND dm.valid_to IS NULL ORDER BY dm.is_primary DESC, dm.id LIMIT 1) AS department
  FROM master_data_requests r JOIN users u ON u.id = r.requested_by`;
const reqShape = (r) => ({ ...r, action_label: ACTIONS[r.action] || r.action, table_label: (ENT[r.entity] || {}).label || r.entity, target_label: r.target_label || null, email_status: 'queued' });

async function requests(user) {
  const s = await access(user);
  const rows = (await select(`${REQ_SELECT} WHERE r.tenant_id = ? ${s.all ? '' : 'AND r.requested_by = ?'} ORDER BY r.id DESC`, s.all ? [user.tenantId] : [user.tenantId, user.id])).map(reqShape);
  const summary = { pending: 0, in_progress: 0, done: 0, rejected: 0 };
  rows.forEach((r) => { summary[r.status] += 1; });
  return { success: true, data: { rows, summary } };
}

async function request(user, id) {
  const s = await access(user);
  if (!/^\d{1,10}$/.test(String(id))) throw E.notFound('Request');
  const r = await one(`${REQ_SELECT} WHERE r.tenant_id = ? AND r.id = ?`, [user.tenantId, Number(id)]);
  if (!r || (!s.all && Number(r.requested_by) !== Number(user.id))) throw E.notFound('Request');
  const logs = await select(`SELECT event_code, actor_name, occurred_at, before_data, after_data, reason FROM audit_logs
                               WHERE tenant_id = ? AND entity_type = 'master_request' AND entity_id = ? ORDER BY id`, [user.tenantId, r.id]);
  const js = (x) => (typeof x === 'string' ? JSON.parse(x) : x) || {};
  const history = [];
  for (const l of logs) {
    if (l.event_code === 'MASTER_REQUEST.CREATED') { history.push({ action: 'created', actor_name: l.actor_name, created_at: l.occurred_at }); history.push({ action: 'email_queued', actor_name: 'D-Map', created_at: l.occurred_at }); continue; }
    const b = js(l.before_data); const a = js(l.after_data);
    if (a.status && a.status !== b.status) history.push({ action: 'status_changed', from_status: b.status, to_status: a.status, remark: l.reason, actor_name: l.actor_name, created_at: l.occurred_at });
    else history.push({ action: 'comment', remark: l.reason, actor_name: l.actor_name, created_at: l.occurred_at });
  }
  return { success: true, data: { ...reqShape(r), history } };
}

async function superAdmins(tenantId, t) {
  return (await select(`SELECT DISTINCT g.user_id FROM user_role_scopes g JOIN roles r ON r.id = g.role_id JOIN users u ON u.id = g.user_id
     WHERE g.tenant_id = ? AND r.code IN ('TENANT_ADMIN','PLATFORM_ADMIN') AND g.revoked_at IS NULL AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))
       AND u.status = 'active' AND u.deleted_at IS NULL`, [tenantId], t)).map((r) => Number(r.user_id));
}

async function createRequest(user, b = {}) {
  await access(user);
  const errors = [];
  if (!ENT[b.entity]) errors.push('entity: pick a table');
  if (!ACTIONS[b.action]) errors.push('action must be add, change, remove or other');
  const title = String(b.title || '').trim(); const details = String(b.details || '').trim();
  if (!title || title.length > 200) errors.push('title is required (max 200 characters)');
  if (!details || details.length > 5000) errors.push('details are required (max 5000 characters)');
  if (errors.length) throw E.badRequest('Invalid request', errors);
  return tx(async (t) => {
    const id = await insert('master_data_requests', { tenant_id: user.tenantId, entity: b.entity, action: b.action, title, details, requested_by: user.id }, t);
    await audit.logEvent('MASTER_REQUEST.CREATED', { entityType: 'master_request', entityId: id, entityLabel: title, after: { entity: b.entity, action: b.action, title } }, t);
    const admins = (await superAdmins(user.tenantId, t)).filter((x) => x !== Number(user.id));
    if (admins.length) {
      await notify.toUsers(t, { tenantId: user.tenantId, actorId: user.id, userIds: admins, eventCode: 'MASTER_REQUEST.CREATED', entityType: 'master_request', entityId: id, version: 1,
        title: `Master data request #${id}: ${title}`.slice(0, 250), body: `${ACTIONS[b.action]} · ${ENT[b.entity].label}\n\n${details}`,
        linkPath: '/admin' });
    }
    return { success: true, data: { id } };
  });
}

async function updateRequest(user, id, b = {}) {
  const s = await access(user);
  if (!s.all) throw E.forbidden('Only the Super Admin can update a request', { code: 'SECURITY.PERMISSION_DENIED' });
  const remark = String(b.remark || '').trim().slice(0, 2000);
  const status = b.status ? String(b.status) : null;
  if (status && !['in_progress', 'done', 'rejected'].includes(status)) throw E.badRequest('Invalid request', ['status must be in_progress, done or rejected']);
  if (status === 'rejected' && !remark) throw E.badRequest('Invalid request', ['Give a reason for rejecting']);
  if (!status && !remark) throw E.badRequest('Invalid request', ['Write a comment first']);
  if (!/^\d{1,10}$/.test(String(id))) throw E.notFound('Request');
  return tx(async (t) => {
    const cur = await one('SELECT *, LOWER(status) AS status FROM master_data_requests WHERE id = ? AND tenant_id = ? FOR UPDATE', [Number(id), user.tenantId], t);
    if (!cur) throw E.notFound('Request');
    if (status && ['done', 'rejected'].includes(cur.status)) throw E.conflict('This request is already closed', 'NO_CHANGE');
    const set = {};
    if (status) set.status = status.toUpperCase();
    if (status === 'done' || status === 'rejected') { set.resolved_by = user.id; set.resolved_at = new Date(); }
    if (remark) set.admin_remark = remark;
    await exec(`UPDATE master_data_requests SET ${Object.keys(set).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...Object.values(set), cur.id], t);
    await audit.logEvent('MASTER_REQUEST.UPDATED', { entityType: 'master_request', entityId: cur.id, entityLabel: cur.title,
      before: { status: cur.status }, after: { status: status || cur.status }, reason: remark || null }, t);
    if (Number(cur.requested_by) !== Number(user.id)) {
      await notify.toUsers(t, { tenantId: user.tenantId, actorId: user.id, userIds: [Number(cur.requested_by)], eventCode: 'MASTER_REQUEST.UPDATED', entityType: 'master_request',
        entityId: cur.id, version: Date.now() % 1e9, title: `Master data request #${cur.id}: ${status ? `now ${status.replace('_', ' ')}` : 'new comment'}`.slice(0, 250),
        body: remark || null, linkPath: '/admin' });
    }
    return { success: true };
  });
}

async function alerts(user) {
  const s = await access(user);
  if (!s.all) return { success: true, data: { open: 0, unseen: [], latest_id: 0 } };
  const [r] = await select("SELECT COUNT(*) n, COALESCE(MAX(id), 0) m FROM master_data_requests WHERE tenant_id = ? AND status IN ('PENDING','IN_PROGRESS')", [user.tenantId]);
  return { success: true, data: { open: Number(r.n), unseen: [], latest_id: Number(r.m) } };
}

module.exports = { meta, list, get, save, remove, requests, request, createRequest, updateRequest, alerts };
