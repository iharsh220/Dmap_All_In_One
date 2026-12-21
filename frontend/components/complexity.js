// Item 46 (user 2026-12-09): asset complexity of a task: Low / Medium / High / Ultra.
//   complexityBadge(value)       small coloured pill (nothing for older tasks without one)
//   complexityPicker({ value })  4 buttons in a row (radio group); .value() / .el
import { h } from '../assets/js/core/dom.js';
import { kind } from '../assets/js/core/session.js';

export const LEVELS = [
  { code: 'low', label: 'Low', hint: 'Simple resize / small edit' },
  { code: 'medium', label: 'Medium', hint: 'Normal design work' },
  { code: 'high', label: 'High', hint: 'New concept, many parts' },
  { code: 'ultra', label: 'Ultra', hint: 'Very complex: 3D, video, campaign' },
];
const byCode = Object.fromEntries(LEVELS.map((l) => [l.code, l]));

export function complexityBadge(value, { withLabel = false } = {}) {
  const l = byCode[String(value || '').toLowerCase()];
  if (!l) return null;
  return h(`span.cx.cx-${l.code}`, { title: `Complexity: ${l.label}` }, withLabel ? `Complexity: ${l.label}` : l.label);
}

// item 144: always a line in the details; the requester sees no "Not set" (nothing they can do about it)
export const complexityText = (value) => { const l = byCode[String(value || '').toLowerCase()]; return l ? l.label : kind() === 'pmt' ? null : 'Not set'; };

export function complexityPicker({ value = '', name = 'complexity' } = {}) {
  let current = String(value || '').toLowerCase();
  const hint = h('div.small.muted.cx-hint', current ? byCode[current].hint : 'Choose how hard this work is.');
  const btns = LEVELS.map((l) => {
    const b = h(`button.cx-opt.cx-${l.code}`, { type: 'button', role: 'radio', 'aria-checked': String(l.code === current), 'data-v': l.code, name }, l.label);
    b.addEventListener('click', () => {
      current = l.code;
      btns.forEach((x) => x.setAttribute('aria-checked', String(x.dataset.v === current)));
      hint.textContent = l.hint;
    });
    return b;
  });
  const el = h('div', h('div.cx-pick', { role: 'radiogroup', 'aria-label': 'Complexity' }, btns), hint);
  return { el, value: () => current };
}
