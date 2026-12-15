// Item 84 (user 2026-12-15): comments pinned on an image. Shown inside the image preview:
// the image with numbered pins on the left, the list of pin comments on the right (under the image on a phone).
// "Add a pin" -> click on the image -> write the comment -> Save. Pins can be marked done, opened again,
// and removed by the person who added them. x / y are % of the image, so the pins fit any screen size.
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get, post, del } from '../assets/js/core/api.js';
import { toast, toastError, ago, fmtDateTime } from '../assets/js/core/ui.js';

export function annotateView(file, url) {
  const img = h('img', { src: url, alt: file.original_name, draggable: 'false' });
  const layer = h('div.ann-stage', img);
  const listEl = h('div.ann-list');
  const head = h('div.ann-head');
  const formBox = h('div');
  const side = h('aside.ann-side', { 'aria-label': 'Comments on the image' }, head, formBox, listEl);
  const root = h('div.ann-wrap', h('div.ann-canvas', layer), side);
  let data = { items: [], canAdd: false, canInternal: false };
  let adding = false; let draft = null; let showDone = true; let active = null;

  const base = `/attachments/${file.public_id}/annotations`;
  async function load() {
    try { data = await get(base); } catch (e) { clear(listEl).append(h('p.small.muted', e.message || 'Could not load the pins.')); return; }
    paint();
  }

  function setAdding(on) {
    adding = on; draft = null;
    root.classList.toggle('adding', on);
    paint();
  }

  function pinBtn(p) {
    const b = h('button.ann-pin', { type: 'button', class: [p.resolved ? 'done' : '', p.visibility === 'internal' ? 'internal' : '', active === p.publicId ? 'active' : ''].join(' '),
      style: { left: `${p.x}%`, top: `${p.y}%` }, 'aria-label': `Pin ${p.pinNo}: ${p.body}`, title: p.body,
      onclick: (e) => { e.stopPropagation(); focusPin(p.publicId, true); } }, String(p.pinNo));
    return b;
  }

  function focusPin(id, scroll) {
    active = id; paint();
    const row = listEl.querySelector(`[data-pin="${id}"]`);
    if (row && scroll) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  async function act(fn, okMsg) {
    try { await fn(); if (okMsg) toast(okMsg); await load(); } catch (e) { toastError(e); }
  }

  function row(p) {
    const done = p.resolved;
    return h('div.ann-item', { 'data-pin': p.publicId, class: [done ? 'done' : '', active === p.publicId ? 'active' : ''].join(' '),
      onclick: () => focusPin(p.publicId, false) },
    h('span.ann-no', { class: done ? 'done' : '' }, String(p.pinNo)),
    h('div.ann-text',
      h('div.ann-body', p.body),
      h('div.small.light', `${p.author.name || ''} · `, h('span', { title: fmtDateTime(p.createdAt) }, ago(p.createdAt)),
        p.visibility === 'internal' ? h('span.mchip.c-violet', { style: { marginLeft: '6px' } }, 'Creative team only') : null,
        done ? h('span.mchip.c-green', { style: { marginLeft: '6px' } }, 'Done') : null),
      h('div.ann-actions',
        data.canAdd ? h('button.btn.btn-ghost.btn-sm', { type: 'button', onclick: (e) => { e.stopPropagation();
          act(() => post(`/annotations/${p.publicId}/${done ? 'reopen' : 'resolve'}`, {}), done ? 'Opened again' : 'Marked done'); } },
        icon(done ? 'refresh' : 'check'), done ? 'Open again' : 'Mark done') : null,
        p.canDelete ? h('button.btn.btn-ghost.btn-sm.danger-text', { type: 'button', onclick: (e) => { e.stopPropagation();
          act(() => del(`/annotations/${p.publicId}`), 'Pin removed'); } }, icon('trash'), 'Remove') : null)));
  }

  function paint() {
    // pins on the image
    [...layer.querySelectorAll('.ann-pin')].forEach((x) => x.remove());
    const shown = data.items.filter((p) => showDone || !p.resolved);
    shown.forEach((p) => layer.append(pinBtn(p)));
    if (draft) layer.append(h('span.ann-pin.draft', { style: { left: `${draft.x}%`, top: `${draft.y}%` }, 'aria-hidden': 'true' }, '+'));

    // head: count + add + show done
    const open = data.items.filter((p) => !p.resolved).length;
    const doneN = data.items.length - open;
    clear(head).append(
      h('div.ann-title', icon('message'), h('strong', 'Comments on the image'), h('span.small.light', ` ${open} open${doneN ? ` · ${doneN} done` : ''}`)),
      h('div.ann-tools',
        data.canAdd ? h('button.btn.btn-sm', { type: 'button', class: adding ? 'btn-secondary' : 'btn-primary', onclick: () => setAdding(!adding) },
          icon(adding ? 'x' : 'plus'), adding ? 'Stop adding' : 'Add a pin') : null,
        doneN ? h('label.small.ann-check', h('input', { type: 'checkbox', checked: showDone, onchange: (e) => { showDone = e.target.checked; paint(); } }), ' Show done') : null));

    // the comment form for a new pin
    clear(formBox);
    if (adding && !draft) formBox.append(h('p.ann-hint', icon('pin'), 'Click on the image where your comment belongs.'));
    if (draft) {
      const ta = h('textarea', { rows: 3, maxlength: 1000, placeholder: 'e.g. Make the logo bigger', 'aria-label': 'Comment for this pin' });
      const internal = data.canInternal ? h('input', { type: 'checkbox' }) : null;
      const save = h('button.btn.btn-primary.btn-sm', { type: 'button' }, 'Save pin');
      save.addEventListener('click', async () => {
        if (!ta.value.trim()) { ta.focus(); return toast('Write the comment first', 'err'); }
        save.disabled = true;
        try {
          await post(base, { x: draft.x, y: draft.y, body: ta.value.trim(), ...(internal && internal.checked ? { visibility: 'internal' } : {}) });
          toast('Pin added'); adding = false; draft = null; root.classList.remove('adding'); await load();
        } catch (e) { toastError(e); save.disabled = false; }
      });
      formBox.append(h('div.ann-form', ta,
        internal ? h('label.small.ann-check', internal, ' Only the creative team sees it') : null,
        h('div.ann-form-btns', h('button.btn.btn-secondary.btn-sm', { type: 'button', onclick: () => { draft = null; paint(); } }, 'Cancel'), save)));
      setTimeout(() => ta.focus(), 20);
    }

    // the list
    clear(listEl);
    if (!shown.length) listEl.append(h('p.small.muted.ann-empty', data.items.length ? 'Every pin is done.' : data.canAdd ? 'No pins yet. Use "Add a pin" and click on the image.' : 'No pins on this image.'));
    shown.forEach((p) => listEl.append(row(p)));
  }

  layer.addEventListener('click', (e) => {
    if (!adding || e.target.closest('.ann-pin')) return;
    const r = img.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const x = Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100));
    const y = Math.min(100, Math.max(0, ((e.clientY - r.top) / r.height) * 100));
    draft = { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
    paint();
  });

  paint();
  load();
  return root;
}
