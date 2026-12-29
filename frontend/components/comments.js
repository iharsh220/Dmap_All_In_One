// Comment thread for a work request or task. Creative-side users may post
// "internal" comments (not shown to the requester).
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get, post, api, download } from '../assets/js/core/api.js';
import { session, refreshSummary, can } from '../assets/js/core/session.js';
import { ago, initials, busy, toast, toastError, errorBox, modal, field } from '../assets/js/core/ui.js';
import { uploadFiles } from './files.js';
import { canPreview, openPreview } from './preview.js';

// item 100: peek = the box starts closed: load without marking the thread read; markRead() when it is opened.
// onInfo({ total, unread }) feeds the closed box's hint ("Comments · 3 · 1 new").
export function commentsPanel(base, { peek = false, onInfo, readOnly = false } = {}) { // item 207: readOnly = no writing
  let usePeek = peek;
  const list = h('div.comments');
  const text = h('textarea.textarea', { rows: '1', placeholder: 'Write a comment…', 'aria-label': 'Comment' });
  text.addEventListener('input', () => { text.style.height = 'auto'; text.style.height = `${Math.min(text.scrollHeight, 200)}px`; });
  const internal = h('input', { type: 'checkbox' });
  const internalLbl = h('label.small.muted.hidden', { style: { display: 'inline-flex', gap: '6px', alignItems: 'center' } }, internal, 'Only the creative team sees this');
  const send = h('button.btn.btn-primary', { type: 'button', 'aria-label': 'Send comment' }, icon('send'));
  const onlyTeam = h('div.small.muted.hidden.only-team', icon('lock'), ' Only your manager and the creative team see your comments.');
  // B-38: files with a comment (shown under it, for the same people)
  const add = []; const chips = h('div.composer-files');
  const pick = h('input', { type: 'file', multiple: true, class: 'sr-only', tabindex: '-1', 'aria-label': 'Files for this comment' });
  const clip = h('button.btn.btn-secondary', { type: 'button', 'aria-label': 'Add a file to the comment', title: 'Add a file', onclick: () => pick.click() }, icon('paperclip'));
  const paintChips = () => chips.replaceChildren(...add.map((f, i) => h('span.mchip.c-grey', f.name, ' ', h('button.linkish', { type: 'button', 'aria-label': `Remove ${f.name}`, onclick: () => { add.splice(i, 1); paintChips(); } }, '×'))));
  pick.addEventListener('change', () => { add.push(...pick.files); pick.value = ''; paintChips(); });
  const mayFile = can('attachment.upload');
  const el = readOnly ? h('div', list, h('p.small.muted', { style: { margin: '8px 0 0' } }, icon('eye'), ' Read only: you see the comments of your team\'s project.'))
    : h('div', list, h('div.composer', text, mayFile ? clip : null, mayFile ? pick : null, send), chips, internalLbl, onlyTeam);
  const upPath = /^\/(tasks|work-requests)\//.test(base) ? `${base}/attachments` : null; // a change: the server says its task

  function editOwn(c) {
    const t = h('textarea.textarea', { rows: '4', maxlength: '5000', 'aria-label': 'Comment' }); t.value = c.body || '';
    modal({ title: 'Edit your comment', body: h('div.stack', t, h('p.small.muted', 'The old text stays in the records.')), actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', onClick: async () => {
      const body = t.value.trim(); if (!body) { t.focus(); return false; }
      try { await api(`/comments/${c.publicId}`, { method: 'PATCH', body: { body } }); } catch (e) { toastError(e); return false; }
      toast('Comment changed'); load(); return true;
    } }] });
  }
  function hideOne(c) {
    const r = h('input.input', { maxlength: '255', placeholder: 'For example: wrong project' });
    modal({ title: 'Hide this comment?', body: h('div.stack', h('p', 'Nobody sees the text any more, only the managers. It is not erased.'), field('Reason', r, { required: true })),
      actions: [{ label: 'Keep it' }, { label: 'Hide comment', kind: 'danger', onClick: async () => {
        const reason = r.value.trim(); if (!reason) { r.focus(); toast('Write a reason', 'err'); return false; }
        try { await post(`/comments/${c.publicId}/hide`, { reason }); } catch (e) { toastError(e); return false; }
        toast('Comment hidden'); load(); return true;
      } }] });
  }
  const fileLine = (f) => h('button.linkish.small', { type: 'button', title: canPreview(f.original_name) ? 'Open preview' : 'Download',
    onclick: async () => { if (canPreview(f.original_name)) { openPreview(f); return; } try { await download(f.downloadPath, f.original_name); } catch (e) { toastError(e); } } }, icon('paperclip'), ' ', f.original_name);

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
            h('div.prose', c.hidden ? h('i.muted', `Comment hidden${c.hiddenReason ? `: ${c.hiddenReason}` : ''}`) : c.body),
            (c.files || []).length ? h('div.c-files', c.files.map(fileLine)) : null,
            !c.hidden && (mine || res.canModerate) ? h('div.c-tools', mine ? h('button.btn.btn-ghost.btn-sm', { type: 'button', onclick: () => editOwn(c) }, 'Edit') : null,
              res.canModerate ? h('button.btn.btn-ghost.btn-sm', { type: 'button', onclick: () => hideOne(c) }, 'Hide') : null) : null)));
      }
      // item 56: a link from the comments list / search opens the page at that comment
      const want = /^#comment-\d+$/.test(location.hash) ? list.querySelector(location.hash) : null;
      if (want) setTimeout(() => { want.scrollIntoView({ behavior: 'smooth', block: 'center' }); want.classList.add('flash'); }, 150);
      if (res.items.length && !usePeek) refreshSummary(); // item 58: this thread is read now, update the unread badge
    } catch (e) { clear(list).append(errorBox(e, load)); }
  }
  async function submit() {
    const body = text.value.trim();
    if (!body) { if (add.length) toast('Write a few words with the file.', 'err'); text.focus(); return; }
    const stop = busy(send);
    try {
      const made = await post(`${base}/comments`, { body, visibility: internal.checked ? 'internal' : 'all_parties' });
      if (add.length) { // the comment is there already: a file that fails is said, the text is not sent twice
        const files = add.splice(0); paintChips();
        await uploadFiles(upPath || `/tasks/${made.taskId}/attachments`, files, { purpose: 'comment', commentId: made.id }, { quiet: true });
      }
      text.value = ''; text.style.height = ''; internal.checked = false;
      await load();
    } catch (e) { toastError(e); } finally { stop(); }
  }
  send.addEventListener('click', submit);
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit(); });
  load();
  return { el, reload: load, markRead: () => { if (!usePeek) return null; usePeek = false; return load(); } };
}
