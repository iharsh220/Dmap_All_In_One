// Item 144 (user 2026-12-21): "Did you receive the brief from the requester?"
//   briefQuestion(row)  for the accept windows: { el, value() } or null when it is already "yes" (value: true | false | undefined = not answered)
//   briefBox(row, ...)  on the project, task and change pages: my tick box + who has the brief
import { h, icon } from '../assets/js/core/dom.js';
import { put } from '../assets/js/core/api.js';
import { fmtDate, toast, toastError } from '../assets/js/core/ui.js';

const SIDE = { manager: 'Manager', lead: 'Creative lead', artist: 'Creative user' };

export function briefQuestion(row) {
  const b = row.brief_receipts;
  if (!b || !b.mine || b.mine.received === true) return null;
  const name = `brief-${Math.random().toString(36).slice(2, 8)}`;
  const opt = (value, label) => h('label', h('input', { type: 'radio', name, value }), h('span', label));
  const el = h('div.field.brief-ask', h('span.label', { id: `${name}-l` }, 'Did you receive the brief from the requester?'),
    h('div.segmented', { role: 'radiogroup', 'aria-labelledby': `${name}-l` }, opt('yes', 'Yes'), opt('no', 'Not yet')),
    h('div.hint', 'Not sure now? Leave it empty and tick it later on this page.'));
  return { el, value: () => { const x = el.querySelector('input:checked'); return x ? x.value === 'yes' : undefined; } };
}

export function briefBox(row, { workRequestId, onDone } = {}) {
  const b = row.brief_receipts;
  if (!b || !b.show || (!b.people.length && !(b.mine && b.mine.can))) return null;
  const mine = b.mine && b.mine.can ? b.mine : null;
  const state = (p) => (p.received === true ? `Received${p.received_at ? ` on ${fmtDate(p.received_at)}` : ''}` : p.received === false ? 'Not yet' : 'Not answered');
  const people = b.people.filter((p) => !(p.me && mine));
  let tick = null;
  if (mine) {
    const cb = h('input', { type: 'checkbox', checked: mine.received === true });
    cb.addEventListener('change', async () => {
      cb.disabled = true;
      try {
        await put(`/work-requests/${workRequestId}/brief-received`, { received: cb.checked });
        toast(cb.checked ? 'Saved: you have the brief' : 'Saved: brief not received yet');
        if (onDone) await onDone();
      } catch (e) { cb.checked = !cb.checked; toastError(e); } finally { cb.disabled = false; }
    });
    tick = h('label.sf-tick.brief-tick', cb, h('span', 'I received the brief from the requester'),
      mine.received === true && mine.received_at ? h('span.small.muted', fmtDate(mine.received_at)) : null);
  }
  return h('div.brief-box', { class: mine && mine.received !== true ? 'todo' : '' }, icon('file'),
    h('div.grow', tick || h('b', 'Brief from the requester'),
      people.length ? h('div.brief-people', people.map((p) => h('span.mchip', { class: p.received === true ? 'c-green' : p.received === false ? 'c-warn' : '' },
        h('b', p.name), ` ${SIDE[p.side] || ''} · ${state(p)}`))) : null));
}
