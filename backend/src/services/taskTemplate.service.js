'use strict';
/*
 * Item 78 (idea list 2026-12-11, built 2026-12-14): task templates (tables task_templates + task_template_items, migration 021).
 * A ready set of tasks (e.g. Visual Aid + Cover Page + LBL) with task type, complexity, quantity and a default deadline
 * (working days from the day it is used, holidays skipped). On a project: "Add task" > "From a template" shows the
 * tasks (each can be changed or left out, an artist picked) and one click adds them all. "Save as template" on the
 * project's Tasks tab keeps the project's tasks as a new template.
 * A template belongs to one creative team (division); who may add tasks to the project may use, save and remove them.
 * Logged: TASK_TEMPLATE.SAVED / TASK_TEMPLATE.REMOVED / TASK_TEMPLATE.USED (+ every task's own TASK events).
 */
const crypto = require('crypto');
const { one, select, exec, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const rbac = require('./rbac.service');
const wrs = require('./workRequest.service');
const audit = require('./audit.service');
const tasks = require('./task.service');
const lead = require('../utils/leadTime');

const MAX_ITEMS = 30;
const CX = ['low', 'medium', 'high', 'ultra'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

async function projectRow(user, wrId) {
  const wr = await one(`SELECT * FROM work_requests WHERE ${isNaN(wrId) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`, [wrId, user.tenantId]);
  if (!wr) throw E.notFound('Work request');
  return wr;
}
async function projectOf(user, wrId) {
  const wr = await projectRow(user, wrId);
  await rbac.authorize(user, 'task.create', wrs.scopeOf(wr), { resourceType: 'work_request', resourceId: wr.id });
  return wr;
}
/*
 * user 2026-12-14: a manager / Creative Lead saves a template only from the tasks of THEIR team. On a project that
 * team is the project's own team, or another team that got tasks of it ("Others" / delegated). The template is kept
 * for that team. Returns the team (division) the user may save for, or throws 403.
 */
async function saveTeamOf(user, wr, divisionId) {
  const div = Number(divisionId) || Number(wr.handling_division_id);
  await rbac.authorize(user, 'task.create', { ...wrs.scopeOf(wr), handling_division_id: div }, { resourceType: 'work_request', resourceId: wr.id });
  if (div === Number(wr.handling_division_id)) return div; // the project's own team
  const [has] = await select(`SELECT COUNT(*) AS n FROM tasks WHERE work_request_id = ? AND handling_division_id = ? AND deleted_at IS NULL AND status <> 'CANCELLED'`, [wr.id, div]);
  if (!Number(has.n)) throw E.badRequest('Invalid task template', ['This project has no tasks of your team']);
  return div;
}
// a template of the user's tenant; the user must be able to add tasks for its team
async function templateOf(user, id, t) {
  const tpl = await one(`SELECT * FROM task_templates WHERE ${isNaN(id) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`, [id, user.tenantId], t);
  if (!tpl) throw E.notFound('Task template');
  await rbac.authorize(user, 'task.create', { tenant_id: user.tenantId, handling_division_id: tpl.division_id, requester_division_id: tpl.division_id },
    { resourceType: 'task_template', resourceId: tpl.id, t });
  return tpl;
}

// GET /work-requests/:id/task-templates : the project team's templates, each task with its suggested deadline
async function list(user, wrId) {
  const wr = await projectOf(user, wrId);
  const tpls = await select(`SELECT p.id, p.public_id, p.name, p.description, p.used_count, p.created_by, u.name AS created_by_name, p.updated_at
                               FROM task_templates p LEFT JOIN users u ON u.id = p.created_by
                              WHERE p.tenant_id = ? AND p.division_id = ? AND p.status = 'active' AND p.deleted_at IS NULL ORDER BY p.name`,
  [user.tenantId, wr.handling_division_id]);
  const items = await itemsOf(tpls.map((x) => x.id));
  const hol = await require('./holiday.service').set(user.tenantId);
  const today = lead.todayIndia();
  for (const x of items) x.suggested_deadline = x.deadline_days ? lead.addWorkingDays(today, Number(x.deadline_days), hol) : null;
  return { items: tpls.map((p) => ({ ...p, tasks: items.filter((i) => Number(i.template_id) === Number(p.id)) })), division_id: wr.handling_division_id };
}

function cleanItems(raw, errors) {
  const list = Array.isArray(raw) ? raw : [];
  if (!list.length) errors.push('items: add at least one task');
  if (list.length > MAX_ITEMS) errors.push(`items: at most ${MAX_ITEMS} tasks`);
  return list.slice(0, MAX_ITEMS).map((x, i) => {
    const title = String((x && x.title) || '').trim().slice(0, 255);
    const cx = x && x.complexity ? String(x.complexity).toLowerCase() : null;
    const days = x && x.deadlineDays !== undefined && x.deadlineDays !== null && x.deadlineDays !== '' ? Number(x.deadlineDays) : null;
    if (!title) errors.push(`items[${i}]: title is required`);
    if (!Number(x && x.taskTypeId)) errors.push(`items[${i}]: task type is required`);
    if (cx && !CX.includes(cx)) errors.push(`items[${i}]: complexity must be low, medium, high or ultra`);
    if (days !== null && (!Number.isInteger(days) || days < 0 || days > 365)) errors.push(`items[${i}]: deadlineDays must be 0-365`);
    return { sort_order: i + 1, title, task_type_id: Number(x && x.taskTypeId) || null, complexity: cx, quantity: Math.max(1, Math.min(9999, Number(x && x.quantity) || 1)),
      deadline_days: days, description: x && x.description ? String(x.description).slice(0, 5000) : null };
  });
}

// POST /work-requests/:id/task-templates : save a template for the project's team (new, or templateId = replace that one)
async function save(user, wrId, b = {}) {
  const wr = await projectRow(user, wrId);
  const div = await saveTeamOf(user, wr, b.divisionId);
  return write(user, div, b, b.templateId, wr.id);
}

// new or changed template of team `div` (existing = id of the template to replace). Same checks for every way in.
async function write(user, div, b, existing, wrId) {
  const errors = [];
  const name = String(b.name || '').trim().slice(0, 120);
  if (!name) errors.push('name is required');
  const items = cleanItems(b.items, errors);
  if (errors.length) throw E.badRequest('Invalid task template', errors);
  return tx(async (t) => {
    const { items: allowed } = await tasks.divisionTaskTypes(user.tenantId, div, t);
    const ok = new Set(allowed.map((x) => Number(x.id)));
    const bad = items.filter((x) => !ok.has(Number(x.task_type_id)));
    if (bad.length) throw E.badRequest('Invalid task template', bad.map((x) => `${x.title}: not a task type of this team`));
    let tpl = existing ? await templateOf(user, existing, t) : null;
    if (tpl && Number(tpl.division_id) !== Number(div)) throw E.badRequest('This template belongs to another team');
    const same = await one(`SELECT id FROM task_templates WHERE tenant_id = ? AND division_id = ? AND name = ? AND deleted_at IS NULL${tpl ? ' AND id <> ?' : ''}`,
      [user.tenantId, div, name, ...(tpl ? [tpl.id] : [])], t);
    if (same) throw E.conflict('A template with this name already exists for this team', 'TEMPLATE_NAME_TAKEN');
    const description = b.description ? String(b.description).trim().slice(0, 500) || null : null;
    let id;
    if (tpl) {
      id = tpl.id;
      await exec('UPDATE task_templates SET name = ?, description = ?, updated_by = ? WHERE id = ?', [name, description, user.id, id], t);
      await exec('DELETE FROM task_template_items WHERE template_id = ?', [id], t);
    } else {
      tpl = { public_id: crypto.randomUUID() };
      id = await insert('task_templates', { tenant_id: user.tenantId, public_id: tpl.public_id, division_id: div, name,
        description, created_by: user.id, updated_by: user.id }, t);
    }
    for (const x of items) await insert('task_template_items', { template_id: id, ...x }, t);
    await audit.logEvent('TASK_TEMPLATE.SAVED', { entityType: 'task_template', entityId: id, entityPublicId: tpl.public_id, entityLabel: name,
      divisionId: div, workRequestId: wrId || null, after: { name, tasks: items.map((x) => x.title), updated: Boolean(existing) } }, t);
    return { id, publicId: tpl.public_id, name, tasks: items.length };
  });
}

/*
 * Item 98 (user 2026-12-14): a "Task templates" page. Managers / Creative Leads keep their team's templates ready
 * without a project: list + search by name, create, edit, delete. Same rule as before: only the teams where the
 * user may add tasks (task.create). No DB change.
 */
async function teamsOf(user) {
  const ids = await rbac.visibleDivisions(user, 'task.create'); // 403 when the user may not add tasks anywhere
  if (ids && !ids.length) return [];
  return select(`SELECT id, name FROM divisions WHERE tenant_id = ? AND status = 'active'${ids ? ` AND id IN (${ids.map(() => '?').join(',')})` : " AND division_kind = 'creative'"} ORDER BY name`,
    [user.tenantId, ...(ids || [])]);
}
async function itemsOf(tplIds, t) {
  if (!tplIds.length) return [];
  return select(`SELECT i.id, i.template_id, i.sort_order, i.title, i.task_type_id, tt.name AS task_type, i.complexity, i.quantity, i.deadline_days, i.description
                   FROM task_template_items i LEFT JOIN task_types tt ON tt.id = i.task_type_id
                  WHERE i.template_id IN (${tplIds.map(() => '?').join(',')}) ORDER BY i.template_id, i.sort_order, i.id`, tplIds, t);
}
const TPL_COLS = `p.id, p.public_id, p.division_id, d.name AS division_name, p.name, p.description, p.used_count, p.created_by, u.name AS created_by_name,
                  p.updated_by, ub.name AS updated_by_name, p.created_at, p.updated_at`;
const TPL_FROM = `task_templates p JOIN divisions d ON d.id = p.division_id LEFT JOIN users u ON u.id = p.created_by LEFT JOIN users ub ON ub.id = p.updated_by`;

// GET /task-templates?q=&divisionId= : the templates of the user's teams (+ the teams, for the filter and the form)
async function listAll(user, q = {}) {
  const teams = await teamsOf(user);
  let ids = teams.map((x) => Number(x.id));
  if (Number(q.divisionId)) ids = ids.filter((x) => x === Number(q.divisionId));
  if (!ids.length) return { items: [], teams };
  const where = [`p.tenant_id = ?`, `p.status = 'active'`, `p.deleted_at IS NULL`, `p.division_id IN (${ids.map(() => '?').join(',')})`];
  const args = [user.tenantId, ...ids];
  const term = String(q.q || '').trim().slice(0, 100);
  if (term) { where.push('p.name LIKE ?'); args.push(`%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`); }
  const tpls = await select(`SELECT ${TPL_COLS} FROM ${TPL_FROM} WHERE ${where.join(' AND ')} ORDER BY d.name, p.name LIMIT 500`, args);
  const items = await itemsOf(tpls.map((x) => x.id));
  return { items: tpls.map((p) => ({ ...p, tasks: items.filter((i) => Number(i.template_id) === Number(p.id)) })), teams };
}
// GET /task-templates/:id
async function getOne(user, id) {
  const tpl = await templateOf(user, id);
  const row = await one(`SELECT ${TPL_COLS} FROM ${TPL_FROM} WHERE p.id = ?`, [tpl.id]);
  return { ...row, tasks: await itemsOf([tpl.id]) };
}
// GET /task-templates/task-types?divisionId= : the task types a template of that team may use
async function typesOf(user, divisionId) {
  const div = Number(divisionId);
  if (!div) throw E.badRequest('Invalid request', ['divisionId is required']);
  await rbac.authorize(user, 'task.create', { tenant_id: user.tenantId, handling_division_id: div, requester_division_id: div }, { resourceType: 'division', resourceId: div });
  const { items } = await tasks.divisionTaskTypes(user.tenantId, div);
  return { items };
}
// POST /task-templates { divisionId, name, description, items } : a new template without a project
async function create(user, b = {}) {
  let div = Number(b.divisionId);
  if (!div) {
    const teams = await teamsOf(user);
    if (teams.length !== 1) throw E.badRequest('Invalid task template', ['divisionId: choose the team']);
    div = Number(teams[0].id);
  }
  await rbac.authorize(user, 'task.create', { tenant_id: user.tenantId, handling_division_id: div, requester_division_id: div }, { resourceType: 'division', resourceId: div });
  return write(user, div, b, null, null);
}
// PUT /task-templates/:id { name, description, items } : change a template (its team stays)
async function update(user, id, b = {}) {
  const tpl = await templateOf(user, id);
  return write(user, Number(tpl.division_id), b, tpl.id, null);
}

// DELETE /task-templates/:id (kept in the DB, hidden)
async function remove(user, id) {
  return tx(async (t) => {
    const tpl = await templateOf(user, id, t);
    await exec('UPDATE task_templates SET deleted_at = UTC_TIMESTAMP(3), status = \'inactive\', updated_by = ? WHERE id = ?', [user.id, tpl.id], t);
    await audit.logEvent('TASK_TEMPLATE.REMOVED', { entityType: 'task_template', entityId: tpl.id, entityPublicId: tpl.public_id, entityLabel: tpl.name,
      divisionId: tpl.division_id, before: { name: tpl.name } }, t);
    return { id: tpl.id, removed: true };
  });
}

// POST /work-requests/:id/tasks/from-template : { templateId, tasks: [{ title, taskTypeId, complexity, quantity, deadline, assigneeUserId, description }] }
// The manager may change or leave out tasks before adding. Everything is checked first, then the tasks are made one by one
// (each the normal "Add task": same rules, same logs and mails).
async function use(user, wrId, b = {}) {
  const wr = await projectOf(user, wrId);
  const tpl = await templateOf(user, b.templateId);
  if (Number(tpl.division_id) !== Number(wr.handling_division_id)) throw E.badRequest('This template belongs to another team');
  const list = Array.isArray(b.tasks) ? b.tasks : [];
  const errors = [];
  if (!list.length) errors.push('tasks: choose at least one task');
  if (list.length > MAX_ITEMS) errors.push(`tasks: at most ${MAX_ITEMS}`);
  const { items: allowed } = await tasks.divisionTaskTypes(user.tenantId, wr.handling_division_id);
  const ok = new Set(allowed.map((x) => Number(x.id)));
  list.forEach((x, i) => {
    const n = `${i + 1}. ${String((x && x.title) || '').trim() || 'task'}`;
    if (!String((x && x.title) || '').trim()) errors.push(`${n}: title is required`);
    if (!ok.has(Number(x && x.taskTypeId))) errors.push(`${n}: choose a task type of this team`);
    if (!CX.includes(String((x && x.complexity) || '').toLowerCase())) errors.push(`${n}: choose the complexity`);
    // item 105 (C1): person + deadline for every task, also from a template
    if (!Number(x && x.assigneeUserId)) errors.push(`${n}: choose who does it`);
    if (!x || !x.deadline) errors.push(`${n}: choose a deadline`);
    else if (!DATE.test(String(x.deadline)) || !require('./deadline.service').isDate(x.deadline)) errors.push(`${n}: deadline must be YYYY-MM-DD`);
    else if (String(x.deadline) < lead.todayIndia()) errors.push(`${n}: the deadline is in the past`);
  });
  if (!['MANAGER_ACCEPTED', 'IN_PROGRESS', 'COMPLETED'].includes(wr.status)) errors.push( // item 97: completed = reopens on the first task
    `Tasks can be added only after the request is accepted (now ${wr.status})`);
  if (errors.length) throw E.badRequest('Cannot add the tasks', errors);
  const made = [];
  for (const x of list) {
    const r = await tasks.create(user, wr.id, { title: String(x.title).trim(), taskTypeId: Number(x.taskTypeId), complexity: String(x.complexity).toLowerCase(),
      quantity: Number(x.quantity) || 1, deadline: x.deadline || undefined, assigneeUserId: Number(x.assigneeUserId) || undefined,
      description: x.description ? String(x.description) : undefined });
    made.push({ id: r.id, publicId: r.publicId, taskNo: r.taskNo });
  }
  await exec('UPDATE task_templates SET used_count = used_count + 1 WHERE id = ?', [tpl.id]);
  await audit.logEvent('TASK_TEMPLATE.USED', { entityType: 'task_template', entityId: tpl.id, entityPublicId: tpl.public_id, entityLabel: tpl.name,
    divisionId: tpl.division_id, workRequestId: wr.id, after: { tasks: made.map((m) => m.taskNo) } });
  return { template: tpl.name, created: made.length, tasks: made };
}

module.exports = { list, save, remove, use, listAll, getOne, typesOf, create, update };
