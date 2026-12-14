// Item 47 (user 2026-12-09): QC questions about the client, after the client approves a task.
//   qcCard(task)      task page: my form (stars / choices + comment) or the answers (internal, never for the PMT)
//   qcPendingBox()    My work: "QC questions waiting for you" with links
import { h, icon } from '../assets/js/core/dom.js';
import { get, post } from '../assets/js/core/api.js';
import { href } from '../assets/js/core/router.js';
import { toast, toastError, fmtDateTime } from '../assets/js/core/ui.js';

const ROLE = { cm: 'Manager (CM)', cu: 'Artist (CU)' };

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

export async function qcCard(t, { onDone } = {}) {
  let data;
  try { data = await get(`/tasks/${t.id}/qc`); } catch (e) { return null; } // nothing asked / not for me / PMT
  const body = h('div.card-body.stack');
  const card = h('div.card.qc-card', { id: 'qc' }, h('div.card-head', h('h2', 'QC questions'), h('span.badge.plain', 'Internal')), body);
  const mine = data.mine;
  if (mine && mine.status === 'PENDING') {
    const qs = data.questions[mine.role];
    const inputs = qs.map((q) => ({ q, i: q.type === 'stars' ? stars(q.text) : choices(q) }));
    const comment = h('textarea.textarea', { id: 'qc-comment', rows: '2', maxlength: '2000', placeholder: 'Optional' });
    const send = h('button.btn.btn-primary', { type: 'button' }, icon('send'), ' Submit answers');
    body.append(h('p.small.muted', 'The client approved this task. A few quick questions about working with them. The client never sees this.'),
      ...inputs.map(({ q, i }, n) => h('div.qc-q', h('div.qc-text', h('b', `${n + 1}. `), q.text, q.type === 'stars' ? h('span.small.muted', ' (5 is best)') : null), i.el)),
      h('div.field', h('label', { for: 'qc-comment' }, data.commentLabel[mine.role]), comment), h('div.row', send));
    send.addEventListener('click', async () => {
      const answers = {}; const missing = [];
      inputs.forEach(({ q, i }, n) => { const v = i.value(); if (!v) missing.push(n + 1); else answers[q.code] = v; });
      if (missing.length) { toast(`Please answer question ${missing.join(', ')}`, 'err'); return; }
      send.disabled = true;
      try { await post(`/tasks/${t.id}/qc`, { answers, comment: comment.value.trim() || undefined }); toast('Thanks! Answers saved'); if (onDone) onDone(); } catch (e) { toastError(e); send.disabled = false; }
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
    h('div.row', icon('message'), h('b', `QC questions waiting for you (${r.items.length})`), h('span.small.muted', ' · the client approved these tasks; 1 minute each')),
    h('div.qc-links', r.items.slice(0, 8).map((i) => h('a.qc-link', { href: href(`/tasks/${i.task_public_id || i.public_id || i.task_id}#qc`) },
      h('span', h('b', i.task_no), ` ${i.title}`), h('span.small.muted', ` · ${i.request_no}`), h('span.qc-go', 'Answer ›')))));
}
