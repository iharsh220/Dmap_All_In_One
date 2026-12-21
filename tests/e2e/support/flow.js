'use strict';
// Set-up by API (fast): brings a project / task to the state a case needs. The action under test is always done on the screen.
const { api, one, q, workday, ist, loadPeople, taskRow, wrRow } = require('./fx');
const DESC = 'This project needs a clear and simple design for our doctors. It explains the main benefits, the correct dose and the safety notes in easy words, with our brand colours, two product photos and one short table.';
const ok = (r, what) => { if (r.status >= 400) throw new Error(`set-up "${what}" failed: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`); return r.body; };
let n = 0; const uniq = (t) => `E2E ${t} ${Date.now().toString(36)}${(n++).toString(36)}`;

async function typeFor(divisionId) {
  return one(`SELECT rt.id, rt.name, (SELECT MIN(x.project_type_id) FROM request_type_project_types x JOIN project_types p ON p.id = x.project_type_id AND p.status = 'active' WHERE x.request_type_id = rt.id) project_type_id
    FROM request_types rt JOIN request_type_divisions d ON d.request_type_id = rt.id WHERE rt.status = 'active' AND d.division_id = ? ORDER BY project_type_id IS NULL, rt.id LIMIT 1`, [divisionId]);
}
async function newWr({ by = 'pmt', div = 'Graphic', title = uniq('project'), ...x } = {}) {
  const P = await loadPeople(); const t = await typeFor(P.div[div]);
  const r = ok(await api(by, 'POST', '/work-requests', { title, description: DESC, brand: 'Azithral', requestTypeId: t.id, projectTypeId: t.project_type_id || undefined, priority: 'low',
    dueDate: workday(20), executionDate: workday(25), requesterDivisionId: P[by].division_id, handlingDivisionId: P.div[div], brief: { output_devices: ['Print'], target_audience: ['Doctors'] }, ...x }), 'new request');
  return wrRow(r.id);
}
const act = async (kind, id, who, code, body = {}) => { const row = kind === 'task' ? await taskRow(id) : await wrRow(id);
  return api(who, 'POST', `/${kind === 'task' ? 'tasks' : 'work-requests'}/${row.id}/transitions/${code}`, { rowVersion: row.row_version, ...body }); };
const wrDo = async (id, who, code, body) => ok(await act('wr', id, who, code, body), code);
const taskDo = async (id, who, code, body) => ok(await act('task', id, who, code, body), code);
async function accepted(o) { const w = await newWr(o); await wrDo(w.id, (o && o.mgr) || 'mgr', 'accept'); return wrRow(w.id); }
async function newTask(wr, { by = 'mgr', to = 'art', ...x } = {}) {
  const P = await loadPeople(); const types = ok(await api(by, 'GET', `/work-requests/${wr.id}/task-types`), 'task types').items;
  const r = ok(await api(by, 'POST', `/work-requests/${wr.id}/tasks`, { title: uniq('task'), taskTypeId: types[0].id, complexity: 'medium', quantity: 2, deadline: workday(10),
    assigneeUserId: to ? P[to].id : undefined, ...x }), 'new task');
  return taskRow(r.id || r.taskId);
}
const submitBody = async (id, who, o = {}) => { const f = (await api(who, 'GET', `/tasks/${id}/submit-form`)).body; return { comment: 'Work is ready', link: 'https://example.com/e2e-work', quantity: f && f.quantity ? 2 : undefined, metrics: {}, ...o }; };
const STEPS = ['ASSIGNED', 'ARTIST_ACCEPTED', 'IN_PROGRESS', 'MANAGER_REVIEW', 'PMT_REVIEW', 'COMPLETED'];
// a task in the wanted state; returns { wr, task }
async function taskIn(state, { wr, art = 'art', mgr = 'mgr', pmt = 'pmt', ...x } = {}) {
  const w = wr || await accepted({ by: pmt }); let t = await newTask(w, { by: mgr, to: art, ...x });
  const upto = STEPS.indexOf(state);
  if (upto >= 1) await taskDo(t.id, art, 'artist_accept', { startDate: workday(0) });
  if (upto >= 2) { t = await taskRow(t.id); if (t.status === 'ARTIST_ACCEPTED') await taskDo(t.id, art, 'start'); }
  if (upto >= 3) await taskDo(t.id, art, 'submit', await submitBody(t.id, art));
  if (upto >= 4) await taskDo(t.id, mgr, 'manager_approve');
  if (upto >= 5) await taskDo(t.id, pmt, 'pmt_approve');
  return { wr: await wrRow(w.id), task: await taskRow(t.id) };
}
module.exports = { newWr, accepted, newTask, taskIn, taskDo, wrDo, act, submitBody, uniq, typeFor, DESC, ok, ist, q };
