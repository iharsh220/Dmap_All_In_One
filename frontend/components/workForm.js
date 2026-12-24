// Item 105 (D-Map V03): the parts every "give work" window shares.
//  searchSelect()    a list with a search box (task types, people)
//  personDeadline()  who does it + until when, with warnings and the best people first
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { toast, fmtDate, debounce } from '../assets/js/core/ui.js';
import { leaveTag } from './onLeave.js'; // item 169

export const todayIndia = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

/*
 * searchSelect(options [{ value, label, sub, desc }], { value, placeholder, label, id })
 * -> { el, input, value(), set(v, silent), onChange(fn), setOptions(list, keep), setDisabled(b), disabled(), setPlaceholder(t) }.
 * Type to filter (also in the description), arrow keys + Enter, Escape closes the list only.
 * item 152: `desc` = a second line under the name (request form: "VA, LBL, Standees, …" from the master data).
 */
export function searchSelect(options, { value = '', placeholder = 'Type to search…', label = 'Choose', id } = {}) {
  const uid = `ss${Math.random().toString(36).slice(2, 8)}`;
  let off = false;
  let chosen = options.find((o) => String(o.value) === String(value)) || null;
  let shown = []; let at = -1; const subs = [];
  const input = h('input.input', { id, type: 'text', role: 'combobox', 'aria-expanded': 'false', 'aria-controls': uid, 'aria-autocomplete': 'list', 'aria-label': label,
    autocomplete: 'off', placeholder, value: chosen ? chosen.label : '' });
  const list = h('ul.ss-list.hidden', { id: uid, role: 'listbox', 'aria-label': label });
  const el = h('div.ss', input, icon('chevronDown', 'ss-ico'), list);
  const open = () => !list.classList.contains('hidden');
  const close = () => { list.classList.add('hidden'); input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); at = -1; };
  const mark = (i) => {
    at = i;
    [...list.children].forEach((li, n) => { li.classList.toggle('on', n === i); if (n === i) { input.setAttribute('aria-activedescendant', li.id); li.scrollIntoView({ block: 'nearest' }); } });
  };
  const paint = (term) => {
    const words = String(term || '').toLowerCase().split(/\s+/).filter(Boolean);
    shown = options.filter((o) => words.every((w) => `${o.label} ${o.sub || ''} ${o.desc || ''}`.toLowerCase().includes(w)));
    list.replaceChildren(...(shown.length ? shown.map((o, i) => h('li', { id: `${uid}-${i}`, role: 'option', 'aria-selected': String(Boolean(chosen && chosen.value === o.value)),
      class: o.desc ? 'has-desc' : null, onmousedown: (e) => { e.preventDefault(); pick(o); } },
      o.desc ? h('span.ss-name', o.label) : o.label, o.sub ? h('span.small.muted', ` · ${o.sub}`) : null, o.desc ? h('span.ss-desc', o.desc) : null)) : [h('li.none', 'Nothing found. Try another word.')]));
    list.classList.remove('hidden'); input.setAttribute('aria-expanded', 'true'); at = -1;
  };
  const pick = (o, silent = false) => { chosen = o; input.value = o ? o.label : ''; input.removeAttribute('aria-invalid'); close(); if (!silent) subs.forEach((f) => f(o)); };
  input.addEventListener('focus', () => { input.select(); });
  input.addEventListener('click', () => { if (!off && !open()) paint(''); });
  input.addEventListener('input', () => { const had = chosen; chosen = null; paint(input.value); if (had) subs.forEach((f) => f(null)); }); // typing over a choice clears it
  input.addEventListener('blur', () => { // a typed text that is not in the list does not count
    const same = options.find((o) => o.label.toLowerCase() === input.value.trim().toLowerCase());
    if (!chosen && same) pick(same); else if (!chosen) input.value = '';
    close();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open()) paint('');
      if (shown.length) mark((at + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length);
    } else if (e.key === 'Enter' && open()) { e.preventDefault(); if (shown[at >= 0 ? at : 0]) pick(shown[at >= 0 ? at : 0]); } else if (e.key === 'Escape' && open()) { e.stopPropagation(); close(); }
  });
  return { el, input, value: () => (chosen ? chosen.value : ''), set: (v, silent = false) => pick(options.find((o) => String(o.value) === String(v)) || null, silent), onChange: (f) => subs.push(f),
    // item 152: the list can change (project types follow the type of work), keeping the choice when it is still there
    setOptions: (list, keep) => { options = list; const k = keep !== undefined ? keep : chosen && chosen.value; chosen = options.find((o) => String(o.value) === String(k)) || null; input.value = chosen ? chosen.label : ''; close(); },
    setDisabled: (b) => { off = Boolean(b); input.disabled = off; el.classList.toggle('is-off', off); if (off) close(); }, disabled: () => off,
    setPlaceholder: (t) => { input.placeholder = t; } };
}

const roleTag = (p) => (p.is_me ? h('span.ptag.t-me', 'You') : p.role_code === 'CREATIVE_HEAD' ? h('span.ptag.t-role', 'Creative Head') : p.role_code === 'MANAGER' ? h('span.ptag.t-role', 'Manager') : p.role_code === 'CREATIVE_LEAD' ? h('span.ptag.t-role', 'Lead') : null);
const load = (n) => (n === 0 ? 'No open work' : `${n} open task${n === 1 ? '' : 's'}`);

/*
 * personDeadline({ workRequestId, taskId, code, deadline, expected, canWait })
 * code: create | assign | reassign | assign_change | accept_change. canWait() = true while the task waits for linked work:
 * then "number of working days" can be used instead of a date.
 * -> { el, read() } ; read() shows what is missing and returns false, or gives { assigneeUserId, deadline | tatDays }
 */
export function personDeadline({ workRequestId, taskId = null, code = 'create', deadline = null, expected = null, tatDays = null, canWait = () => false }) {
  const today = todayIndia();
  const isChange = ['assign_change', 'accept_change'].includes(code);
  const start = deadline && String(deadline).slice(0, 10) >= today ? String(deadline).slice(0, 10) : expected && String(expected).slice(0, 10) >= today ? String(expected).slice(0, 10) : '';
  const date = h('input.input', { type: 'date', 'data-work': true, min: today, value: start, id: `dl${Math.random().toString(36).slice(2, 8)}` });
  const days = h('input.input', { type: 'number', min: '1', max: '365', step: '1', inputmode: 'numeric', placeholder: 'e.g. 3', value: tatDays ? String(tatDays) : '', id: `td${Math.random().toString(36).slice(2, 8)}` });
  const notes = h('div.pd-notes', { role: 'status', 'aria-live': 'polite' });
  const box = h('div.people', { role: 'radiogroup', 'aria-label': 'Who will do it' }, h('div.center', h('div.spinner')));
  const find = h('input.input.pd-find.hidden', { type: 'search', placeholder: 'Search a name…', 'aria-label': 'Search a name' });
  const group = `who${Math.random().toString(36).slice(2, 8)}`;
  let chosen = null; let people = []; let touched = false; let useDays = Boolean(tatDays);

  const dateBox = h('div.field', h('label.req', { for: date.id }, 'Deadline: when must it be ready?'), date);
  const daysBox = h('div.field.hidden', h('label.req', { for: days.id }, 'How many working days?'), days,
    h('div.hint', 'The days start when the work before it is approved. D-Map then sets the deadline.'));
  const swap = h('button.btn.btn-secondary.btn-sm.pd-swap.hidden', { type: 'button' }, '');
  const paintMode = () => {
    const wait = Boolean(canWait());
    const d = wait && useDays;
    swap.classList.toggle('hidden', !wait);
    swap.textContent = d ? 'Use a date instead' : 'This task waits for other work: give a number of days instead';
    dateBox.classList.toggle('hidden', d); daysBox.classList.toggle('hidden', !d);
    if (d) notes.replaceChildren();
  };
  swap.addEventListener('click', () => { useDays = !useDays; paintMode(); (useDays ? days : date).focus(); });

  const paintPeople = () => {
    const term = find.value.trim().toLowerCase();
    const best = date.value ? people.filter((p) => p.suggested).slice(0, 2) : []; // the two best, once the date is known
    const rows = people.filter((p) => !term || p.name.toLowerCase().includes(term));
    box.replaceChildren(...(rows.length ? rows.map((p) => {
      const off = p.has_it_now && code === 'reassign';
      const r = h('input', { type: 'radio', name: group, value: String(p.id), disabled: off, checked: Number(chosen) === Number(p.id) });
      r.addEventListener('change', () => { chosen = p.id; touched = true; paintNotes(); });
      const lt = p.leave_type && p.leave_type !== 'Full day' ? ` (${p.leave_type === 'Optional Leave' ? 'Optional' : p.leave_type})` : ''; // item 169
      const away = p.leave_from ? (p.leave_from === p.leave_to ? `On leave${lt} ${fmtDate(p.leave_from)}` : `On leave${lt} ${fmtDate(p.leave_from)} to ${fmtDate(p.leave_to)}`) : null;
      return h('label.person', { class: `${away ? 'on-leave' : ''}${p.has_it_now ? ' has-it' : ''}` }, r,
        h('span.nm', p.name, best.includes(p) ? h('span.ptag.t-best', 'Good choice') : null,
          p.has_it_now ? h('span.ptag.t-now', 'Has it now') : p.said_no ? h('span.ptag.t-leave', 'Said no') : p.worked_on ? h('span.ptag.t-before', p.is_last && isChange ? 'Did it last time' : 'Worked on it before') : null,
          away ? h('span.ptag.t-leave', away) : ['WFH', 'Short Hours'].includes(p.leave_today) ? leaveTag(p.id, { dayType: p.leave_today }) : null, roleTag(p)),
        h('span.load', { class: p.open_tasks >= 6 ? 'high' : p.open_tasks >= 3 ? 'mid' : '' }, load(p.open_tasks)));
    }) : [h('p.muted', people.length ? 'No one with this name.' : 'Nobody in this team can take it. Please ask your admin.')]));
  };
  let warn = [];
  const paintNotes = () => {
    const out = [];
    for (const w of warn) {
      out.push(h('div.pd-note', icon('alert'), h('span', w.message),
        w.suggest ? h('button.btn.btn-sm.btn-secondary', { type: 'button', onclick: () => { date.value = w.suggest; refresh(); } }, `Use ${fmtDate(w.suggest)}`) : null));
    }
    const p = people.find((x) => Number(x.id) === Number(chosen));
    const better = people.filter((x) => x.suggested && Number(x.id) !== Number(chosen)).slice(0, 2);
    const why = !p ? null : p.leave_from ? `${p.name} is on leave before this deadline.` : p.said_no ? `${p.name} already said no to this task.` : p.open_tasks >= 6 ? `${p.name} has a lot of open work (${p.open_tasks}).` : null;
    if (why) out.push(h('div.pd-note', icon('alert'), h('span', why, better.length ? ' Better choice:' : ''),
      better.map((b) => h('button.btn.btn-sm.btn-secondary', { type: 'button', onclick: () => { chosen = b.id; touched = true; paintPeople(); paintNotes(); } }, `${b.name} (${load(b.open_tasks).toLowerCase()})`))));
    notes.replaceChildren(...out);
  };
  let seq = 0;
  async function refresh() {
    const my = ++seq;
    try {
      const d = await get(`/work-requests/${workRequestId}/assignees`, { taskId: taskId || undefined, deadline: date.value || undefined });
      if (my !== seq) return;
      people = d.items; warn = (d.date && d.date.warnings) || [];
      if (date.value && date.value < today) warn = [{ message: 'This date is in the past.', suggest: d.date.suggest }];
      if (!touched && isChange) { // item 92: the person of the last round is chosen already, unless they cannot do it
        const last = people.find((p) => p.is_last && !p.leave_from);
        chosen = last ? last.id : null;
      }
      find.classList.toggle('hidden', people.length < 8);
      paintPeople(); paintNotes();
    } catch (e) { if (my === seq) box.replaceChildren(h('p.muted', e.message)); }
  }
  date.addEventListener('change', () => { date.removeAttribute('aria-invalid'); refresh(); });
  find.addEventListener('input', debounce(paintPeople, 120));
  refresh(); paintMode();

  const el = h('div.stack.pd',
    expected ? h('div.info-box', icon('calendar'), h('div', 'The project manager wants it by ', h('b', fmtDate(expected)), '. Please set the real deadline.')) : null,
    dateBox, daysBox, swap,
    h('div.field', h('span.label.req', 'Who will do it?'), find, box), notes);
  return { el, refreshMode: paintMode, set: (d) => { if (d && !date.value) { date.value = d; refresh(); } },
    read() {
      const d = canWait() && useDays;
      if (d && !(Number(days.value) >= 1 && Number.isInteger(Number(days.value)))) { days.setAttribute('aria-invalid', 'true'); days.focus(); toast('Write the number of working days', 'err'); return false; }
      if (!d && !date.value) { date.setAttribute('aria-invalid', 'true'); date.focus(); toast('Choose a deadline', 'err'); return false; }
      if (!d && date.value < today) { date.setAttribute('aria-invalid', 'true'); date.focus(); toast('This date is in the past. Choose today or later.', 'err'); return false; }
      if (!chosen) { toast('Choose who will do it', 'err'); box.scrollIntoView({ block: 'center' }); return false; }
      return { assigneeUserId: Number(chosen), ...(d ? { tatDays: Number(days.value) } : { deadline: date.value }) };
    } };
}
