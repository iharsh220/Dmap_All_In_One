// Item 123 + 125 (user 2026-12-18 "admin sab kar sakta hai"): the Super Admin corrects any project / task (V1) / change
// directly, also when it is completed or cancelled: status, dates, work pages, names, descriptions, types, vertical,
// requester, managers and the artist of a round. A reason is required; every save is tracked (timeline
// "Corrected by the admin", audit log with old -> new values). Only people with user.manage see the button.
import { h, icon } from '../assets/js/core/dom.js';
import { get, put } from '../assets/js/core/api.js';
import { can } from '../assets/js/core/session.js';
import { modal, field, toast, toastError, refreshPage } from '../assets/js/core/ui.js';

const nice = (s) => String(s || '').toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
// [key, label, kind, options list]; kinds: status, date, number, text, area, pick
const WORK = [['status', 'Status', 'status'], ['start_date', 'Start date', 'date'], ['end_date', 'End date', 'date'], ['deadline', 'Deadline', 'date'], ['quantity', 'Work pages', 'number']];
const FIELDS = {
  project: [
    ['Status and date', [['status', 'Status', 'status'], ['due_date', 'Tentative date', 'date'], ['execution_date', 'Go live date', 'date']]],
    ['Details', [['title', 'Project name', 'text'], ['brand', 'Brand', 'text'], ['description', 'Description', 'area']]],
    ['Type and people', [['request_type_id', 'Type of work', 'pick', 'request_types'], ['project_type_id', 'Type of project', 'pick', 'project_types'],
      ['handling_division_id', 'Vertical', 'pick', 'divisions'], ['requester_user_id', 'Requester', 'pick', 'users'], ['manager_user_id', 'Project manager', 'pick', 'users']]],
  ],
  task: [
    ['Status, dates and pages (V1)', WORK],
    ['Details', [['title', 'Task name', 'text'], ['description', 'Description', 'area'], ['task_type_id', 'Task type', 'pick', 'task_types']]],
    ['People', [['manager_user_id', 'Task manager', 'pick', 'users'], ['artist_user_id', 'Artist (V1)', 'pick', 'users']]],
  ],
  change: [
    ['Status, dates and pages', WORK],
    ['Details', [['reason', 'What has to change', 'area'], ['description', 'Details of the change', 'area']]],
    ['People', [['artist_user_id', 'Artist (this change)', 'pick', 'users']]],
  ],
};
const all = (type) => FIELDS[type].flatMap(([, list]) => list);

export function correctButton(type, id) {
  if (!can('user.manage') || !id) return null;
  return h('button.btn.btn-sm.btn-secondary', { type: 'button', title: 'Super Admin: correct any data (tracked)', onclick: () => openCorrect(type, id) },
    icon('edit'), 'Correct data');
}

function control(d, [k, , kind, list]) {
  const v = d.values[k];
  if (kind === 'status') return h('select.input', d.statuses.map((s) => h('option', { value: s, selected: s === v }, nice(s))));
  if (kind === 'number') return h('input.input', { type: 'number', min: '0', step: '1', value: v ?? 0 });
  if (kind === 'date') return h('input.input', { type: 'date', 'data-work': true, value: v || '' }); // item 169: working days only
  if (kind === 'area') { const a = h('textarea.input', { rows: 3 }); a.value = v || ''; return a; }
  if (kind === 'pick') {
    const opts = (d.options && d.options[list]) || [];
    return h('select.input', h('option', { value: '' }, '— not set —'),
      opts.map((o) => h('option', { value: String(o.id), selected: Number(v) === Number(o.id) }, o.name)));
  }
  return h('input.input', { type: 'text', value: v || '' });
}
const nowText = (d, [k, , kind, list]) => {
  const v = d.values[k];
  if (v === null || v === undefined || v === '') return 'Now: empty';
  if (kind === 'status') return `Now: ${nice(v)}`;
  if (kind === 'pick') { const o = ((d.options && d.options[list]) || []).find((x) => Number(x.id) === Number(v)); return `Now: ${o ? o.name : `#${v}`}`; }
  if (kind === 'area' || kind === 'text') return null;
  return `Now: ${v}`;
};
const sameValue = (kind, now, was) => {
  if (kind === 'pick') return String(now || '') === String(was ?? '');
  if (kind === 'text' || kind === 'area') return String(now || '').trim() === String(was ?? '').trim();
  return String(now ?? '') === String(was ?? '');
};

async function openCorrect(type, id) {
  let d;
  try { d = await get(`/admin/correct/${type}/${id}`); } catch (e) { toastError(e); return; }
  const inputs = {};
  const groups = FIELDS[type].map(([head, list]) => h('fieldset.stack', { style: { border: '1px solid var(--line, #ddd)', borderRadius: '8px', padding: '10px 12px' } },
    h('legend.small', { style: { fontWeight: 600, padding: '0 6px' } }, head),
    ...list.map((f) => { inputs[f[0]] = control(d, f); return field(f[1], inputs[f[0]], { hint: nowText(d, f) || undefined }); })));
  const reason = h('textarea.input', { rows: 3, maxlength: '1000', placeholder: 'Why is this corrected? (saved in the log)' });
  const note = h('p.small.muted', 'Changes the saved data directly, also for completed or cancelled work. No one is notified. Your name, the time, the reason and the old and new values are kept in the log and on the timeline.');
  modal({
    title: `Correct data · ${d.no}${d.version ? ` · ${d.version}` : ''}`,
    wide: true,
    body: h('div.stack', note, ...groups, field('Reason', reason, { required: true })),
    actions: [{ label: 'Cancel' }, { label: 'Save correction', kind: 'primary', onClick: async () => {
      const body = { reason: reason.value.trim() };
      for (const [k, , kind] of all(type)) {
        const now = inputs[k].value;
        if (sameValue(kind, now, d.values[k])) continue;
        body[k] = kind === 'number' ? Number(now) : kind === 'pick' ? (now ? Number(now) : null) : (now === '' ? null : now);
      }
      if (Object.keys(body).length === 1) { toast('Nothing changed', 'err'); return false; }
      if (body.reason.length < 5) { toast('Write why you correct this', 'err'); return false; }
      try { const r = await put(`/admin/correct/${type}/${id}`, body); toast(r.changed && r.changed.length ? 'Corrected and logged' : 'Nothing changed'); }
      catch (e) { toastError(e); return false; }
      refreshPage(); return true;
    } }],
  });
}
