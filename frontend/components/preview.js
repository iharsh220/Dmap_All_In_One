// File preview in place (user 2026-12-08): images, PDF, video and audio open in a window on the page;
// other files download. The file comes through fetch with the token (never in the URL) and is shown
// from a blob: address that is freed when the window closes. The server logs it as a "preview".
import { h, icon } from '../assets/js/core/dom.js';
import { download, fetchBlob } from '../assets/js/core/api.js';
import { modal, toastError } from '../assets/js/core/ui.js';

const KIND = { png: 'img', jpg: 'img', jpeg: 'img', gif: 'img', webp: 'img', pdf: 'pdf', mp4: 'video', webm: 'video', mov: 'video', m4v: 'video',
  mp3: 'audio', wav: 'audio', ogg: 'audio', m4a: 'audio' };
const ext = (name) => String(name || '').split('.').pop().toLowerCase();
export const canPreview = (name) => Boolean(KIND[ext(name)]);

// file = { original_name, downloadPath }
export async function openPreview(file) {
  const kind = KIND[ext(file.original_name)];
  if (!kind) return download(file.downloadPath, file.original_name);
  const stage = h('div.preview-stage', h('div.center', h('div.spinner')));
  let url = null;
  const m = modal({ title: file.original_name, body: stage, wide: true, onClose: () => { if (url) URL.revokeObjectURL(url); },
    actions: [{ label: 'Download', kind: 'secondary', onClick: async () => { await download(file.downloadPath, file.original_name); return false; } }] });
  m.el.classList.add('preview-modal');
  try {
    const blob = await fetchBlob(`${file.downloadPath}?inline=1`);
    url = URL.createObjectURL(blob);
    const node = kind === 'img' ? h('img', { src: url, alt: file.original_name })
      : kind === 'pdf' ? h('iframe', { src: url, title: file.original_name })
      : kind === 'video' ? h('video', { src: url, controls: true, playsinline: true })
      : h('audio', { src: url, controls: true });
    stage.replaceChildren(node);
  } catch (e) {
    stage.replaceChildren(h('div.empty', { style: { padding: '24px' } }, icon('alert'), h('p', e.message || 'Could not open the preview.')));
    toastError(e);
  }
}
