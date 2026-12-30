// Item 47 (user 2026-12-09): QC questions about the client, after the client approves a task.
//   qcCard(task)      task page: my form (stars / choices + comment) or the answers (internal, never for the PMT)
//   qcPendingBox()    My work: "Short questions waiting for you" with links
import { h, icon } from '../assets/js/core/dom.js';
import { get, post } from '../assets/js/core/api.js';
import { href } from '../assets/js/core/router.js';
import { toast, toastError, fmtDateTime, modal, refreshPage } from '../assets/js/core/ui.js';
import { refreshSummary } from '../assets/js/core/session.js';

const ROLE = { cm: 'Manager', cu: 'Artist' };

function stars(name, onPick) {
  let v = 0;
  const btns = [1, 2, 3, 4, 5].map((n) => h('button.qc-star', { type: 'button', role: 'radio', 'aria-checked': 'false', 'aria-label': `${n} of 5`, 'data-n': String(n) }, '★'));
  const paint = () => btns.forEach((b) => { const n = Number(b.dataset.n); b.classList.toggle('on', n <= v); b.setAttribute('aria-checked', String(n === v)); });
  btns.forEach((b) => b.addEventListener('click', () => { v = Number(b.dataset.n); paint(); if (onPick) onPick(v); }));
  return { el: h('div.qc-stars', { role: 'radiogroup', 'aria-label': name }, btns, h('span.small.muted.qc-of', '')), value: () => v };
}

function choices(q) {
  let v = '';
  const opts = q.options.map((o) => {
    const r = h('input', { type: 'radio', name: `qc-${q.code}`, value: o.value });
    r.addEventListener('change', () => { v = o.value; });
    return h('label.qc-choice', r, h('span', o.label));
  });
  return { el: h('div.qc-choices', { role: 'radiogroup', 'aria-label': q.text }, opts), value: () => v };
}

const showAnswer = (q, a) => {
  if (a === undefined || a === null) return h('span.light', '—');
  if (q.type === 'stars') return h('span.qc-stars-ro', { title: `${a} of 5` }, '★'.repeat(a), h('span.light', '★'.repeat(5 - a)), h('span.small.muted', ` ${a}/5`));
  const o = q.options.find((x) => x.value === a);
  return h('span', o ? o.label : String(a));
};

// the questions of my role: used by the card and by the pop-up
// item 219 (user 2026-12-30): a manager who also did the task gets ONE form: the manager questions, then the artist questions
function qcForm(data) {
  const { role } = data.mine;
  const both = role === 'both';
  const roles = both ? (data.mine.roles || ['cm', 'cu']) : [role];
  const inputs = roles.flatMap((r) => data.questions[r].map((q) => ({ r, q, i: q.type === 'stars' ? stars(q.text) : choices(q) })));
  const comment = h('textarea.textarea', { id: 'qc-comment', rows: '2', maxlength: '2000', placeholder: 'Optional' });
  const HEAD = { cm: 'As the manager', cu: 'As the person who did the work' };
  return { el: h('div.stack', inputs.map(({ r, q, i }, n) => [
    both && (n === 0 || inputs[n - 1].r !== r) ? h('div.qc-part', h('b', HEAD[r] || ROLE[r])) : null,
    h('div.qc-q', h('div.qc-text', h('b', `${n + 1}. `), q.text, q.type === 'stars' && !/5 is best/.test(q.text) ? h('span.small.muted', ' (5 is best)') : null), i.el)]),
    h('div.field', h('label', { for: 'qc-comment' }, both ? 'Comment (optional)' : data.commentLabel[role]), comment)),
  save: async (taskId) => {
    const answers = {}; const missing = [];
    inputs.forEach(({ r, q, i }, n) => { const v = i.value(); if (!v) missing.push(n + 1); else (answers[r] = answers[r] || {})[q.code] = v; });
    if (missing.length) { toast(`Please answer question ${missing.join(', ')}`, 'err'); return false; }
    // item 217: which of my forms; item 219: 'both' sends { cm: {...}, cu: {...} }
    await post(`/tasks/${taskId}/qc`, { role, answers: both ? answers : answers[role], comment: comment.value.trim() || undefined });
    toast('Thank you. Your answers are saved.');
    return true;
  } };
}

// item 105 (U18, C7): the manager gets the questions in a window as soon as the requester approved the work.
// "Later" closes it for an hour; from the third "Later" on, the window says it clearly.
let popOpen = false;
export async function promptQc() {
  if (popOpen || document.querySelector('.modal-backdrop')) return;
  popOpen = true;
  const free = () => { popOpen = false; };
  try {
    const it = (await get('/qc/pending')).items.find((x) => ['cm', 'both'].includes(x.role) && !x.snoozed); // item 219: 'both' = one form
    if (!it || document.querySelector('.modal-backdrop')) { free(); return; }
    const data = await get(`/tasks/${it.task_id}/qc`);
    const q = qcForm(data);
    let done = false;
    const skip = async () => { if (done) return; done = true; try { await post(`/tasks/${it.task_id}/qc/later`); } catch (_) { /* asked again next time */ } };
    modal({ title: 'A few questions about this work', wide: true, onClose: async () => { await skip(); free(); refreshSummary(); refreshPage(); }, // item 148: after Send or Later the page behind shows it
      body: h('div.stack', it.later_count >= 3 ? h('div.warn-box', { role: 'alert' }, icon('alert'), h('div', h('b', 'You have already pushed this too far.'), ' Please take 1 minute and get this done.')) : null,
        h('p.muted', h('b', `${it.task_no} ${it.title}`), ' is approved by the requester. The requester never sees your answers.'), q.el),
      actions: [{ label: 'Later' }, { label: 'Send answers', kind: 'primary', onClick: async () => { if (!(await q.save(it.task_id))) return false; done = true; setTimeout(promptQc, 400); return true; } }] });
  } catch (_) { free(); }
}

export async function qcCard(t, { onDone } = {}) {
  let data;
  try { data = await get(`/tasks/${t.id}/qc`); } catch (e) { return null; } // nothing asked / not for me / PMT
  const body = h('div.card-body.stack');
  const card = h('div.card.qc-card', { id: 'qc' }, h('div.card-head', h('h2', 'QC questions'), h('span.badge.plain', 'Internal')), body);
  const mine = data.mine;
  if (mine && mine.status === 'PENDING') {
    const q = qcForm(data);
    const send = h('button.btn.btn-primary', { type: 'button' }, icon('send'), ' Send answers');
    body.append(h('p.small.muted', 'The requester approved this task. Please answer a few short questions. The requester never sees this.'), q.el, h('div.row', send));
    send.addEventListener('click', async () => {
      send.disabled = true;
      try { if (await q.save(t.id)) { if (onDone) onDone(); return; } } catch (e) { toastError(e); }
      send.disabled = false;
    });
    return card;
  }
  for (const it of data.items) {
    const qs = data.questions[it.role];
    body.append(h('div.qc-done',
      h('div.row', h('b', ROLE[it.role]), h('span.small.muted', ` ${it.respondent_name}`), h('span.grow'),
        it.status === 'ANSWERED' ? h('span.badge.b-green', `Answered · ${fmtDateTime(it.answered_at)}`) : h('span.badge.b-orange', 'Not answered yet')),
      it.status === 'ANSWERED' ? h('dl.qc-list', qs.map((q) => [h('dt', q.text), h('dd', showAnswer(q, (it.answers || {})[q.code]))]),
        it.comment ? [h('dt', data.commentLabel[it.role]), h('dd', it.comment)] : null) : null));
  }
  return card;
}

export async function qcPendingBox() {
  let r;
  try { r = await get('/qc/pending'); } catch (e) { return null; }
  if (!r.items.length) return null;
  return h('section.qc-pending',
    h('div.row', icon('message'), h('b', `Short questions waiting for you (${r.items.length})`), h('span.small.muted', ' · the requester approved this work, 1 minute each')),
    h('div.qc-links', r.items.slice(0, 8).map((i) => h('a.qc-link', { href: href(`/tasks/${i.task_public_id || i.public_id || i.task_id}#qc`) },
      h('span', h('b', i.task_no), ` ${i.title}`), h('span.small.muted', ` · ${i.request_no}`), h('span.qc-go', 'Answer ›')))));
}
