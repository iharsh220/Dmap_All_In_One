// One work request: what is needed, whose turn it is (one-tap actions), its tasks,
// files, comments and the timeline.
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get, post } from '../assets/js/core/api.js';
import { href } from '../assets/js/core/router.js';
import { can, kind } from '../assets/js/core/session.js';
import { fmtDate, dueInfo, prio, modal, field, toast, refreshPage } from '../assets/js/core/ui.js';
import { statusBadge, pinButton } from '../components/list.js';
import { actionBar } from '../components/actions.js';
import { filesPanel } from '../components/files.js';
import { commentsPanel } from '../components/comments.js';
import { timeline } from '../components/timeline.js';

const CLOSED = ['COMPLETED', 'REJECTED', 'CANCELLED'];

export default async function requestDetail({ el, params, title }) {
  const wr = await get(`/work-requests/${encodeURIComponent(params.id)}`);
  const pmt = kind() === 'pmt';
  title(wr.request_no || 'Request');
  const reload = () => refreshPage();
  const due = dueInfo(wr.due_date, CLOSED.includes(wr.status));

  el.append(h('div.detail-head',
    h('div.grow',
      h('div.crumb', h('a', { href: href('/work-requests') }, pmt ? 'Projects' : 'Requests'), icon('chevronRight'), h('span', wr.request_no || '')),
      h('h1', wr.title),
      h('div.row', statusBadge('work_request', wr.status), prio(wr.priority), due ? h('span.small', { class: due.cls }, icon('calendar'), ' ', due.text) : null)),
    pinButton('work-requests', wr, null)));

  el.append(actionBar({ entity: 'work_request', row: wr, workRequestId: wr.id, onDone: reload }));

  // left column
  const details = h('div.card',
    h('div.card-head', h('h2', 'Details')),
    h('div.card-body.stack',
      h('dl.kv',
        kv('Kind of work', wr.request_type), kv('Project type', wr.project_type), kv('Brand', wr.brand),
        kv('Requested by', wr.requester_name), kv('Requester division', wr.requester_division), kv('Creative team', wr.handling_division),
        kv('Needed by', wr.due_date ? fmtDate(wr.due_date) : null), kv('Raised on', fmtDate(wr.requested_at || wr.created_at)),
        kv('Manager', wr.managers && wr.managers.length ? wr.managers.map((m) => m.name).join(', ') : null)),
      h('div', h('div.label', { style: { marginBottom: '6px' } }, 'What is needed'), h('div.prose', wr.description || '—')),
      wr.remarks ? h('div', h('div.label', { style: { marginBottom: '6px' } }, 'Remarks'), h('div.prose', wr.remarks)) : null,
      wr.cancel_reason ? h('div.warn-box', icon('info'), h('div', h('b', 'Reason: '), wr.cancel_reason)) : null));

  const canMakeTask = can('task.create') && ['MANAGER_ACCEPTED', 'IN_PROGRESS', 'COMPLETED'].includes(wr.status);
  const tasksCard = h('div.card',
    h('div.card-head', h('h2', `Tasks (${wr.tasks.length})`),
      canMakeTask ? h('button.btn.btn-sm.btn-primary', { type: 'button', onclick: () => newTask(wr, reload) }, icon('plus'), 'Add task') : null),
    wr.tasks.length ? h('div', wr.tasks.map((t) => h('a.item-card', { href: href(`/tasks/${t.id}`) },
      h('div.top', h('div.t', t.title, h('div.small.light', { style: { fontWeight: 500 } }, `${t.task_no} · R${t.current_revision_no}`))),
      h('div.meta', statusBadge('task', t.status), t.assignee_name ? h('span', icon('user'), ' ', t.assignee_name) : h('span.light', 'Not assigned'),
        t.deadline ? h('span', fmtDate(t.deadline)) : null))))
      : h('div.empty', { style: { padding: '24px' } }, h('p', canMakeTask ? 'No tasks yet. Add the first task and assign an artist.' : 'No tasks yet.')));

  const comments = commentsPanel(`/work-requests/${wr.id}`);
  const left = h('div.stack', details, tasksCard, h('div.card', h('div.card-head', h('h2', 'Comments')), h('div.card-body', comments.el)));

  // right column
  const files = filesPanel(`/work-requests/${wr.id}`, { canUpload: can('attachment.upload'), purpose: pmt ? 'pmt_upload' : undefined });
  const right = h('div.stack',
    h('div.card', { id: 'files' }, h('div.card-head', h('h2', 'Files')), h('div.card-body', files.el)),
    h('div.card', h('div.card-head', h('h2', 'Timeline')), h('div.card-body', timeline('work_request', wr.history))));

  el.append(h('div.grid-2', left, right));
}

const kv = (k, v) => (v ? [h('div', h('dt', k), h('dd', String(v)))] : null);

async function newTask(wr, done) {
  const types = (await get('/reference/task-types')).items;
  const titleIn = h('input.input', { maxlength: '255', placeholder: 'e.g. Banner 1080×1080' });
  const typeSel = h('select.select', h('option', { value: '' }, 'Choose…'), types.map((t) => h('option', { value: String(t.id) }, t.name)));
  const dl = h('input.input', { type: 'date', min: new Date().toISOString().slice(0, 10) });
  const qty = h('input.input', { type: 'number', min: '1', value: '1' });
  const desc = h('textarea.textarea', { rows: '3', placeholder: 'Instructions for the artist (optional)' });
  const people = await get(`/work-requests/${wr.id}/assignees`).catch(() => ({ items: [] }));
  const who = h('select.select', h('option', { value: '' }, 'Assign later'),
    people.items.map((p) => h('option', { value: String(p.id) }, `${p.name} · ${p.open_tasks} open`)));
  modal({ title: 'Add task', wide: true,
    body: h('div.form-grid', h('div.span-2', field('Title', titleIn, { required: true })), field('Task type', typeSel, { required: true }), field('Artist', who),
      field('Deadline', dl), field('Quantity', qty), h('div.span-2', field('Instructions', desc))),
    actions: [{ label: 'Cancel' }, { label: 'Create task', kind: 'primary', onClick: async () => {
      if (!titleIn.value.trim() || !typeSel.value) { toast('Title and task type are needed', 'err'); return false; }
      const res = await post(`/work-requests/${wr.id}/tasks`, { title: titleIn.value.trim(), taskTypeId: Number(typeSel.value),
        assigneeUserId: Number(who.value) || undefined, deadline: dl.value || undefined, quantity: Number(qty.value) || undefined,
        description: desc.value.trim() || undefined });
      toast(`Task ${res.taskNo || ''} created${who.value ? ' and assigned' : ''}`);
      await done();
      return true;
    } }] });
}
