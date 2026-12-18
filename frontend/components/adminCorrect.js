// Item 123 (user 2026-12-18): the Super Admin corrects any project / task (V1) / change directly:
// status, start date, end date, deadline, work pages. A reason is required; every save is tracked
// (timeline "Corrected by the admin", audit log with old -> new values). Only people with user.manage see the button.
import { h, icon } from '../assets/js/core/dom.js';
import { get, put } from '../assets/js/core/api.js';
import { can } from '../assets/js/core/session.js';
import { modal, field, toast, toastError, refreshPage } from '../assets/js/core/ui.js';

const nice = (s) => String(s || '').toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const FIELDS = {
  project: [['status', 'Status'], ['due_date', 'Needed by']],
  task: [['status', 'Status'], ['start_date', 'Start date'], ['end_date', 'End date'], ['deadline', 'Deadline'], ['quantity', 'Work pages']],
  change: [['status', 'Status'], ['start_date', 'Start date'], ['end_date', 'End date'], ['deadline', 'Deadline'], ['quantity', 'Work pages']],
};

export function correctButton(type, id) {
  if (!can('user.manage') || !id) return null;
  return h('button.btn.btn-sm.btn-secondary', { type: 'button', title: 'Super Admin: correct wrong data (tracked)', onclick: () => openCorrect(type, id) },
    icon('edit'), 'Correct data');
}

async function openCorrect(type, id) {
  let d;
  try { d = await get(`/admin/correct/${type}/${id}`); } catch (e) { toastError(e); return; }
  const inputs = {};
  const rows = FIELDS[type].map(([k, label]) => {
    const v = d.values[k];
    let el;
    if (k === 'status') el = h('select.input', d.statuses.map((s) => h('option', { value: s, selected: s === v }, nice(s))));
    else if (k === 'quantity') el = h('input.input', { type: 'number', min: '0', step: '1', value: v ?? 0 });
    else el = h('input.input', { type: 'date', value: v || '' });
    inputs[k] = el;
    return field(label, el, { hint: k === 'status' ? `Now: ${nice(v)}` : `Now: ${v === null || v === undefined || v === '' ? 'empty' : v}` });
  });
  const reason = h('textarea.input', { rows: 3, maxlength: '1000', placeholder: 'Why is this corrected? (saved in the log)' });
  const note = h('p.small.muted', 'Changes the saved data directly, also for completed or cancelled work. No one is notified. Your name, the time, the reason and the old and new values are kept in the log and on the timeline.');
  modal({
    title: `Correct data · ${d.no}${d.version ? ` · ${d.version}` : ''}`,
    body: h('div.stack', note, ...rows, field('Reason', reason, { required: true })),
    actions: [{ label: 'Cancel' }, { label: 'Save correction', kind: 'primary', onClick: async () => {
      const body = { reason: reason.value.trim() };
      for (const [k] of FIELDS[type]) {
        const now = inputs[k].value;
        const was = d.values[k];
        if (String(now ?? '') !== String(was ?? '')) body[k] = k === 'quantity' ? Number(now) : now || null;
      }
      if (Object.keys(body).length === 1) { toast('Nothing changed', 'err'); return false; }
      if (body.reason.length < 5) { toast('Write why you correct this', 'err'); return false; }
      try { const r = await put(`/admin/correct/${type}/${id}`, body); toast(r.changed && r.changed.length ? 'Corrected and logged' : 'Nothing changed'); }
      catch (e) { toastError(e); return false; }
      refreshPage(); return true;
    } }],
  });
}
