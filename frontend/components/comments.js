// Comment thread for a work request or task. Creative-side users may post
// "internal" comments (not shown to the requester).
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get, post } from '../assets/js/core/api.js';
import { session } from '../assets/js/core/session.js';
import { ago, initials, busy, toastError, errorBox } from '../assets/js/core/ui.js';

export function commentsPanel(base) {
  const list = h('div.comments');
  const text = h('textarea.textarea', { rows: '1', placeholder: 'Write a comment…', 'aria-label': 'Comment' });
  text.addEventListener('input', () => { text.style.height = 'auto'; text.style.height = `${Math.min(text.scrollHeight, 200)}px`; });
  const internal = h('input', { type: 'checkbox' });
  const internalLbl = h('label.small.muted.hidden', { style: { display: 'inline-flex', gap: '6px', alignItems: 'center' } }, internal, 'Internal (creative team only)');
  const send = h('button.btn.btn-primary', { type: 'button', 'aria-label': 'Send comment' }, icon('send'));
  const el = h('div', list, h('div.composer', text, send), internalLbl);

  async function load() {
    clear(list).append(h('div.center', h('div.spinner')));
    try {
      const res = await get(`${base}/comments`);
      internalLbl.classList.toggle('hidden', !res.canPostInternal);
      clear(list);
      if (!res.items.length) list.append(h('p.muted.small', 'No comments yet. Ask a question or add a note.'));
      for (const c of res.items) {
        const mine = c.author && Number(c.author.id) === Number(session.me.id);
        list.append(h('div.comment', { class: mine ? 'mine' : '', id: `comment-${c.id}` },
          h('div.avatar.sm', initials(c.author && c.author.name)),
          h('div.bubble',
            h('div.who', h('b', c.author ? c.author.name : '—'), ` · ${ago(c.createdAt)}`, c.visibility === 'internal' ? ' · internal' : '', c.editCount ? ' · edited' : ''),
            h('div.prose', c.hidden ? h('i.muted', 'Comment hidden') : c.body))));
      }
    } catch (e) { clear(list).append(errorBox(e, load)); }
  }
  async function submit() {
    const body = text.value.trim(); if (!body) { text.focus(); return; }
    const stop = busy(send);
    try {
      await post(`${base}/comments`, { body, visibility: internal.checked ? 'internal' : 'all_parties' });
      text.value = ''; text.style.height = ''; internal.checked = false;
      await load();
    } catch (e) { toastError(e); } finally { stop(); }
  }
  send.addEventListener('click', submit);
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit(); });
  load();
  return { el, reload: load };
}
