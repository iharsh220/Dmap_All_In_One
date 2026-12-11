// Item 63 (user 2026-12-10): client feedback is compulsory when a project is completed.
// The form cannot be closed without sending it. Same questions as the legacy feedback (Dashboard "Feedback" page).
import { h, icon } from '../assets/js/core/dom.js';
import { post } from '../assets/js/core/api.js';
import { modal, toast, field } from '../assets/js/core/ui.js';
import { refreshSummary } from '../assets/js/core/session.js';

function stars(name) {
  let value = 0;
  const btns = [1, 2, 3, 4, 5].map((n) => h('button.fb-star', { type: 'button', 'aria-label': `${n} of 5`, 'aria-pressed': 'false' }, '★'));
  const paint = () => btns.forEach((b, i) => { b.classList.toggle('on', i < value); b.setAttribute('aria-pressed', String(i < value)); });
  btns.forEach((b, i) => b.addEventListener('click', () => { value = i + 1; paint(); }));
  return { el: h('div.fb-stars', { role: 'group', 'aria-label': name }, btns), value: () => value };
}

function scale() {
  let value = null;
  const btns = Array.from({ length: 11 }, (_, n) => h('button.fb-n', { type: 'button', 'aria-pressed': 'false' }, String(n)));
  btns.forEach((b, n) => b.addEventListener('click', () => { value = n; btns.forEach((x, i) => { x.classList.toggle('on', i === n); x.setAttribute('aria-pressed', String(i === n)); }); }));
  return { el: h('div', h('div.fb-scale', btns), h('div.fb-ends.small.muted', h('span', 'Not likely'), h('span', 'Very likely'))), value: () => value };
}

export function feedbackDialog(wr, onDone) {
  const q = stars('Quality of the work'); const tm = stars('On time'); const cm = stars('Communication');
  const nps = scale();
  const note = h('textarea.textarea', { rows: '3', placeholder: 'Anything the creative team should know? (optional)' });
  return modal({ title: 'Client feedback', locked: true,
    body: h('div.stack',
      h('div.info-box', icon('info'), h('div', h('b', `${wr.request_no} is complete.`), ' Please rate the work for the client. This is needed to close the project.')),
      field('Quality of the work', q.el, { required: true }), field('Delivered on time', tm.el, { required: true }),
      field('Communication', cm.el, { required: true }),
      field('How likely would you recommend the creative team? (0-10)', nps.el, { required: true }),
      field('Comments', note)),
    actions: [{ label: 'Send feedback', kind: 'primary', onClick: async () => {
      if (!q.value() || !tm.value() || !cm.value()) { toast('Give all 3 ratings (stars)', 'err'); return false; }
      if (nps.value() === null) { toast('Pick a number from 0 to 10', 'err'); return false; }
      await post(`/work-requests/${wr.id}/feedback`, { ratingQuality: q.value(), ratingTimeliness: tm.value(), ratingCommunication: cm.value(),
        recommendation: nps.value(), comments: note.value.trim() || undefined });
      toast('Thank you. Feedback sent.');
      refreshSummary();
      if (onDone) await onDone();
      return true;
    } }] });
}
