// Item 90 (user 2026-12-11): "client ne kya feedback diya vo usko khud ko dikhna chahiye".
// The PMT's own feedback: averages, the projects still waiting for feedback, and every feedback given (read-only).
import { h } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { errorBox, skeletonRows, empty } from '../assets/js/core/ui.js';
import { feedbackDueBox, feedbackView } from '../components/feedback.js';

export default async function myFeedback({ el, title }) {
  title('My feedback');
  const box = h('div.stack', skeletonRows(3));
  el.append(h('div.page-head', h('div.grow', h('h1', 'My feedback'), h('p', 'The feedback you gave on approved tasks and changes, and on completed projects.'))), box);
  const load = async () => {
    let d;
    try { d = await get('/me/feedback'); } catch (e) { box.replaceChildren(errorBox(e, load)); return; }
    const s = d.summary || {};
    const tile = (label, v, max) => h('div', h('span.small.muted', label), h('b', v == null ? '—' : `${v}${max ? ` / ${max}` : ''}`));
    box.replaceChildren(...[
      d.due.length ? feedbackDueBox(d.due, load) : null,
      h('div.fb-sum', tile('Feedback given', s.total), tile('Output (avg)', s.output, 5), tile('Quality (avg)', s.quality, 5), tile('On time (avg)', s.on_time, 5),
        tile('Communication (avg)', s.communication, 5)),
      d.given.length ? h('div.card', h('div.card-body', feedbackView(d.given, { project: true })))
        : empty({ icon: 'star', title: 'No feedback yet', text: 'After you approve a task or change, D-Map asks how happy you are with it.' })].filter(Boolean));
  };
  await load();
}
