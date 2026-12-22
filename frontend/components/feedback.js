// Client feedback (item 63, changed by item 145, user 2026-12-21). Two short forms for the requester:
//   output  : after the approval of a task or change: "How happy are you with the output?" (stars + comment)
//   project : when the project is complete: quality, on time, communication (stars, a comment for each)
// "Later" works 3 times per feedback (the server counts); after that the form can only be sent.
import { h, icon } from '../assets/js/core/dom.js';
import { get, post } from '../assets/js/core/api.js';
import { modal, toast, fmtDate, field, refreshPage } from '../assets/js/core/ui.js';
import { refreshSummary } from '../assets/js/core/session.js';
import { href } from '../assets/js/core/router.js';

const LOW = 3; // fewer stars than this: the comment box opens by itself and must be filled (item 146)
const WORDS = ['', 'Very unhappy', 'Unhappy', 'Okay', 'Happy', 'Very happy'];

// one question: stars + its own comment box (opens by itself below 3 stars, or with "Add a comment")
function question(label, { words = false } = {}) {
  let value = 0; let open = false;
  const word = h('span.fb-word.small.muted', { 'aria-live': 'polite' });
  const note = h('textarea.textarea', { rows: '3', maxlength: '2000', 'aria-label': `${label}: comment` });
  const hint = h('div.small.muted', 'Your comment (optional)');
  const err = h('div.fb-err.small.hidden', { role: 'alert' }, 'Please tell us what went wrong. A comment is needed below 3 stars.');
  const box = h('div.fb-more.hidden', hint, note, err);
  note.addEventListener('input', () => { if (note.value.trim()) { err.classList.add('hidden'); note.removeAttribute('aria-invalid'); } });
  const add = h('button.btn.btn-sm.btn-ghost.fb-add', { type: 'button', onclick: () => { open = true; paint(); note.focus(); } }, icon('message'), 'Add a comment');
  const btns = [1, 2, 3, 4, 5].map((n) => h('button.fb-star', { type: 'button', 'aria-label': `${n} of 5`, 'aria-pressed': 'false',
    onclick: () => { value = n; if (n < LOW) open = true; else if (!note.value.trim()) open = false; paint(); } }, '★'));
  function paint() {
    btns.forEach((b, i) => { b.classList.toggle('on', i < value); b.setAttribute('aria-pressed', String(i < value)); });
    word.textContent = value ? (words ? WORDS[value] : `${value} of 5`) : '';
    const must = value && value < LOW;
    hint.textContent = must ? 'What could be better? (required)' : 'Your comment (optional)';
    hint.classList.toggle('fb-must', Boolean(must)); note.required = Boolean(must);
    if (!must) { err.classList.add('hidden'); note.removeAttribute('aria-invalid'); }
    box.classList.toggle('hidden', !open); add.classList.toggle('hidden', open);
  }
  return { el: h('div.fb-q', h('div.fb-q-label', label, h('span.fb-req', { 'aria-hidden': 'true' }, ' *')), h('div.fb-stars', { role: 'group', 'aria-label': label }, btns, word), add, box),
    value: () => value, note: () => note.value.trim() || undefined,
    // below 3 stars the comment must be filled: show the message and go to the box
    check: () => { if (!value || value >= LOW || note.value.trim()) return true; open = true; paint(); err.classList.remove('hidden'); note.setAttribute('aria-invalid', 'true'); note.focus(); return false; } };
}

// only one feedback form at a time: a second ask (project page + the app-wide check) joins the open one
let openNow = null; const waiting = [];
export function feedbackDialog(item, onDone) {
  if (openNow) { if (onDone) waiting.push(onDone); return openNow; }
  // item 148: after Send / Later the page behind is reloaded once, also when the form opened by itself
  const done = async () => { openNow = null; const fns = [onDone, ...waiting.splice(0)].filter(Boolean); for (const fn of fns) await fn(); await refreshPage(); };
  openNow = open(item, done);
  return openNow;
}

// user 2026-12-14: the form opens on any page as soon as something waits for feedback; several = one after the other
export async function promptFeedbackDue() {
  if (openNow) return;
  const items = await get('/me/feedback-due').then((x) => x.items || []).catch(() => []);
  const next = items.find((x) => x.prompt);
  if (next && !openNow) feedbackDialog(next, () => promptFeedbackDue());
}

const times = (n) => `${n} more time${n === 1 ? '' : 's'}`;
export const feedbackTitle = (d) => (d.kind === 'output' ? `${d.change_no || d.task_no} ${d.task_title}` : `${d.request_no} ${d.title}`);

function open(item, onDone) {
  const output = item.kind === 'output';
  const base = output ? `/feedback-asks/${item.ask_id}` : `/work-requests/${item.id}/feedback`;
  const left = Number(item.later_left);
  const must = item.prompt !== false; // opened by itself (or "Later" is not running): Send or Later. Else it was opened by hand and may be closed
  const qs = output ? [question('How happy are you with the output?', { words: true })]
    : [question('Quality of the work'), question('Delivered on time'), question('Communication')];
  const leave = async () => { refreshSummary(); if (onDone) await onDone(); };
  let finished = false;
  const send = { label: 'Send feedback', kind: 'primary', onClick: async () => {
    if (qs.some((q) => !q.value())) { toast(output ? 'Choose 1 to 5 stars' : 'Give stars for all 3 questions', 'err'); return false; }
    if (!qs.every((q) => q.check())) { toast('Below 3 stars please write a comment', 'err'); return false; }
    await post(base, output ? { rating: qs[0].value(), comments: qs[0].note() }
      : { ratingQuality: qs[0].value(), qualityComment: qs[0].note(), ratingTimeliness: qs[1].value(), timelinessComment: qs[1].note(),
        ratingCommunication: qs[2].value(), communicationComment: qs[2].note() });
    finished = true;
    toast('Thank you. Feedback sent.');
    await leave();
    return true;
  } };
  const later = { label: `Later (${left} left)`, onClick: async () => {
    const r = await post(`${base}/later`, {});
    finished = true;
    toast(r.later_left ? `We will ask again tomorrow. You can choose Later ${times(r.later_left)}.` : 'We will ask again tomorrow. That was the last time: then you must give the feedback.');
    await leave();
    return true;
  } };
  const rule = !must ? null : left
    ? h('div.info-box', icon('clock'), h('div', `Busy now? You can choose Later ${times(left)}. After that you must give the feedback.`))
    : h('div.warn-box', icon('alert'), h('div', 'You used Later 3 times. Please give the feedback now.'));
  return modal({ title: output ? 'How is the output?' : 'How was the project?', locked: must,
    onClose: () => { if (!finished) { openNow = null; waiting.splice(0); } },
    body: h('div.stack.fb-form',
      h('p.fb-about', h('b', feedbackTitle(item)), output ? h('span.small.muted', `${item.change_no ? `Change on ${item.task_no}` : 'Task'} · ${item.request_no} ${item.title}`) : h('span.small.muted', 'This project is complete.')),
      ...qs.map((q) => q.el), rule),
    actions: [must && left ? later : null, send].filter(Boolean) });
}

// what still waits for my feedback, each with its own button (Home, My feedback)
export function feedbackDueBox(items, onDone) {
  return h('section.fb-wait', h('div.row', icon('star'), h('b', `Feedback needed (${items.length})`)),
    h('div.dc-list', items.slice(0, 5).map((d) => h('div.dc-row',
      h('div.grow', h('b', feedbackTitle(d)), h('div.small.muted', d.kind === 'output' ? `Approved ${d.change_no ? 'change' : 'task'} · ${d.request_no}` : 'Completed project')),
      h('button.btn.btn-sm.btn-primary', { type: 'button', onclick: () => feedbackDialog(d, onDone) }, 'Give feedback')))),
    items.length > 5 ? h('div.small.muted', `and ${items.length - 5} more`) : null);
}

// item 90 (user 2026-12-11): "client ne kya feedback diya vo usko khud ko dikhna chahiye": the feedback given, read-only
const starLine = (label, v, note) => [h('div.fbv-row', h('span.fbv-label', label),
  h('span.fbv-stars', { 'aria-label': `${v} of 5` }, [1, 2, 3, 4, 5].map((n) => h('span', { class: n <= v ? 'on' : '' }, '★'))), h('span.small.muted', `${v}/5`)),
note ? h('blockquote.fbv-note', note) : null];
export function feedbackView(list = [], { project = false } = {}) {
  return h('div.stack', list.map((f) => h('div.fbv',
    project && f.request_no ? h('a.fbv-proj', { href: href(`/work-requests/${f.public_id}`) }, h('b', f.request_no), ` ${f.title}`) : null,
    ...(f.kind === 'output'
      ? [h('div', h('b', f.change_no || f.task_no), ` ${f.task_title}`), ...starLine('Happy with the output', Number(f.output), f.comments)]
      : [project ? null : h('div', h('b', 'Whole project')),
        ...starLine('Quality of the work', Number(f.quality), f.quality_comment), ...starLine('Delivered on time', Number(f.on_time), f.on_time_comment),
        ...starLine('Communication', Number(f.communication), f.communication_comment),
        f.comments ? h('blockquote.fbv-note', f.comments) : null]),
    h('div.small.muted', `Given by ${f.given_by || '—'} · ${fmtDate(f.created_at)}`))));
}

// item 146 (user 2026-12-21): "old migrated data ke liye ... admin and CM ko rights do to manually send feedback to requesters".
// Project page of an old D-Map project: choose the whole project and / or approved tasks and changes, the requester is asked.
const STATE = { given: 'Feedback given', asked: 'Already asked', not_completed: 'Project not completed' };
export async function askFeedbackDialog(wr, onDone) {
  const o = await get(`/work-requests/${wr.id}/feedback/ask`);
  const boxes = [];
  const pick = (key, label, sub, state) => {
    const free = state === 'can';
    const cb = h('input', { type: 'checkbox', disabled: !free, checked: false });
    if (free) boxes.push({ key, cb });
    return h('label.fa-row', { class: free ? '' : 'is-off' }, cb, h('span.grow', h('b', label), sub ? h('span.small.muted', sub) : null),
      free ? null : h('span.badge.plain', STATE[state] || state));
  };
  const outs = o.outputs.map((x) => pick(`r${x.revision_id}`, `${x.change_no || x.task_no} ${x.task_title}`,
    `${x.change_no ? `Change on ${x.task_no}` : 'Task'}${x.approved_at ? ` · approved ${fmtDate(x.approved_at)}` : ''}`, x.state));
  const note = h('input.input', { maxlength: '255', placeholder: 'Optional message, e.g. Please rate our work on this project' });
  const all = h('input', { type: 'checkbox', onchange: () => boxes.forEach((b) => { b.cb.checked = all.checked; }) });
  const anyFree = () => boxes.length > 0;
  const body = h('div.stack.fa-form',
    o.requester.active ? h('p.small.muted', `${o.requester.name} gets a bell message, and the feedback form opens for them on their next visit (they can choose "Later" 3 times).`)
      : h('div.warn-box', icon('alert'), h('div', `${o.requester.name || 'The requester'} is not active any more, so nobody can give this feedback.`)),
    pick('project', 'Whole project', 'Quality, on time, communication', o.project.state),
    outs.length ? h('div.fa-head', h('label.small', all, ' Select all tasks and changes')) : null,
    outs.length ? h('div.fa-list', outs) : h('p.small.muted', 'No approved task or change on this project.'),
    field('Message to the requester (optional)', note));
  modal({ title: `Ask for feedback · ${wr.request_no}`, body, wide: true,
    actions: [{ label: 'Cancel' }, o.requester.active && anyFree() ? { label: 'Ask the requester', kind: 'primary', onClick: async () => {
      const chosen = boxes.filter((b) => b.cb.checked).map((b) => b.key);
      if (!chosen.length) { toast('Choose the project or a task / change', 'err'); return false; }
      const r = await post(`/work-requests/${wr.id}/feedback/ask`, { project: chosen.includes('project'),
        revisionIds: chosen.filter((k) => k.startsWith('r')).map((k) => Number(k.slice(1))), note: note.value.trim() || undefined });
      toast(`Asked: ${[r.project ? 'the project' : null, r.outputs ? `${r.outputs} task${r.outputs === 1 ? '' : 's'} / change${r.outputs === 1 ? '' : 's'}` : null].filter(Boolean).join(' and ')}.`);
      if (onDone) await onDone();
      return true;
    } } : null].filter(Boolean) });
}
