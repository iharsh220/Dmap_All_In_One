// Item 83 (idea list 2026-12-11): compare two versions of a task's output (R1 vs R2 ...) while reviewing.
// Side by side for images, PDFs and videos; for two images also a "Slider" (one on top of the other, drag the line).
// Only the delivered files the person may see (the PMT: the ones shared with them). Each file is fetched with the
// token (never in the URL), shown from a blob: address, freed when the window closes; the server logs each preview.
import { h, icon } from '../assets/js/core/dom.js';
import { get, fetchBlob } from '../assets/js/core/api.js';
import { modal, toast, toastError } from '../assets/js/core/ui.js';

const KIND = { png: 'img', jpg: 'img', jpeg: 'img', gif: 'img', webp: 'img', pdf: 'pdf', mp4: 'video', webm: 'video', mov: 'video', m4v: 'video' };
const kindOf = (name) => KIND[String(name || '').split('.').pop().toLowerCase()] || null;

// the versions that have at least one delivered file that can be shown: [{ no, files }] oldest first
export async function comparableVersions(taskId, revisions) {
  const { items } = await get(`/tasks/${taskId}/attachments`);
  const noOf = new Map(revisions.map((r) => [Number(r.id), Number(r.revision_no)]));
  const by = new Map();
  for (const f of items) {
    if (f.purpose !== 'submission' || f.expired || !kindOf(f.original_name) || !noOf.has(Number(f.revision_id))) continue;
    const no = noOf.get(Number(f.revision_id));
    if (!by.has(no)) by.set(no, []);
    by.get(no).push(f);
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([no, files]) => ({ no, files }));
}

// a button for the Deliveries card; shown when at least two versions delivered something
export function compareButton(taskId, revisions, submissions, { focusRev } = {}) {
  const withWork = new Set(submissions.map((s) => Number(s.revision_id)));
  if (revisions.filter((r) => withWork.has(Number(r.id))).length < 2) return null;
  return h('button.btn.btn-secondary.btn-sm', { type: 'button', title: 'See two versions side by side',
    onclick: () => openCompare(taskId, revisions, { focusRev }) }, icon('sliders'), 'Compare versions');
}

export async function openCompare(taskId, revisions, { focusRev } = {}) {
  let versions;
  try {
    if (!revisions) revisions = (await get(`/tasks/${taskId}`)).revisions || []; // the change page knows only its own version
    versions = await comparableVersions(taskId, revisions);
  } catch (e) { toastError(e); return; }
  if (versions.length < 2) { toast('Two versions with images, PDFs or videos are needed to compare', 'err'); return; }
  const urls = new Map(); // file id -> blob url
  const blobUrl = async (f) => {
    if (!urls.has(f.id)) urls.set(f.id, URL.createObjectURL(await fetchBlob(`${f.downloadPath}?inline=1`)));
    return urls.get(f.id);
  };
  let ri = versions.findIndex((v) => v.no === Number(focusRev));
  if (ri < 1) ri = versions.length - 1;
  const state = { left: { v: ri - 1, f: 0 }, right: { v: ri, f: 0 }, mode: 'side', pos: 50 };

  const pane = (side) => {
    const vSel = h('select.select', { 'aria-label': `${side === 'left' ? 'Older' : 'Newer'} version` });
    const fSel = h('select.select', { 'aria-label': 'File' });
    const stage = h('div.cmp-stage');
    const el = h('div.cmp-pane', h('div.cmp-pick', h('span.cmp-side', side === 'left' ? 'Before' : 'After'), vSel, fSel), stage);
    vSel.addEventListener('change', () => { state[side] = { v: Number(vSel.value), f: 0 }; paint(); });
    fSel.addEventListener('change', () => { state[side].f = Number(fSel.value); paint(); });
    return { el, vSel, fSel, stage };
  };
  const L = pane('left'); const R = pane('right');
  const sideBtn = h('button.cmp-mode', { type: 'button', 'aria-pressed': 'true', onclick: () => { state.mode = 'side'; paint(); } }, 'Side by side');
  const slideBtn = h('button.cmp-mode', { type: 'button', 'aria-pressed': 'false', onclick: () => { state.mode = 'slide'; paint(); } }, 'Slider');
  const range = h('input.cmp-range', { type: 'range', min: '0', max: '100', value: '50', 'aria-label': 'Move the line' });
  const slide = h('div.cmp-slide');
  const body = h('div.cmp', h('div.cmp-bar', h('div.cmp-modes', { role: 'group', 'aria-label': 'View' }, sideBtn, slideBtn),
    h('span.small.muted.cmp-tip', 'Pick any two versions. Slider: drag the line to see the change.')), h('div.cmp-panes', L.el, R.el), slide);

  const fileOf = (s) => versions[state[s].v].files[state[s].f] || versions[state[s].v].files[0];
  const media = (f, url) => {
    const k = kindOf(f.original_name);
    return k === 'img' ? h('img', { src: url, alt: f.original_name, draggable: 'false' })
      : k === 'pdf' ? h('iframe', { src: url, title: f.original_name })
      : h('video', { src: url, controls: true, playsinline: true });
  };
  let seq = 0;
  async function fill(p, s, my) {
    const v = versions[state[s].v];
    p.vSel.replaceChildren(...versions.map((x, i) => h('option', { value: String(i), selected: i === state[s].v }, `R${x.no}${i === versions.length - 1 ? ' (latest)' : ''}`)));
    p.fSel.replaceChildren(...v.files.map((f, i) => h('option', { value: String(i), selected: i === state[s].f }, f.original_name)));
    p.fSel.hidden = v.files.length < 2;
    p.stage.replaceChildren(h('div.center', h('div.spinner')));
    const f = fileOf(s);
    try { const url = await blobUrl(f); if (my === seq) p.stage.replaceChildren(media(f, url)); } catch (e) { p.stage.replaceChildren(h('p.small', e.message || 'Could not open the file')); }
  }
  async function paint() {
    const my = ++seq;
    const both = kindOf(fileOf('left').original_name) === 'img' && kindOf(fileOf('right').original_name) === 'img';
    if (state.mode === 'slide' && !both) state.mode = 'side';
    slideBtn.disabled = !both; slideBtn.title = both ? '' : 'The slider works with two images';
    sideBtn.setAttribute('aria-pressed', String(state.mode === 'side')); slideBtn.setAttribute('aria-pressed', String(state.mode === 'slide'));
    await Promise.all([fill(L, 'left', my), fill(R, 'right', my)]);
    if (my !== seq) return;
    body.classList.toggle('is-slide', state.mode === 'slide');
    if (state.mode === 'slide') {
      const a = await blobUrl(fileOf('left')); const b = await blobUrl(fileOf('right'));
      const top = h('img.cmp-top', { src: a, alt: `R${versions[state.left.v].no}`, draggable: 'false' });
      const line = h('div.cmp-line');
      const box = h('div.cmp-slide-box', h('img', { src: b, alt: `R${versions[state.right.v].no}`, draggable: 'false' }), top, line,
        h('span.cmp-tag.l', `R${versions[state.left.v].no}`), h('span.cmp-tag.r', `R${versions[state.right.v].no}`));
      const set = (p) => { state.pos = Math.max(0, Math.min(100, p)); top.style.clipPath = `inset(0 ${100 - state.pos}% 0 0)`; line.style.left = `${state.pos}%`; range.value = String(state.pos); };
      const fromX = (x) => { const r = box.getBoundingClientRect(); set(((x - r.left) / r.width) * 100); };
      box.addEventListener('pointerdown', (e) => { box.setPointerCapture(e.pointerId); fromX(e.clientX); });
      box.addEventListener('pointermove', (e) => { if (e.buttons) fromX(e.clientX); });
      range.oninput = () => set(Number(range.value));
      slide.replaceChildren(box, range);
      set(state.pos);
    } else slide.replaceChildren();
  }
  const m = modal({ title: 'Compare versions', wide: true, body, actions: [{ label: 'Close' }], onClose: () => { for (const u of urls.values()) URL.revokeObjectURL(u); } });
  m.el.classList.add('cmp-modal');
  paint();
}
