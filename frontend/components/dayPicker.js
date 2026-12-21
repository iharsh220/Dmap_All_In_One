// Item 105 (U5): the calendar of the request form. Weekends and company holidays cannot be chosen.
// dayPicker({ id, value, min, holidays: [{ date, name }], disabled, onChange }) -> { el, value (get / set), min (get / set), disabled (set) }
import { h, icon } from '../assets/js/core/dom.js';
import { fmtDate } from '../assets/js/core/ui.js';

const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const iso = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
const plus = (v, n) => new Date(Date.parse(`${v}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

export function dayPicker({ id, value = '', min = '', holidays = [], disabled = false, soft = false, foot = '', onChange = () => {} } = {}) {
  const hol = new Map(holidays.map((x) => [x.date, x.name]));
  let val = value; let low = min; let view = null; let focusDay = null;
  const text = h('span.grow');
  const btn = h('button.input.day-btn', { type: 'button', id, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', disabled }, text, icon('calendar'));
  const pop = h('div.day-pop.hidden', { role: 'dialog', 'aria-label': 'Choose a day' });
  const el = h('div.day-pick', btn, pop);
  const off = (d) => { const w = new Date(`${d}T00:00:00Z`).getUTCDay(); return w === 0 || w === 6 ? 'Weekend' : hol.has(d) ? `Holiday: ${hol.get(d)}` : low && d < low ? 'Too early' : ''; };
  const blocked = (d) => { const why = off(d); return soft && why !== 'Too early' ? '' : why; }; // soft (a manager): weekends and holidays can be chosen
  const label = () => { text.textContent = val ? fmtDate(val) : 'Choose a day'; text.classList.toggle('muted', !val); btn.dataset.value = val || ''; };
  const open = () => !pop.classList.contains('hidden');
  const outside = (e) => { if (!el.contains(e.target)) close(); };
  function close(back) { if (!open()) return; pop.classList.add('hidden'); btn.setAttribute('aria-expanded', 'false'); document.removeEventListener('mousedown', outside); if (back) btn.focus(); }
  function pick(d) { val = d; label(); close(true); onChange(d); }
  function paint(keepFocus) {
    const [y, m] = view;
    const first = iso(y, m, 1); const lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday first
    const n = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const days = Array.from({ length: n }, (_, i) => iso(y, m, i + 1));
    if (!days.includes(focusDay)) focusDay = days.includes(val) ? val : days.find((d) => !blocked(d)) || first;
    const move = (k) => { const d = new Date(Date.UTC(y, m + k, 1)); view = [d.getUTCFullYear(), d.getUTCMonth()]; paint(); };
    pop.replaceChildren(
      h('div.day-head', h('button.icon-btn', { type: 'button', 'aria-label': 'Month before', disabled: Boolean(low) && first <= low, onclick: () => move(-1) }, h('span.day-rot', icon('chevronRight'))),
        h('b', { 'aria-live': 'polite' }, `${MONTH[m]} ${y}`), h('button.icon-btn', { type: 'button', 'aria-label': 'Next month', onclick: () => move(1) }, icon('chevronRight'))),
      h('div.day-grid', { role: 'grid' }, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((x) => h('span.day-wd', x)), Array.from({ length: lead }, () => h('span')),
        days.map((d) => { const why = off(d); const no = blocked(d);
          return h('button.day', { type: 'button', 'data-day': d, class: `${d === val ? 'on' : ''}${hol.has(d) ? ' hol' : ''}${why && !no ? ' soft' : ''}`, tabindex: d === focusDay ? '0' : '-1', 'aria-disabled': no ? 'true' : null,
            'aria-label': `${fmtDate(d)}${why ? `, ${why}` : ''}`, title: why || null, onclick: () => { if (!no) pick(d); } }, String(Number(d.slice(8)))); })),
      h('div.day-foot.small.muted', foot || (soft ? 'Light days are weekends or holidays. Grey days are in the past.' : 'Grey days cannot be chosen: weekends, holidays and days that are too early.')));
    if (keepFocus) { const b = pop.querySelector(`[data-day="${focusDay}"]`); if (b) b.focus(); }
  }
  btn.addEventListener('click', () => {
    if (open()) { close(); return; }
    const at = val || low || new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    view = [Number(at.slice(0, 4)), Number(at.slice(5, 7)) - 1]; focusDay = val || null;
    pop.classList.remove('hidden'); btn.setAttribute('aria-expanded', 'true'); paint(true); document.addEventListener('mousedown', outside);
  });
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(true); return; }
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (!step || !e.target.dataset.day) return;
    e.preventDefault(); focusDay = plus(e.target.dataset.day, step); view = [Number(focusDay.slice(0, 4)), Number(focusDay.slice(5, 7)) - 1]; paint(true);
  });
  label();
  return { el, get value() { return val; }, set value(v) { val = v || ''; label(); }, get min() { return low; }, set min(v) { low = v || ''; }, set disabled(v) { btn.disabled = Boolean(v); }, off };
}
