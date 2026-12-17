// Item 49 (user 2026-12-09): raw (source) file card on the task page. A side request: the task does not move.
//   requester (PMT): "Do you want the raw file?" Yes / No  ->  waiting  ->  download
//   creative team:   waiting for the answer  ->  upload raw files / link + Send  ->  sent
import { h, icon } from '../assets/js/core/dom.js';
import { get, post, download } from '../assets/js/core/api.js';
import { toast, toastError, fmtDateTime } from '../assets/js/core/ui.js';
import { refreshSummary } from '../assets/js/core/session.js';
import { fileDrop, uploadFiles } from './files.js';

const size = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const safeLink = (url) => (/^https?:\/\//i.test(String(url || ''))
  ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', 'data-external': '' }, icon('external'), ' ', url) : null);

export function rawFileCard(t, { onDone } = {}) {
  const r = t.raw_file;
  if (!r) return null;
  const team = r.can_upload !== undefined; // the API adds can_upload only for the creative side
  const body = h('div.card-body.stack');
  const card = h('div.card.raw-card', { id: 'raw-file' }, h('div.card-head', h('h2', icon('download'), ' Raw file')), body);
  const say = (tone, title, text) => h(`div.raw-note.${tone}`, h('b', title), text ? h('div.small', text) : null);

  const filesBox = h('div.raw-files');
  const loadFiles = async (pick) => {
    try {
      const { items } = await get(`/tasks/${t.id}/attachments`);
      const raw = items.filter((f) => f.purpose === 'raw_file' && (pick || f.shared_with_pmt || !team));
      filesBox.replaceChildren(...raw.map((f) => h('div.raw-file',
        pick ? h('input', { type: 'checkbox', checked: !f.shared_with_pmt, value: String(f.id), 'aria-label': `Send ${f.original_name}` }) : icon('file'),
        h('span.grow', h('span.raw-nm', f.original_name), h('span.small.muted', ` · ${size(Number(f.size_bytes || 0))}${f.shared_with_pmt ? ' · sent' : ''}`)),
        f.expired ? h('span.mchip.c-grey', 'File expired') // item 60
          : h('button.btn.btn-secondary.btn-sm', { type: 'button', onclick: async () => { try { await download(f.downloadPath, f.original_name); if (f.shared_with_pmt) seen(); } catch (e) { toastError(e); } } }, icon('download'), ' Download'))));
      if (!raw.length && !pick) filesBox.replaceChildren();
      return raw;
    } catch (e) { filesBox.replaceChildren(h('p.small.muted', e.message)); return []; }
  };
  // item 105 (U19): the raw file leaves "My work" when the requester opened it
  const seen = async () => { if (team || r.seen_at || t.view_only) return; r.seen_at = 'now'; try { await post(`/tasks/${t.id}/raw-file/opened`); refreshSummary(); } catch (_) { r.seen_at = null; } };
  const sharedBlock = () => h('div.stack',
    say('ok', 'Raw file sent', `${r.shared_by_name ? `By ${r.shared_by_name} · ` : ''}${fmtDateTime(r.shared_at)}`),
    r.link ? h('div', { onclick: (e) => { if (e.target.closest('a')) seen(); } }, h('div.label', 'Link'), safeLink(r.link)) : null,
    r.note ? h('div', h('div.label', 'Note'), h('div.prose', r.note)) : null,
    filesBox);

  if (!team) {
    const answer = async (want, btn) => {
      btn.disabled = true;
      try { await post(`/tasks/${t.id}/raw-file/answer`, { want }); toast(want ? 'Asked the team for the raw file' : 'Saved: no raw file needed'); if (onDone) onDone(); } catch (e) { toastError(e); btn.disabled = false; }
    };
    const yesNo = (yesText, noText) => {
      const yes = h('button.btn.btn-primary', { type: 'button' }, icon('check'), ` ${yesText}`);
      yes.addEventListener('click', () => answer(true, yes));
      const no = noText ? h('button.btn.btn-secondary', { type: 'button' }, noText) : null;
      if (no) no.addEventListener('click', () => answer(false, no));
      return t.view_only ? null : h('div.row', { style: { gap: '8px' } }, yes, no);
    };
    if (r.status === 'OFFERED') body.append(say('info', 'Do you want the raw file?', 'The creative team can give you the source file of this work (PSD, AI, open files…).'), yesNo('Yes, send it', 'No, thanks'));
    else if (r.status === 'DECLINED') body.append(say('muted', 'You said you do not need the raw file', r.answered_at ? fmtDateTime(r.answered_at) : null), yesNo('I want it now'));
    else if (r.status === 'REQUESTED') body.append(say('warn', 'Raw file asked for', 'The creative team will send it here. You will get an email when it is ready.'));
    else {
      body.append(sharedBlock()); loadFiles(false);
      if (!r.seen_at && !t.view_only) { const ok = h('button.btn.btn-secondary.btn-sm', { type: 'button', onclick: async () => { await seen(); ok.remove(); } }, icon('check'), ' I have it'); body.append(h('div.row', ok)); }
    }
    return card;
  }

  // creative side
  if (r.status === 'OFFERED') body.append(say('info', 'Waiting for the requester', `Raw file marked as available${r.offered_by_name ? ` by ${r.offered_by_name}` : ''} · ${fmtDateTime(r.offered_at)}. They will say if they want it.`));
  else if (r.status === 'DECLINED') body.append(say('muted', 'The requester does not need the raw file', r.answered_at ? fmtDateTime(r.answered_at) : null));
  else if (r.status === 'SHARED') { body.append(sharedBlock()); loadFiles(false); }
  else {
    const link = h('input.input', { type: 'url', id: 'raw-link', placeholder: 'https://… (drive / we-transfer link, optional)' });
    const note = h('textarea.input', { id: 'raw-note', rows: 2, maxlength: 1000, placeholder: 'Note for the requester (optional)' });
    const send = h('button.btn.btn-success', { type: 'button' }, icon('send'), ' Send raw file');
    body.append(say('warn', 'The requester asked for the raw file', `${r.answered_by_name ? `${r.answered_by_name} · ` : ''}${fmtDateTime(r.answered_at)}. Upload it (or add a link) and send it. The task stays approved.`),
      fileDrop(async (files) => { await uploadFiles(`/tasks/${t.id}/attachments`, files, { purpose: 'raw_file' }); loadFiles(true); }, { label: 'Drop the raw files here or tap to choose' }),
      filesBox,
      h('div.field', h('label', { for: 'raw-link' }, 'Link'), link),
      h('div.field', h('label', { for: 'raw-note' }, 'Note'), note),
      h('div.row', send));
    loadFiles(true);
    send.addEventListener('click', async () => {
      const fileIds = [...filesBox.querySelectorAll('input[type=checkbox]:checked')].map((c) => Number(c.value));
      if (!fileIds.length && !link.value.trim()) { toast('Upload a raw file or add a link', 'err'); return; }
      send.disabled = true;
      try {
        await post(`/tasks/${t.id}/raw-file/share`, { fileIds, link: link.value.trim() || undefined, note: note.value.trim() || undefined });
        toast('Raw file sent to the requester'); if (onDone) onDone();
      } catch (e) { toastError(e); send.disabled = false; }
    });
  }
  return card;
}
