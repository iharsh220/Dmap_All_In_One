// Item 87 (user 2026-12-15): brand asset library. Logos, fonts, guidelines per brand in one place.
// /brands = every brand (of my projects + every brand that has files), search; /brands/<name> = the files of one brand,
// grouped (Logos, Fonts, Guidelines, Templates, Images, Other). PMT + managers add files; everyone who sees files can
// preview / download. These files never expire (they are not project files).
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get, api, del, fetchBlob, download } from '../assets/js/core/api.js';
import { href, go } from '../assets/js/core/router.js';
import { modal, field, toast, toastError, errorBox, skeletonRows, empty, confirmBox, fmtDate, debounce } from '../assets/js/core/ui.js';
import { fileDrop, uploadFiles } from '../components/files.js';
import { canPreview, openPreview } from '../components/preview.js';

const CAT = { logo: 'Logos', font: 'Fonts', guideline: 'Guidelines', template: 'Templates', image: 'Images', other: 'Other files' };
const CAT_ONE = { logo: 'Logo', font: 'Font', guideline: 'Guideline', template: 'Template', image: 'Image', other: 'Other' };
const CAT_ICON = { logo: 'star', font: 'file', guideline: 'file', template: 'copy', image: 'eye', other: 'folder' };
const IMG = /\.(png|jpe?g|gif|webp)$/i;
const size = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const brandHref = (b) => `/brands/${encodeURIComponent(String(b).trim())}`;

// add files: brand (fixed on a brand page), kind, title (one file), note, the files
function addDialog({ brand, brands = [], done }) {
  const brandIn = h('input.input', { value: brand || '', maxlength: 100, list: 'brand-list', placeholder: 'e.g. Acme Pharma', required: true });
  const list = h('datalist', { id: 'brand-list' }, brands.map((b) => h('option', { value: b })));
  const cat = h('select.select', Object.entries(CAT_ONE).map(([v, l]) => h('option', { value: v }, l)));
  const title = h('input.input', { maxlength: 150, placeholder: 'Optional: the file name is used when empty' });
  const note = h('textarea', { rows: 2, maxlength: 500, placeholder: 'Optional: e.g. use on white backgrounds only' });
  let picked = [];
  const pickedEl = h('div.small.muted', 'No file chosen yet.');
  const drop = fileDrop((fs) => { picked = fs; pickedEl.textContent = fs.map((f) => f.name).join(', '); title.disabled = fs.length > 1;
    if (fs.length > 1) title.value = ''; });
  modal({ title: 'Add to the brand library', wide: true,
    body: h('div.stack', { style: { gap: '12px' } }, list,
      brand ? null : field('Brand', brandIn, { required: true, hint: 'Same name as on the projects' }),
      h('div.bl-form-row', field('Kind of file', cat), field('Title', title)),
      field('Note', note), drop, pickedEl),
    actions: [{ label: 'Cancel' }, { label: 'Add files', kind: 'primary', onClick: async () => {
      const b = (brand || brandIn.value).trim();
      if (!b) { toast('Write the brand name', 'err'); brandIn.focus(); return false; }
      if (!picked.length) { toast('Choose at least one file', 'err'); return false; }
      const fields = { brand: b, category: cat.value, description: note.value.trim() || undefined, title: picked.length === 1 ? (title.value.trim() || undefined) : undefined };
      const ok = await uploadFiles('/brands/assets', picked, fields);
      if (!ok.length) return false;
      done(b);
      return true;
    } }] });
}

function editDialog(a, done) {
  const title = h('input.input', { value: a.title, maxlength: 150 });
  const cat = h('select.select', Object.entries(CAT_ONE).map(([v, l]) => h('option', { value: v, selected: v === a.category }, l)));
  const note = h('textarea', { rows: 2, maxlength: 500 }, a.description || '');
  modal({ title: 'Change file details', body: h('div.stack', { style: { gap: '12px' } }, field('Title', title, { required: true }), field('Kind of file', cat), field('Note', note)),
    actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', onClick: async () => {
      if (!title.value.trim()) { toast('The title is needed', 'err'); return false; }
      await api(`/brand-assets/${a.public_id}`, { method: 'PATCH', body: { title: title.value.trim(), category: cat.value, description: note.value.trim() } });
      toast('Saved'); done(); return true;
    } }] });
}

// ------------------------------------------------------------------ all brands
async function allBrands(el, title) {
  title('Brand library');
  let data = { items: [], canUpload: false };
  const q = h('input.input', { type: 'search', placeholder: 'Search a brand…', 'aria-label': 'Search a brand' });
  const addBtn = h('button.btn.btn-primary', { type: 'button', hidden: true,
    onclick: () => addDialog({ brands: data.items.map((b) => b.brand), done: (b) => go(brandHref(b)) }) }, icon('plus'), 'Add files');
  const box = h('div', skeletonRows(4));
  el.append(h('div.page-head', h('div.grow', h('h1', 'Brand library'), h('p', 'Logos, fonts and guidelines of every brand in one place. These files never expire.')), addBtn),
    h('div.toolbar', h('div.input-icon.search', icon('search'), q)), box);
  async function load() {
    try { data = await get('/brands', { q: q.value.trim() }); } catch (e) { box.replaceChildren(errorBox(e, load)); return; }
    addBtn.hidden = !data.canUpload;
    if (!data.items.length) {
      box.replaceChildren(empty({ icon: 'folder', title: q.value.trim() ? 'No brand matches the search' : 'No brands yet',
        text: data.canUpload ? 'Brands come from the projects. Add a logo or guideline with "Add files".' : 'Brands come from the projects.' }));
      return;
    }
    const withFiles = data.items.filter((b) => b.assets).length;
    box.replaceChildren(h('p.small.muted', `${data.items.length} brand${data.items.length === 1 ? '' : 's'} · ${withFiles} with files`),
      h('div.bl-grid', data.items.map((b) => h('a.bl-brand', { href: href(brandHref(b.brand)) },
        h('div.bl-ico', icon('folder')),
        h('div.bl-txt', h('b', b.brand), h('span.small.light', [b.assets ? `${b.assets} file${b.assets === 1 ? '' : 's'}` : 'No files yet',
          b.projects ? `${b.projects} project${b.projects === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ')))))));
  }
  q.addEventListener('input', debounce(load, 250));
  await load();
}

// ------------------------------------------------------------------ one brand
async function oneBrand(el, title, brand) {
  title(brand);
  const box = h('div', skeletonRows(4));
  const addBtn = h('button.btn.btn-primary', { type: 'button', hidden: true, onclick: () => addDialog({ brand, done: () => load() }) }, icon('plus'), 'Add files');
  const head = h('h1', brand);
  el.append(h('a.small.back-link', { href: href('/brands') }, icon('chevronLeft'), ' All brands'),
    h('div.page-head', h('div.grow', head, h('p', 'Logos, fonts and guidelines of this brand. Open to preview, or download.')), addBtn), box);
  let thumbs = [];
  const freeThumbs = () => { thumbs.forEach((u) => URL.revokeObjectURL(u)); thumbs = []; };

  function card(a, reload) {
    const thumb = h('div.bl-thumb', icon(CAT_ICON[a.category] || 'file'));
    if (IMG.test(a.original_name) && a.size_bytes < 5 * 1048576) {
      fetchBlob(`${a.downloadPath}?inline=1`).then((b) => { const u = URL.createObjectURL(b); thumbs.push(u); thumb.replaceChildren(h('img', { src: u, alt: '' })); }).catch(() => {});
    }
    const pv = canPreview(a.original_name);
    const file = { original_name: a.original_name, downloadPath: a.downloadPath };
    return h('div.bl-card',
      pv ? h('button.bl-thumb-btn', { type: 'button', 'aria-label': `Preview ${a.title}`, onclick: () => openPreview(file, { pins: false }) }, thumb) : thumb,
      h('div.bl-body',
        h('b.bl-title', a.title),
        a.description ? h('p.small', a.description) : null,
        h('div.small.light', `${a.original_name} · ${size(a.size_bytes)} · ${a.uploaded_by_name || ''} · ${fmtDate(a.uploaded_at)}`)),
      h('div.bl-actions',
        pv ? h('button.icon-btn', { type: 'button', title: 'Preview', 'aria-label': `Preview ${a.title}`, onclick: () => openPreview(file, { pins: false }) }, icon('eye')) : null,
        h('button.icon-btn', { type: 'button', title: 'Download', 'aria-label': `Download ${a.title}`, onclick: async () => {
          try { await download(a.downloadPath, a.original_name); } catch (e) { toastError(e); } } }, icon('download')),
        a.canEdit ? h('button.icon-btn', { type: 'button', title: 'Change details', 'aria-label': `Change ${a.title}`, onclick: () => editDialog(a, reload) }, icon('edit')) : null,
        a.canEdit ? h('button.icon-btn', { type: 'button', title: 'Remove', 'aria-label': `Remove ${a.title}`, onclick: async () => {
          if (!(await confirmBox('Remove this file?', `"${a.title}" leaves the ${brand} library.`, { okLabel: 'Remove', kind: 'danger' }))) return;
          try { await del(`/brand-assets/${a.public_id}`, { body: {} }); toast('File removed'); reload(); } catch (e) { toastError(e); }
        } }, icon('trash')) : null));
  }

  async function load() {
    let data;
    try { data = await get('/brands/assets', { brand }); } catch (e) { box.replaceChildren(errorBox(e, load)); return; }
    freeThumbs();
    head.textContent = data.brand; title(data.brand);
    addBtn.hidden = !data.canUpload;
    if (!data.items.length) {
      box.replaceChildren(empty({ icon: 'folder', title: 'No files for this brand yet',
        text: data.canUpload ? 'Add the logo, fonts or the brand guideline with "Add files".' : 'Ask the requester or the manager to add the logo and guidelines.' }));
      return;
    }
    clear(box);
    for (const c of Object.keys(CAT)) {
      const items = data.items.filter((a) => a.category === c);
      if (!items.length) continue;
      box.append(h('section.bl-section', h('h2.bl-h', CAT[c], h('span.small.light', ` ${items.length}`)), h('div.bl-files', items.map((a) => card(a, load)))));
    }
  }
  await load();
}

export default async function brands({ el, params, title }) {
  if (params && params.brand) return oneBrand(el, title, String(params.brand).trim());
  return allBrands(el, title);
}
