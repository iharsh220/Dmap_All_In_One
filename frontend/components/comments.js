// Comment thread for a work request or task. Creative-side users may post
// "internal" comments (not shown to the requester).
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get, post } from '../assets/js/core/api.js';
import { session, refreshSummary } from '../assets/js/core/session.js';
import { ago, initials, busy, toastError, errorBox } from '../assets/js/core/ui.js';

// item 100: peek = the box starts closed: load without marking the thread read; markRead() when it is opened.
// onInfo({ total, unread }) feeds the closed box's hint ("Comments · 3 · 1 new").
export function commentsPanel(base, { peek = false, onInfo } = {}) {
  let usePeek = peek;
  const list = h('div.comments');
  const text = h('textarea.textarea', { rows: '1', placeholder: 'Write a comment…', 'aria-label': 'Comment' });
  text.addEventListener('input', () => { text.style.height = 'auto'; text.style.height = `${Math.min(text.scrollHeight, 200)}px`; });
  const internal = h('input', { type: 'checkbox' });
  const internalLbl = h('label.small.muted.hidden', { style: { display: 'inline-flex', gap: '6px', alignItems: 'center' } }, internal, 'Only the creative team sees this');
  const send = h('button.btn.btn-primary', { type: 'button', 'aria-label': 'Send comment' }, icon('send'));
  const onlyTeam = h('div.small.muted.hidden.only-team', icon('lock'), ' Only your manager and the creative team see your comments.');
  const el = h('div', list, h('div.composer', text, send), internalLbl, onlyTeam);

  async function load() {
    clear(list).append(h('div.center', h('div.spinner')));
    try {
      const res = await get(`${base}/comments${usePeek ? '?peek=1' : ''}`);
      if (onInfo) onInfo({ total: res.items.length, unread: Number(res.unread) || 0 });
      // flow rule: an artist's comment always stays inside the creative team (never to the PMT)
      internalLbl.classList.toggle('hidden', !res.canPostInternal || Boolean(res.internalOnly));
      onlyTeam.classList.toggle('hidden', !res.internalOnly);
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
      // item 56: a link from the comments list / search opens the page at that comment
      const want = /^#comment-\d+$/.test(location.hash) ? list.querySelector(location.hash) : null;
      if (want) setTimeout(() => { want.scrollIntoView({ behavior: 'smooth', block: 'center' }); want.classList.add('flash'); }, 150);
      if (res.items.length && !usePeek) refreshSummary(); // item 58: this thread is read now, update the unread badge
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
  return { el, reload: load, markRead: () => { if (!usePeek) return null; usePeek = false; return load(); } };
}
