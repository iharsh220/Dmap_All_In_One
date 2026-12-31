// Files: drop zone, upload (one file per request, field "file"), list with download.
import { canPreview, openPreview } from './preview.js';
import { kind } from '../assets/js/core/session.js';
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get, post, del, download, uploadWithProgress, uploadInParts, PART_BYTES } from '../assets/js/core/api.js';
import { progressPanel, leaveGuard, mbOf } from '../assets/js/core/transferPanel.js';
import { toast, toastError, fmtDate, fmtDateTime, errorBox, modal, field, refreshPage } from '../assets/js/core/ui.js';
import { UPLOAD_MAX_MB } from '../assets/js/core/features.js';
import { section } from './section.js';

export function fileDrop(onFiles, { label = 'Drop files here or tap to choose', multiple = true } = {}) {
  const input = h('input', { type: 'file', multiple, class: 'sr-only', tabindex: '-1' });
  const zone = h('div.dropzone', { role: 'button', tabindex: '0', 'aria-label': label }, icon('upload'), h('div', { style: { marginTop: '6px' } }, label),
    h('div.small.light', `PDF, images, video, Office, ZIP… up to ${UPLOAD_MAX_MB} MB a file`), input);
  const pick = () => input.click();
  zone.addEventListener('click', (e) => { if (e.target !== input) pick(); });
  zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
  // item 111: a file over the limit is refused when it is chosen (forms keep the picked files until Send)
  const take = (list) => {
    const max = UPLOAD_MAX_MB * 1024 * 1024; const ok = list.filter((f) => f.size <= max);
    list.filter((f) => f.size > max).forEach((f) => toast(`${f.name} is ${mbOf(f.size)}. A file can be at most ${UPLOAD_MAX_MB} MB.`, 'err'));
    if (ok.length) onFiles(ok);
  };
  input.addEventListener('change', () => { if (input.files.length) take([...input.files]); input.value = ''; });
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('over'); if (e.dataTransfer.files.length) take([...e.dataTransfer.files]); });
  return zone;
}

// item 105 / 111: the window with each file's progress; item 191: the same window for downloads (core/transferPanel.js)
// uploads one by one; returns the created rows. Failed files are reported, the rest continue.
// each(file, row) = called for every file that arrived; quiet = no "n files uploaded" message
export async function uploadFiles(path, files, fields = {}, { each, quiet = false } = {}) {
  const done = []; const skip = new Set(); let now = null; let current = -1; let stopped = 0;
  const p = progressPanel(files, { verb: 'Uploading', maxMb: UPLOAD_MAX_MB,
    onCancel: (i) => { skip.add(i); if (i === current && now) now.abort(); else p.cancelled(i); },
    onCancelAll: () => { files.forEach((_, i) => { if (!skip.has(i) && i >= current) { skip.add(i); if (i !== current) p.cancelled(i); } }); if (now) now.abort(); },
  });
  const max = UPLOAD_MAX_MB * 1024 * 1024;
  window.addEventListener('beforeunload', leaveGuard);
  try {
    for (const [i, f] of files.entries()) {
      if (skip.has(i)) { stopped += 1; continue; }
      if (f.size > max) { p.big(i); toast(`${f.name} is ${mbOf(f.size)}. A file can be at most ${UPLOAD_MAX_MB} MB.`, 'err'); continue; }
      p.set(i, 0); current = i;
      try {
        const prog = (n, sent, of) => p.set(i, n, sent, of);
        let row;
        if (f.size > PART_BYTES) { // item 191: a big file goes in parts of 5 MB; a failed part is sent again, not the whole file
          row = await uploadInParts(path, f, fields, prog, { onStart: (x) => { now = x; }, onNote: (t) => p.note(i, t) });
        } else {
          const fd = new FormData();
          for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null) fd.append(k, String(v));
          fd.append('file', f, f.name);
          row = await uploadWithProgress(path, fd, prog, { onStart: (x) => { now = x; } });
        }
        done.push(row); p.ok(i); if (each) each(f, row);
      } catch (e) {
        if (e.cancelled) { p.cancelled(i); stopped += 1; } else { p.bad(i, e.message); toast(`${f.name}: ${e.message}`, 'err'); }
      } finally { now = null; }
    }
  } finally { window.removeEventListener('beforeunload', leaveGuard); setTimeout(() => p.end(), stopped ? 1500 : 0); }
  if (stopped) toast(`${stopped} file${stopped > 1 ? 's' : ''} not uploaded: cancelled`, 'info');
  if (done.length && !quiet) toast(`${done.length} file${done.length > 1 ? 's' : ''} uploaded`);
  return done;
}

// item 198 (user 2026-12-28): the requester's files are "Assets", the creative team's files are "Output"
const PURPOSE = { pmt_upload: 'Asset', request_brief: 'Asset (brief)', change_reference: 'Change asset', submission: 'Output', comment: 'Comment', other: 'Output', raw_file: 'Raw file' };
const ASSET_PURPOSES = ['pmt_upload', 'request_brief', 'change_reference'];
export const isAsset = (f) => ASSET_PURPOSES.includes(f.purpose) || f.uploader_side === 'pmt';
const size = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

// item 60: expired file = name + "File expired" + disabled download + "Request file" (asks the manager)
export async function requestFile(f, btn) {
  if (btn) btn.disabled = true;
  try { await post(`/attachments/${f.public_id}/request-file`, {}); toast('The manager was asked to upload this file again'); if (btn) btn.textContent = 'Asked'; } catch (e) { toastError(e); if (btn) btn.disabled = false; }
}
function expiredRow(f) {
  // a manager restores it by uploading it again; everyone else asks the manager
  const ask = kind() === 'manager' ? null : h('button.btn.btn-secondary.btn-sm', { type: 'button', onclick: () => requestFile(f, ask) }, 'Request file');
  return h('div.file.file-expired', h('div.ico', icon('file')),
    h('div', { style: { flex: '1', minWidth: '0' } }, h('div.nm', f.original_name),
      h('div.small.light', h('span.mchip.c-grey', 'File expired'), ` ${PURPOSE[f.purpose] || f.purpose} · ${size(Number(f.size_bytes || 0))} · ${f.uploaded_by_name || ''} · ${fmtDate(f.expired_at)}`)),
    h('button.icon-btn', { type: 'button', disabled: true, 'aria-label': `${f.original_name}: file expired, download not possible`, title: 'File expired' }, icon('download')), ask);
}

// an old file from the legacy D-Map whose bytes were not brought over (user 2026-12-15): anyone with the upload right
// (PMT, manager, lead, admin and, item 188, the artist) uploads it again into the same record; without it, the row says who to ask
function missingRow(f, { canReupload, onDone } = {}) {
  const ext = String(f.original_name || '').split('.').pop().toLowerCase();
  const input = h('input', { type: 'file', class: 'sr-only', tabindex: '-1', accept: ext ? `.${ext}` : undefined });
  const btn = canReupload ? h('button.btn.btn-secondary.btn-sm', { type: 'button', title: `Upload ${f.original_name} again`, onclick: () => input.click() }, icon('upload'), 'Upload again') : null;
  input.addEventListener('change', async () => {
    const file = input.files[0]; input.value = '';
    if (!file) return;
    btn.disabled = true; // item 191: with the progress window (and in parts when big), like every other upload
    const done = await uploadFiles(`/attachments/${f.public_id}/reupload`, [file], {}, { quiet: true });
    if (done.length) { toast(`${f.original_name} is back`); if (onDone) onDone(); } else btn.disabled = false;
  });
  return h('div.file.file-expired', h('div.ico', icon('file')),
    h('div', { style: { flex: '1', minWidth: '0' } }, h('div.nm', f.original_name),
      h('div.small.light', h('span.mchip.c-orange', 'File not available'), ` ${PURPOSE[f.purpose] || f.purpose} · ${f.uploaded_by_name || ''} · ${fmtDate(f.uploaded_at)}`,
        canReupload ? null : h('span', ' · ask the manager to upload it again'))),
    h('button.icon-btn', { type: 'button', disabled: true, 'aria-label': `${f.original_name}: not available`, title: 'This old file did not come from the old D-Map' }, icon('download')),
    btn, input);
}

// B-37: the manager shows a file of the team to the requester, or takes it back (the old D-Map had this too)
function shareButton(f, onDone) {
  const on = Boolean(f.shared_with_pmt);
  const b = h('button.btn.btn-sm', { type: 'button', class: on ? 'btn-ghost' : 'btn-secondary', title: on ? 'The requester can see this file. Click to hide it from them.' : 'The requester cannot see this file yet.',
    onclick: async () => {
      b.disabled = true;
      try { await post(`/attachments/${f.public_id}/${on ? 'unshare' : 'share'}`, {}); toast(on ? 'The requester no longer sees this file' : 'Shared with the requester'); if (onDone) onDone(); } catch (e) { toastError(e); b.disabled = false; }
    } }, on ? 'Stop sharing' : 'Share with requester');
  return b;
}

// item 139: only http(s) links become clickable. A long link stays on one line inside its box (the full link: on hover, or Copy).
export const isWebLink = (url) => /^https?:\/\/\S+$/i.test(String(url || '').trim());
export function safeLink(url) {
  const u = String(url || '').trim();
  return isWebLink(u) ? h('a.ext-link', { href: u, title: u, target: '_blank', rel: 'noopener noreferrer', 'data-external': '' }, icon('external'), h('span', u)) : h('span.long-text', u);
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Link copied'); } catch (_) { toast('The link could not be copied', 'err'); }
}
// item 221 (user 2026-12-31): who uploaded / delivered it, highlighted (artists of one project see each other's work)
const byName = (n) => (n ? h('span.by-name', { title: `Uploaded by ${n}` }, icon('user'), n) : null);
// a link the artist submitted, as a line next to the files. l = { link, revision_no?, submission_no?, submitted_by_name, submitted_at }
export function linkRow(l, { big = false } = {}) {
  const u = String(l.link || '').trim(); const web = isWebLink(u);
  const at = [l.revision_no ? `Version ${l.revision_no}` : '', l.submission_no ? `Delivery ${l.submission_no}` : '', l.submitted_at ? fmtDateTime(l.submitted_at) : ''].filter(Boolean).join(' · ');
  const out = (cls, ...kids) => h(`a.${cls}`, { href: u, title: u, target: '_blank', rel: 'noopener noreferrer', 'data-external': '' }, ...kids);
  return h('div.file.file-link', h('div.ico', icon('link')),
    h('div.f-main', web ? out('nm.linkish', u.replace(/^https?:\/\/(www\.)?/i, '')) : h('div.nm.nm-text', { title: u }, u),
      h('div.small.light', big ? 'Link' : `Link${at ? ` · ${at}` : ''}`, big ? null : byName(l.submitted_by_name))),
    navigator.clipboard ? h('button.icon-btn', { type: 'button', title: 'Copy link', 'aria-label': 'Copy link', onclick: () => copyText(u) }, icon('copy')) : null,
    !web ? null : big ? out('btn.btn-primary.btn-sm.f-open', icon('external'), 'Open link') : out('icon-btn', icon('external'), h('span.sr-only', 'Open link')));
}

// item 226 (user 2026-12-31 "galat file upload kar dete hai"): delete a wrong file or change it for the right one, always with a
// reason. Shown when the server says so (f.can_edit): own files; an artist's file also for the task's manager; admin.
function fileEditButtons(f, onDone) {
  const after = () => (onDone ? onDone() : refreshPage());
  const ask = ({ title, okLabel, kind: k, pick }) => {
    const r = h('textarea.textarea', { rows: '2', maxlength: '200', placeholder: 'For example: wrong file uploaded by mistake' });
    const input = pick ? h('input', { type: 'file' }) : null;
    modal({ title, body: h('div.stack',
      h('p.muted', h('b', f.original_name), pick ? ' will be replaced by the file you choose. The people working on it are told.' : ' will be removed. The people working on it are told.'),
      input ? field('The right file', input, { required: true }) : null,
      field('Why?', r, { required: true })),
    actions: [{ label: 'Cancel' }, { label: okLabel, kind: k, onClick: async () => {
      if (input && !input.files[0]) { input.setAttribute('aria-invalid', 'true'); input.focus(); return false; }
      if (!r.value.trim()) { r.setAttribute('aria-invalid', 'true'); r.focus(); return false; }
      try {
        if (input) {
          const done = await uploadFiles(`/attachments/${f.public_id}/replace`, [input.files[0]], { reason: r.value.trim() }, { quiet: true });
          if (!done.length) return false;
          toast('File changed');
        } else {
          await del(`/attachments/${f.public_id}`, { body: { reason: r.value.trim() } });
          toast('File removed');
        }
      } catch (e) { toastError(e); return false; }
      after();
      return true;
    } }] });
  };
  return [
    h('button.icon-btn', { type: 'button', title: 'Change file', 'aria-label': `Change ${f.original_name}`, onclick: () => ask({ title: 'Change this file', okLabel: 'Change file', kind: 'primary', pick: true }) }, icon('refresh')),
    h('button.icon-btn', { type: 'button', title: 'Delete file', 'aria-label': `Delete ${f.original_name}`, onclick: () => ask({ title: 'Delete this file?', okLabel: 'Delete file', kind: 'danger' }) }, icon('trash')),
  ];
}

// one file line: name (opens the preview when possible), details, preview + download buttons
export function fileRow(f, opts = {}) {
  if (f.expired) return expiredRow(f);
  // item 207: a team project seen from My Team: the output shows only its name (no preview, no download)
  if (f.name_only) {
    return h('div.file', h('div.ico', icon('file')), h('div.f-main', h('div.nm', f.original_name),
      h('div.small.light', `${PURPOSE[f.purpose] || f.purpose} · ${fmtDateTime(f.uploaded_at)}`, byName(f.uploaded_by_name))),
    h('span.mchip.c-grey', { title: 'Only the people working on this task open it' }, icon('lock'), ' Name only'));
  }
  if (f.missing) return missingRow(f, opts);
  const pv = canPreview(f.original_name);
  return h('div.file', h('div.ico', icon('file')),
    h('div.f-main',
      pv ? h('button.nm.linkish', { type: 'button', title: 'Open preview', onclick: () => openPreview(f) }, f.original_name) : h('div.nm', f.original_name),
      h('div.small.light', `${PURPOSE[f.purpose] || f.purpose} · ${size(Number(f.size_bytes || 0))} · ${fmtDateTime(f.uploaded_at)}${f.expires_at ? ` · expires ${fmtDate(f.expires_at)}` : ''}`, byName(f.uploaded_by_name),
        f.pins ? h('button.mchip.pin-chip', { type: 'button', class: f.openPins ? 'c-orange' : 'c-green', title: 'Open the image with its pinned comments',
          onclick: () => openPreview(f) }, `${f.openPins ? `${f.openPins} open pin${f.openPins > 1 ? 's' : ''}` : `${f.pins} pin${f.pins > 1 ? 's' : ''} done`}`) : null)),
    opts.canShare && f.uploader_side !== 'pmt' ? shareButton(f, opts.onDone) : null,
    pv && opts.big ? h('button.btn.btn-primary.btn-sm.f-open', { type: 'button', onclick: () => openPreview(f) }, icon('eye'), 'View') // item 139
      : pv ? h('button.icon-btn', { type: 'button', 'aria-label': `Preview ${f.original_name}`, title: 'Preview', onclick: () => openPreview(f) }, icon('eye')) : null,
    h('button.icon-btn', { type: 'button', 'aria-label': `Download ${f.original_name}`, onclick: async () => {
      try { await download(f.downloadPath, f.original_name); } catch (e) { toastError(e); }
    } }, icon('download')),
    f.can_edit ? fileEditButtons(f, opts.onDone) : null); // item 226
}

/*
 * item 198 (user 2026-12-28 "pmt file = assets, team file = output"): two cards instead of one "Files" card.
 * Assets = what the requester gave (and a manager's brief / change asset); Output = what the creative team made.
 * uploadTo: which card gets the drop zone ('asset' on the project, 'output' on a task). Same list call, same rules.
 */
export function filesCards(base, { canUpload = false, purpose, uploadTo = 'output', key, open = false, what = '' } = {}) {
  const assetList = h('div.files'); const outList = h('div.files');
  const mk = (id, title, sub, list) => h('div.card', { id }, h('div.card-head', h('h2', title)),
    h('div.card-body.stack', { style: { gap: '12px' } }, h('p.small.muted', { style: { margin: 0 } }, sub), list));
  const aCard = mk('files', `Assets${what}`, 'Files from the requester: brief, references and files sent with a change.', assetList);
  const oCard = mk('output-files', `Output${what}`, 'Files made by the creative team.', outList);
  const assets = section(aCard, { key: `${key}.assets`, open });
  const output = section(oCard, { key: `${key}.output`, open });
  async function load() {
    for (const l of [assetList, outList]) clear(l).append(h('div.center', h('div.spinner')));
    try {
      const { items, links = [], canReupload, canShare } = await get(`${base}/attachments`);
      const a = items.filter(isAsset); const o = items.filter((f) => !isAsset(f));
      assets.setHint(a.length ? String(a.length) : 'none yet');
      output.setHint(o.length + links.length ? String(o.length + links.length) : 'none yet');
      clear(assetList); clear(outList);
      if (!a.length) assetList.append(h('p.small.muted', { style: { textAlign: 'center' } }, 'No assets yet.'));
      if (!o.length && !links.length) outList.append(h('p.small.muted', { style: { textAlign: 'center' } }, 'No output yet.'));
      for (const f of a) assetList.append(fileRow(f, { canReupload, canShare, onDone: load }));
      for (const l of links) outList.append(linkRow(l)); // item 139: the links given with a delivery
      for (const f of o) outList.append(fileRow(f, { canReupload, canShare, onDone: load }));
    } catch (e) { clear(assetList).append(errorBox(e, load)); clear(outList); }
  }
  if (canUpload) {
    const card = uploadTo === 'asset' ? aCard : oCard;
    card.querySelector('.card-body').insertBefore(fileDrop(async (files) => { await uploadFiles(`${base}/attachments`, files, { purpose }); load(); },
      { label: uploadTo === 'asset' ? 'Add assets: drop files here or tap to choose' : 'Add output files: drop here or tap to choose' }), card.querySelector('.files'));
  }
  load();
  return { assets, output, reload: load };
}

// list + optional upload for a work request (/work-requests/:id) or task (/tasks/:id)
export function filesPanel(base, { canUpload = true, purpose, onCount } = {}) {
  const listEl = h('div.files');
  const box = h('div.stack', { style: { gap: '12px' } });
  async function load() {
    clear(listEl).append(h('div.center', h('div.spinner')));
    try {
      const { items, links = [], canReupload, canShare } = await get(`${base}/attachments`);
      if (onCount) onCount(items.length + links.length); // item 100: hint of the closed Files box
      clear(listEl);
      if (!items.length && !links.length) { listEl.append(h('p.small.muted', { style: { textAlign: 'center' } }, 'No files yet.')); return; }
      for (const l of links) listEl.append(linkRow(l)); // item 139: the links given with a delivery
      for (const f of items) listEl.append(fileRow(f, { canReupload, canShare, onDone: load }));
    } catch (e) { clear(listEl).append(errorBox(e, load)); }
  }
  if (canUpload) box.append(fileDrop(async (files) => { await uploadFiles(`${base}/attachments`, files, { purpose }); load(); }));
  box.append(listEl);
  load();
  return { el: box, reload: load };
}
