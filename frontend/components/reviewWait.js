// Item 161 (user 2026-12-23): shared work must get the requester's answer within 7 working days.
// - promptReviewBlock(): past the last day, a window that cannot be closed opens on every page (not on the page of
//   that work, so they can open it and answer there).
// - reviewWaitBox(t): on the task / change page: days left for the requester; the manager / admin can give extra days.
import { h, icon } from '../assets/js/core/dom.js';
import { get, post } from '../assets/js/core/api.js';
import { appPath, go } from '../assets/js/core/router.js';
import { refreshSummary, kind } from '../assets/js/core/session.js';
import { modal, toast, field } from '../assets/js/core/ui.js';

let openNow = false;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

export async function promptReviewBlock() {
  if (openNow) return;
  const items = await get('/me/review-block').then((r) => r.items || []).catch(() => []);
  if (!items.length || openNow) return;
  if (items.some((x) => appPath().startsWith(x.path))) return; // on the page of one of them: answer there
  openNow = true;
  const close = () => { openNow = false; };
  let win = null;
  win = modal({ title: 'D-Map is paused for you', locked: true, wide: true, onClose: close,
    body: h('div.stack',
      h('div.warn-box', { role: 'note' }, icon('alert'), h('div', h('b', 'Shared work is waiting for your answer for too long'),
        h('div.small', `Work shared with you must be answered within ${plural(items[0].allowed, 'working day')}: approve it, ask for changes or put it on hold. Until you answer, you cannot use D-Map.`))),
      h('ul.plain-list', items.map((x) => h('li', h('div.row', { style: { gap: '8px', alignItems: 'center', justifyContent: 'space-between' } },
        h('div', h('b', `${x.task_no} ${x.title}`), h('div.small.muted', `${x.version} · ${x.request_no} ${x.project} · waiting ${plural(x.passed, 'working day')}`)),
        h('button.btn.btn-primary', { type: 'button', onclick: () => { if (win) win.close(); go(x.path); } }, 'Open and answer')))))),
    actions: [] });
}

export function reviewWaitBox(t, onDone) {
  const w = t.review_wait;
  if (!w || t.status !== 'PMT_REVIEW') return null;
  const pmt = kind() === 'pmt';
  const extra = w.extra_days ? ` (incl. ${plural(w.extra_days, 'extra day')})` : '';
  const text = w.blocked
    ? (pmt ? 'You did not answer in time, so D-Map is paused for you. Approve, ask for changes or put it on hold to go on.'
      : `The requester did not answer within ${plural(w.allowed, 'working day')}${extra}. D-Map is paused for them until they answer.`)
    : (pmt ? `Please answer within ${plural(w.left, 'working day')} (working day ${w.passed} of ${w.allowed}${extra}). After that D-Map is paused for you until you answer.`
      : `The requester has ${plural(w.left, 'working day')} left to answer (working day ${w.passed} of ${w.allowed}${extra}).`);
  return h(w.blocked || (pmt && w.left <= 2) ? 'div.warn-box' : 'div.info-box', { role: 'note' }, icon(w.blocked ? 'alert' : 'clock'),
    h('div.grow', h('b', w.blocked ? 'Answer overdue' : 'Waiting for the requester\'s answer'), h('div.small', text)),
    !pmt && t.can_edit ? h('button.btn.btn-secondary', { type: 'button', onclick: () => extraDays(t, onDone) }, 'Give extra days') : null);
}

function extraDays(t, onDone) {
  const days = h('input.input', { type: 'number', min: '1', max: '30', step: '1', value: '2' });
  const r = h('textarea.textarea', { rows: '2', placeholder: 'For example: the requester is on leave until Monday' });
  modal({ title: 'Give the requester extra days',
    body: h('div.stack', h('p.muted', 'Working days added to the time the requester has to answer this work. The requester is told.'),
      field('Extra working days (1 to 30)', days, { required: true }), field('Reason', r, { required: true })),
    actions: [{ label: 'Cancel' }, { label: 'Give extra days', kind: 'primary', onClick: async () => {
      const n = Number(days.value);
      if (!Number.isInteger(n) || n < 1 || n > 30) { days.setAttribute('aria-invalid', 'true'); days.focus(); return false; }
      if (!r.value.trim()) { r.setAttribute('aria-invalid', 'true'); r.focus(); return false; }
      const res = await post(`/tasks/${t.id}/review-extra-days`, { days: n, reason: r.value.trim() });
      toast(`Done. The requester has ${plural(res.left, 'working day')} left.`);
      refreshSummary();
      if (onDone) await onDone();
      return true;
    } }] });
}
