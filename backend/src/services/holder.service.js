'use strict';
/*
 * Item 119 (A3, A9, A10; user 2026-12-17): who has a project / task / change now, by name and role, for every role:
 * "Ravi (Artist)", "Priya (Manager)", "Asha (Requester, on hold)". Shown next to the status ("With: ...") and in the
 * Dashboard / Excel column "With". The requester never sees artist names: they read "Creative team".
 *
 * Task rule (the step it is on):
 *   ASSIGNED, ARTIST_ACCEPTED, IN_PROGRESS, MANAGER_REWORK        -> the person it is given to (Artist)
 *   UNASSIGNED, CHANGES_REQUESTED, CHANGE_ACCEPTED, MANAGER_REVIEW -> its task manager (sister vertical manager when given away)
 *   PMT_REVIEW                                                     -> the requester
 *   ON_HOLD                                                        -> whoever put it on hold ("..., on hold")
 *   COMPLETED, CANCELLED                                           -> nobody
 * Project: DRAFT / DEFERRED -> requester; REQUESTED -> "Manager · <vertical>"; ON_HOLD -> who held it;
 *   accepted / in progress -> the people its open tasks are with (no open task: the project manager); closed -> nobody.
 */
const { select } = require('../utils/db');

const ARTIST_STEPS = ['ASSIGNED', 'ARTIST_ACCEPTED', 'IN_PROGRESS', 'MANAGER_REWORK'];
const MANAGER_STEPS = ['UNASSIGNED', 'CHANGES_REQUESTED', 'CHANGE_ACCEPTED', 'MANAGER_REVIEW'];
const ids = (list) => [...new Set(list.map(Number).filter(Boolean))];
const marks = (list) => list.map(() => '?').join(',');
const text = (w) => (w ? `${w.name} (${w.role}${w.on_hold ? ', on hold' : ''})` : null);

// last hold step of each entity: { id -> { by, name, code } }
async function holds(entity, list) {
  if (!list.length) return new Map();
  const rows = await select(`SELECT sh.entity_id, sh.transition_code, sh.actor_user_id, u.name FROM status_history sh LEFT JOIN users u ON u.id = sh.actor_user_id
    WHERE sh.entity_type = ? AND sh.entity_id IN (${marks(list)}) AND sh.transition_code IN ('hold','pmt_hold') ORDER BY sh.id`, [entity, ...list]);
  const out = new Map(); rows.forEach((r) => out.set(Number(r.entity_id), { by: r.actor_user_id, name: r.name, code: r.transition_code }));
  return out;
}

// rows: tasks with id, status, work_request_id, current_revision_id, responsible_manager_id
async function forTasks(rows, { pmtView = false } = {}) {
  const out = new Map();
  if (!rows.length) return out;
  const tIds = ids(rows.map((r) => r.id)); const wIds = ids(rows.map((r) => r.work_request_id));
  const [asg, held, wrs] = await Promise.all([
    select(`SELECT ta.task_id, ta.revision_id, ta.assignment_role, u.id, u.name FROM task_assignments ta JOIN users u ON u.id = ta.assignee_user_id
      WHERE ta.task_id IN (${marks(tIds)}) AND ta.status IN ('PENDING','ACCEPTED') ORDER BY ta.id`, tIds),
    holds('task', tIds),
    wIds.length ? select(`SELECT wr.id, u.id AS uid, u.name FROM work_requests wr JOIN users u ON u.id = wr.requester_user_id WHERE wr.id IN (${marks(wIds)})`, wIds) : [],
  ]);
  const mgrIds = ids(rows.map((r) => r.responsible_manager_id));
  const mgrs = mgrIds.length ? await select(`SELECT id, name FROM users WHERE id IN (${marks(mgrIds)})`, mgrIds) : [];
  const nameOf = new Map(mgrs.map((u) => [Number(u.id), u.name]));
  const req = new Map(wrs.map((w) => [Number(w.id), { id: w.uid, name: w.name }]));
  for (const t of rows) {
    const cur = asg.filter((a) => Number(a.task_id) === Number(t.id) && (!t.current_revision_id || Number(a.revision_id) === Number(t.current_revision_id)));
    const artist = cur.filter((a) => a.assignment_role === 'artist').pop();
    const delegated = cur.filter((a) => a.assignment_role === 'delegated_manager').pop();
    const manager = delegated ? { id: delegated.id, name: delegated.name } : t.responsible_manager_id ? { id: t.responsible_manager_id, name: nameOf.get(Number(t.responsible_manager_id)) } : null;
    const r = req.get(Number(t.work_request_id));
    let w = null;
    if (ARTIST_STEPS.includes(t.status) && artist) w = { user_id: artist.id, name: pmtView ? 'Creative team' : artist.name, role: pmtView ? 'Creative' : 'Artist' };
    else if (MANAGER_STEPS.includes(t.status) && manager && manager.name) w = { user_id: manager.id, name: manager.name, role: 'Manager' };
    else if (t.status === 'PMT_REVIEW' && r) w = { user_id: r.id, name: r.name, role: 'Requester' };
    else if (t.status === 'ON_HOLD') {
      const h = held.get(Number(t.id));
      if (h) w = { user_id: h.by, name: h.name || 'Someone', role: h.code === 'pmt_hold' ? 'Requester' : 'Manager', on_hold: true };
    }
    out.set(Number(t.id), w ? { ...w, text: text(w) } : null);
  }
  return out;
}

// rows: work requests with id, status, requester_user_id, handling_division_id
async function forProjects(rows, { pmtView = false } = {}) {
  const out = new Map();
  if (!rows.length) return out;
  const wIds = ids(rows.map((r) => r.id));
  const [tasks, held, people, divs, pms] = await Promise.all([
    select(`SELECT id, status, work_request_id, current_revision_id, responsible_manager_id FROM tasks
      WHERE work_request_id IN (${marks(wIds)}) AND deleted_at IS NULL AND status NOT IN ('COMPLETED','CANCELLED')`, wIds),
    holds('work_request', wIds),
    select(`SELECT id, name FROM users WHERE id IN (${marks(ids(rows.map((r) => r.requester_user_id)))})`, ids(rows.map((r) => r.requester_user_id))),
    select(`SELECT id, name FROM divisions WHERE id IN (${marks(ids(rows.map((r) => r.handling_division_id)).concat([0]))})`, ids(rows.map((r) => r.handling_division_id)).concat([0])),
    select(`SELECT m.work_request_id, u.id, u.name FROM work_request_managers m JOIN users u ON u.id = m.manager_user_id
      WHERE m.work_request_id IN (${marks(wIds)}) AND m.released_at IS NULL ORDER BY m.id`, wIds),
  ]);
  const tw = await forTasks(tasks, { pmtView });
  const who = new Map(people.map((u) => [Number(u.id), u.name])); const div = new Map(divs.map((d) => [Number(d.id), d.name]));
  for (const w of rows) {
    let list = [];
    if (w.status === 'DRAFT' && (w.send_on || w.phase === 'scheduled')) list = []; // item 144: nobody has to act, it is sent on its day
    else if (['DRAFT', 'DEFERRED'].includes(w.status)) list = [{ user_id: w.requester_user_id, name: who.get(Number(w.requester_user_id)), role: 'Requester' }];
    else if (w.status === 'REQUESTED') list = [{ name: `Manager · ${div.get(Number(w.handling_division_id)) || 'the creative team'}`, role: 'Manager', team: true }];
    else if (w.status === 'ON_HOLD') { const h = held.get(Number(w.id)); if (h) list = [{ user_id: h.by, name: h.name, role: 'Manager', on_hold: true }]; }
    else if (['MANAGER_ACCEPTED', 'IN_PROGRESS'].includes(w.status)) {
      const open = tasks.filter((t) => Number(t.work_request_id) === Number(w.id)).map((t) => tw.get(Number(t.id))).filter(Boolean);
      const seen = new Set(); list = open.filter((x) => { const k = x.text; if (seen.has(k)) return false; seen.add(k); return true; });
      if (!list.length) { const pm = pms.find((m) => Number(m.work_request_id) === Number(w.id)); if (pm) list = [{ user_id: pm.id, name: pm.name, role: 'Manager' }]; }
    }
    const texts = list.map((x) => (x.team ? x.name : text(x))).filter(Boolean);
    out.set(Number(w.id), texts.length ? { text: texts.join(', '), people: list, on_hold: list.some((x) => x.on_hold) } : null);
  }
  return out;
}

module.exports = { forTasks, forProjects, text, ARTIST_STEPS, MANAGER_STEPS };
