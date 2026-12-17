// File preview in place (user 2026-12-08): images, PDF, video and audio open in a window on the page;
// other files download. Item 105 (U6): project / task files open from a short-lived address for this one file (never the
// sign-in token), so pictures paint while they load, PDFs and videos start at once, and opening again is instant.
// Brand library files still come through fetch as a blob. The server logs every preview.
import { h, icon } from '../assets/js/core/dom.js';
import { download, fetchBlob, post, API } from '../assets/js/core/api.js';
import { modal, toastError } from '../assets/js/core/ui.js';
import { annotateView } from './annotate.js';

const KIND = { png: 'img', jpg: 'img', jpeg: 'img', gif: 'img', webp: 'img', pdf: 'pdf', mp4: 'video', webm: 'video', mov: 'video', m4v: 'video',
  mp3: 'audio', wav: 'audio', ogg: 'audio', m4a: 'audio' };
const ext = (name) => String(name || '').split('.').pop().toLowerCase();
export const canPreview = (name) => Boolean(KIND[ext(name)]);

const links = new Map(); // public_id -> { url, until }: the same address again = the browser's own copy
export async function viewUrl(publicId) {
  const had = links.get(publicId);
  if (had && had.until > Date.now()) return had.url;
  const r = await post(`/attachments/${publicId}/view`);
  const url = API + r.path;
  links.set(publicId, { url, until: Date.now() + (r.expiresIn - 60) * 1000 });
  return url;
}

// file = { original_name, downloadPath, public_id? }. An image of a project / task (public_id) opens with its
// pinned comments (item 84); { pins: false } = only the picture (brand library files).
export async function openPreview(file, { pins = true } = {}) {
  const kind = KIND[ext(file.original_name)];
  if (!kind) return download(file.downloadPath, file.original_name);
  const stage = h('div.preview-stage', h('div.center', h('div.spinner')));
  let url = null;
  const m = modal({ title: file.original_name, body: stage, wide: true, onClose: () => { if (url) URL.revokeObjectURL(url); },
    actions: [{ label: 'Download', kind: 'secondary', onClick: async () => { await download(file.downloadPath, file.original_name); return false; } }] });
  m.el.classList.add('preview-modal');
  try {
    const direct = file.public_id && String(file.downloadPath).startsWith('/attachments/');
    if (!direct) url = URL.createObjectURL(await fetchBlob(`${file.downloadPath}?inline=1`));
    const src = direct ? await viewUrl(file.public_id) : url;
    const withPins = kind === 'img' && pins && file.public_id && !file.expired;
    if (withPins) { stage.classList.add('ann-mode'); m.el.classList.add('ann-modal'); }
    const node = withPins ? annotateView(file, src)
      : kind === 'img' ? h('img', { src, alt: file.original_name, decoding: 'async' })
      : kind === 'pdf' ? h('iframe', { src, title: file.original_name })
      : kind === 'video' ? h('video', { src, preload: 'metadata', controls: true, playsinline: true })
      : h('audio', { src, controls: true });
    const media = node.matches('img, video, audio, iframe') ? node : node.querySelector('img');
    const wait = h('div.center.pv-wait', h('div.spinner'));
    const ready = () => wait.remove();
    for (const ev of ['load', 'loadedmetadata', 'canplay']) media.addEventListener(ev, ready, { once: true });
    media.addEventListener('error', () => { ready(); links.delete(file.public_id); stage.append(h('div.empty', { style: { padding: '24px' } }, icon('alert'), h('p', 'The preview did not open. Please download the file.'))); }, { once: true });
    stage.replaceChildren(node, wait);
  } catch (e) {
    stage.replaceChildren(h('div.empty', { style: { padding: '24px' } }, icon('alert'), h('p', e.message || 'Could not open the preview.')));
    toastError(e);
  }
}
