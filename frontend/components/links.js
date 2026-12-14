// Item 73 (user 2026-12-11): linked work. A task waits for other tasks of the project (e.g. Web waits for
// Graphic + Video): it can be assigned but not started until they are approved by their manager.
import { h, icon } from '../assets/js/core/dom.js';
import { get, put } from '../assets/js/core/api.js';
import { href } from '../assets/js/core/router.js';
import { field, modal, toast } from '../assets/js/core/ui.js';
import { statusBadge } from './list.js';

export function waitsForPicker(tasks = [], { except = null, chosen = [] } = {}) {
  const list = tasks.filter((t) => t.status !== 'CANCELLED' && t.id !== except);
  if (!list.length) return { el: null, value: () => [] };
  const boxes = list.map((t) => { const cb = h('input', { type: 'checkbox', value: String(t.id), checked: chosen.includes(t.id) });
    return { cb, row: h('label.wf-row', cb, h('span', h('b', t.task_no), ` ${t.title}`), t.handling_division ? h('span.ptag.t-role', t.handling_division) : null) }; });
  const el = field('Waits for (linked work)', h('div.wf-list', h('div.small.muted', 'Tick the tasks this one needs first. It can be assigned now, and started when they are approved.'),
    boxes.map((b) => b.row)));
  return { el, value: () => boxes.filter((b) => b.cb.checked).map((b) => Number(b.cb.value)) };
}


// task page: what this task waits for (and what waits for it); the manager can change the links
export function linksCard(t, { canEdit = false, onDone } = {}) {
  const wf = t.waits_for || []; const un = t.unlocks || [];
  if (!wf.length && !un.length && !canEdit) return null;
  const row = (l, done) => h('div.wf-item', h('a', { href: href(`/tasks/${l.public_id}`) }, h('b', l.task_no), ` ${l.title}`),
    l.division ? h('span.ptag.t-role', l.division) : null, h('div.grow'),
    done === undefined ? statusBadge('task', l.status) : done ? h('span.mchip.c-green', 'Approved') : h('span.mchip.c-change', 'Not approved yet'));
  const edit = canEdit ? h('button.btn.btn-sm.btn-secondary', { type: 'button', onclick: () => editLinks(t, onDone) }, icon('edit'), ' Change') : null;
  return h('div.card', { id: 'links' }, h('div.card-head', h('h2', 'Linked work'), h('div.grow'), edit), h('div.card-body.stack',
    wf.length ? h('div.stack', h('div.label', `Waits for (${wf.filter((l) => l.done).length}/${wf.length} approved)`), wf.map((l) => row(l, l.done)))
      : h('p.small.muted', 'This task does not wait for other work.'),
    un.length ? h('div.stack', h('div.label', 'These tasks wait for this one'), un.map((l) => row(l))) : null));
}

async function editLinks(t, onDone) {
  const wr = await get(`/work-requests/${t.request_id}`);
  const pk = waitsForPicker(wr.tasks, { except: t.id, chosen: (t.waits_for || []).map((l) => l.id) });
  if (!pk.el) { toast('There is no other task in this project to link', 'err'); return; }
  modal({ title: `Linked work · ${t.task_no}`, body: pk.el, actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', onClick: async () => {
    const r = await put(`/tasks/${t.id}/links`, { waitsFor: pk.value() });
    toast(r.waiting && r.waiting.length ? `Saved. Waits for ${r.waiting.join(', ')}` : 'Saved. Nothing to wait for now');
    if (onDone) await onDone();
    return true;
  } }] });
}
