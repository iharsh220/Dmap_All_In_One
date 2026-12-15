// Files: drop zone, upload (one file per request, field "file"), list with download.
import { canPreview, openPreview } from './preview.js';
import { kind } from '../assets/js/core/session.js';
import { h, icon, clear } from '../assets/js/core/dom.js';
import { api, get, post, download } from '../assets/js/core/api.js';
import { toast, toastError, fmtDate, fmtDateTime, errorBox } from '../assets/js/core/ui.js';

export function fileDrop(onFiles, { label = 'Drop files here or tap to choose', multiple = true } = {}) {
  const input = h('input', { type: 'file', multiple, class: 'sr-only', tabindex: '-1' });
  const zone = h('div.dropzone', { role: 'button', tabindex: '0', 'aria-label': label }, icon('upload'), h('div', { style: { marginTop: '6px' } }, label),
    h('div.small.light', 'PDF, images, video, Office, ZIP… up to the size your admin allows'), input);
  const pick = () => input.click();
  zone.addEventListener('click', (e) => { if (e.target !== input) pick(); });
  zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
  input.addEventListener('change', () => { if (input.files.length) onFiles([...input.files]); input.value = ''; });
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('over'); if (e.dataTransfer.files.length) onFiles([...e.dataTransfer.files]); });
  return zone;
}

// uploads one by one; returns the created rows. Failed files are reported, the rest continue.
export async function uploadFiles(path, files, fields = {}) {
  const done = [];
  for (const f of files) {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null) fd.append(k, String(v));
    fd.append('file', f, f.name);
    try { done.push(await api(path, { method: 'POST', body: fd })); } catch (e) { toast(`${f.name}: ${e.message}`, 'err'); }
  }
  if (done.length) toast(`${done.length} file${done.length > 1 ? 's' : ''} uploaded`);
  return done;
}

const PURPOSE = { pmt_upload: 'From requester', request_brief: 'Brief', change_reference: 'Change reference', submission: 'Delivery', comment: 'Comment', other: 'File', raw_file: 'Raw file' };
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

// an old file from the legacy D-Map whose bytes were not brought over (user 2026-12-15): the PMT / manager uploads it again
// into the same record; artists see who to ask
function missingRow(f, { canReupload, onDone } = {}) {
  const ext = String(f.original_name || '').split('.').pop().toLowerCase();
  const input = h('input', { type: 'file', class: 'sr-only', tabindex: '-1', accept: ext ? `.${ext}` : undefined });
  const btn = canReupload ? h('button.btn.btn-secondary.btn-sm', { type: 'button', title: `Upload ${f.original_name} again`, onclick: () => input.click() }, icon('upload'), 'Upload again') : null;
  input.addEventListener('change', async () => {
    const file = input.files[0]; input.value = '';
    if (!file) return;
    const fd = new FormData(); fd.append('file', file, file.name);
    btn.disabled = true;
    try { await api(`/attachments/${f.public_id}/reupload`, { method: 'POST', body: fd }); toast(`${f.original_name} is back`); if (onDone) onDone(); }
    catch (e) { toastError(e); btn.disabled = false; }
  });
  return h('div.file.file-expired', h('div.ico', icon('file')),
    h('div', { style: { flex: '1', minWidth: '0' } }, h('div.nm', f.original_name),
      h('div.small.light', h('span.mchip.c-orange', 'File not available'), ` ${PURPOSE[f.purpose] || f.purpose} · ${f.uploaded_by_name || ''} · ${fmtDate(f.uploaded_at)}`,
        canReupload ? null : h('span', ' · ask the manager to upload it again'))),
    h('button.icon-btn', { type: 'button', disabled: true, 'aria-label': `${f.original_name}: not available`, title: 'Old file not brought over from the old D-Map' }, icon('download')),
    btn, input);
}

// one file line: name (opens the preview when possible), details, preview + download buttons
export function fileRow(f, opts = {}) {
  if (f.expired) return expiredRow(f);
  if (f.missing) return missingRow(f, opts);
  const pv = canPreview(f.original_name);
  return h('div.file', h('div.ico', icon('file')),
    h('div', { style: { flex: '1', minWidth: '0' } },
      pv ? h('button.nm.linkish', { type: 'button', title: 'Open preview', onclick: () => openPreview(f) }, f.original_name) : h('div.nm', f.original_name),
      h('div.small.light', `${PURPOSE[f.purpose] || f.purpose} · ${size(Number(f.size_bytes || 0))} · ${f.uploaded_by_name || ''} · ${fmtDateTime(f.uploaded_at)}${f.expires_at ? ` · expires ${fmtDate(f.expires_at)}` : ''}`,
        f.pins ? h('button.mchip.pin-chip', { type: 'button', class: f.openPins ? 'c-orange' : 'c-green', title: 'Open the image with its pinned comments',
          onclick: () => openPreview(f) }, `${f.openPins ? `${f.openPins} open pin${f.openPins > 1 ? 's' : ''}` : `${f.pins} pin${f.pins > 1 ? 's' : ''} done`}`) : null)),
    pv ? h('button.icon-btn', { type: 'button', 'aria-label': `Preview ${f.original_name}`, title: 'Preview', onclick: () => openPreview(f) }, icon('eye')) : null,
    h('button.icon-btn', { type: 'button', 'aria-label': `Download ${f.original_name}`, onclick: async () => {
      try { await download(f.downloadPath, f.original_name); } catch (e) { toastError(e); }
    } }, icon('download')));
}

// list + optional upload for a work request (/work-requests/:id) or task (/tasks/:id)
export function filesPanel(base, { canUpload = true, purpose, onCount } = {}) {
  const listEl = h('div.files');
  const box = h('div.stack', { style: { gap: '12px' } });
  async function load() {
    clear(listEl).append(h('div.center', h('div.spinner')));
    try {
      const { items, canReupload } = await get(`${base}/attachments`);
      if (onCount) onCount(items.length); // item 100: hint of the closed Files box
      clear(listEl);
      if (!items.length) { listEl.append(h('p.small.muted', { style: { textAlign: 'center' } }, 'No files yet.')); return; }
      for (const f of items) listEl.append(fileRow(f, { canReupload, onDone: load }));
    } catch (e) { clear(listEl).append(errorBox(e, load)); }
  }
  if (canUpload) box.append(fileDrop(async (files) => { await uploadFiles(`${base}/attachments`, files, { purpose }); load(); }));
  box.append(listEl);
  load();
  return { el: box, reload: load };
}
