// Item 90 (user 2026-12-11): "client ne kya feedback diya vo usko khud ko dikhna chahiye".
// The PMT's own feedback: averages, the projects still waiting for feedback, and every feedback given (read-only).
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { errorBox, skeletonRows, empty } from '../assets/js/core/ui.js';
import { feedbackDialog, feedbackView } from '../components/feedback.js';

export default async function myFeedback({ el, title }) {
  title('My feedback');
  const box = h('div.stack', skeletonRows(3));
  el.append(h('div.page-head', h('div.grow', h('h1', 'My feedback'), h('p', 'The client feedback you gave on your completed projects.'))), box);
  const load = async () => {
    let d;
    try { d = await get('/me/feedback'); } catch (e) { box.replaceChildren(errorBox(e, load)); return; }
    const s = d.summary || {};
    const tile = (label, v, max) => h('div', h('span.small.muted', label), h('b', v == null ? '—' : `${v}${max ? ` / ${max}` : ''}`));
    box.replaceChildren(...[
      d.due.length ? h('div.warn-box', icon('alert'), h('div', { style: { flex: '1' } }, h('b', `Feedback needed (${d.due.length})`),
        h('div.small', d.due.map((x) => `${x.request_no} ${x.title}`).join(' · '))),
      h('button.btn.btn-sm.btn-primary', { type: 'button', onclick: () => feedbackDialog(d.due[0], load) }, 'Give feedback')) : null,
      h('div.fb-sum', tile('Feedback given', s.total), tile('Quality (avg)', s.quality, 5), tile('On time (avg)', s.on_time, 5),
        tile('Communication (avg)', s.communication, 5), tile('Would recommend (avg)', s.recommendation, 10)),
      d.given.length ? h('div.card', h('div.card-body', feedbackView(d.given, { project: true })))
        : empty({ icon: 'star', title: 'No feedback yet', text: 'When a project is complete you rate the work here.' })].filter(Boolean));
  };
  await load();
}
