// New request: one short form. Pick the kind of work, write what you need, add files, send.
import { h, icon } from '../assets/js/core/dom.js';
import { get, post } from '../assets/js/core/api.js';
import { go } from '../assets/js/core/router.js';
import { session, can } from '../assets/js/core/session.js';
import { busy, toast, field, errorBox, empty } from '../assets/js/core/ui.js';
import { fileDrop, uploadFiles } from '../components/files.js';

export default async function requestNew({ el, title }) {
  title('New request');
  if (!can('work_request.create')) { el.append(empty({ icon: 'lock', title: 'Not allowed', text: 'Only marketing / PMT users can raise requests.' })); return; }

  let types; let divisions; let projectTypes;
  try {
    [types, divisions, projectTypes] = await Promise.all([get('/reference/request-types'), get('/reference/divisions'), get('/reference/project-types')]);
  } catch (e) { el.append(errorBox(e, () => location.reload())); return; }
  const divName = Object.fromEntries(divisions.items.map((d) => [d.id, d.name]));
  const ptName = Object.fromEntries(projectTypes.items.map((p) => [p.id, p.name]));
  // the divisions I may raise for (PMT grants)
  const mine = session.me.roles.filter((r) => r.role === 'PMT' || r.scope_type === 'tenant');
  const tenantWide = mine.some((r) => r.scope_type === 'tenant' || r.scope_type === 'platform');
  const myDivs = tenantWide ? divisions.items.map((d) => d.id) : [...new Set(mine.filter((r) => r.scope_type === 'division').map((r) => Number(r.scope_id)))];

  const st = { typeId: null, files: [] };
  const msg = h('div.error-box.hidden', { role: 'alert' });

  // 1. kind of work (big chips)
  const typeBox = h('div.segmented', { role: 'radiogroup', 'aria-label': 'Kind of work', style: { display: 'flex' } },
    types.items.filter((t) => t.divisionIds && t.divisionIds.length).map((t) => h('label',
      h('input', { type: 'radio', name: 'rt', value: String(t.id), onchange: () => pickType(t) }), h('span', t.name))));
  const ptSel = h('select.select', { id: 'pt' });
  const ptField = field('Project type', ptSel); ptField.classList.add('hidden');
  const hdSel = h('select.select', { id: 'hd' });
  const hdField = field('Which team should do it?', hdSel); hdField.classList.add('hidden');

  function pickType(t) {
    st.typeId = t.id;
    ptSel.replaceChildren(h('option', { value: '' }, 'Choose…'), (t.projectTypeIds || []).map((id) => h('option', { value: String(id) }, ptName[id] || `#${id}`)));
    ptField.classList.toggle('hidden', !(t.projectTypeIds || []).length);
    hdSel.replaceChildren(...t.divisionIds.map((id) => h('option', { value: String(id) }, divName[id] || `#${id}`)));
    hdField.classList.toggle('hidden', t.divisionIds.length < 2);
  }

  // 2. details
  const tTitle = h('input.input', { id: 'title', maxlength: '255', placeholder: 'e.g. Diwali campaign banner – 3 sizes' });
  const brand = h('input.input', { id: 'brand', maxlength: '150', placeholder: 'Brand name (optional)' });
  const desc = h('textarea.textarea', { id: 'desc', rows: '5', placeholder: 'What do you need? Sizes, copy, references, where it will be used…' });
  const due = h('input.input', { id: 'due', type: 'date', min: new Date().toISOString().slice(0, 10) });
  const prioBox = h('div.segmented', { role: 'radiogroup', 'aria-label': 'Priority' },
    ['low', 'medium', 'high', 'critical'].map((p) => h('label', h('input', { type: 'radio', name: 'prio', value: p, checked: p === 'medium' }), h('span', p[0].toUpperCase() + p.slice(1)))));
  const rdSel = h('select.select', { id: 'rd' }, myDivs.map((id) => h('option', { value: String(id) }, divName[id] || `#${id}`)));
  const rdField = field('Your division', rdSel); if (myDivs.length < 2) rdField.classList.add('hidden');
  const remarks = h('input.input', { id: 'remarks', maxlength: '500', placeholder: 'Anything else (optional)' });
  const drop = fileDrop((files) => { st.files.push(...files); paintFiles(); });
  const fileList = h('div.files');
  const paintFiles = () => fileList.replaceChildren(...st.files.map((f, i) => h('div.file', h('div.ico', icon('file')), h('div.nm', f.name),
    h('span.small.muted', `${Math.max(1, Math.round(f.size / 1024))} KB`),
    h('button.icon-btn', { type: 'button', 'aria-label': `Remove ${f.name}`, onclick: () => { st.files.splice(i, 1); paintFiles(); } }, icon('x')))));

  const send = h('button.btn.btn-primary.btn-lg', { type: 'submit' }, icon('send'), 'Send request');
  const draft = h('button.btn.btn-secondary.btn-lg', { type: 'button' }, 'Save as draft');

  const form = h('form.stack', { novalidate: true },
    msg,
    h('div.card.card-pad.stack',
      h('h2', '1. What kind of work?'), typeBox, h('div.form-grid', ptField, hdField)),
    h('div.card.card-pad.stack',
      h('h2', '2. Tell us what you need'),
      h('div.form-grid',
        h('div.span-2', field('Title', tTitle, { required: true })),
        h('div.span-2', field('Details', desc, { required: true, hint: 'The more you write here, the fewer questions later.' })),
        field('Brand', brand), field('Needed by', due),
        h('div.field', h('span.label', 'Priority'), prioBox), rdField,
        h('div.span-2', field('Remarks', remarks)))),
    h('div.card.card-pad.stack', h('h2', '3. Files (optional)'), drop, fileList),
    h('div.row', { style: { justifyContent: 'flex-end' } }, draft, send));

  async function submit(asDraft, btn) {
    msg.classList.add('hidden');
    const errs = [];
    if (!st.typeId) errs.push('Choose the kind of work.');
    if (!tTitle.value.trim()) errs.push('Write a title.');
    if (!desc.value.trim()) errs.push('Write the details.');
    if (!rdSel.value) errs.push('You have no division to raise requests for. Ask your admin.');
    if (errs.length) { msg.replaceChildren(icon('alert'), h('div', errs.join(' '))); msg.classList.remove('hidden'); msg.scrollIntoView({ block: 'center' }); return; }
    const stop = busy(btn);
    try {
      const body = { title: tTitle.value.trim(), description: desc.value.trim(), requestTypeId: st.typeId, requesterDivisionId: Number(rdSel.value),
        handlingDivisionId: Number(hdSel.value) || undefined, projectTypeId: Number(ptSel.value) || undefined, brand: brand.value.trim() || undefined,
        priority: (form.querySelector('input[name=prio]:checked') || {}).value, dueDate: due.value || undefined, remarks: remarks.value.trim() || undefined,
        draft: asDraft || undefined };
      const res = await post('/work-requests', body);
      if (st.files.length) await uploadFiles(`/work-requests/${res.id}/attachments`, st.files, { purpose: 'request_brief' });
      toast(asDraft ? 'Draft saved' : `Request ${res.requestNo} sent. The team is notified.`);
      go(`/work-requests/${res.id}`, { replace: true });
    } catch (e) {
      msg.replaceChildren(icon('alert'), h('div', e.message, e.details && Array.isArray(e.details) ? `: ${e.details.join(', ')}` : ''));
      msg.classList.remove('hidden'); msg.scrollIntoView({ block: 'center' });
    } finally { stop(); }
  }
  form.addEventListener('submit', (e) => { e.preventDefault(); submit(false, send); });
  draft.addEventListener('click', () => submit(true, draft));

  el.append(h('div.page-head', h('div.grow', h('h1', 'New request'), h('p', 'Three quick steps. The creative team gets it right away.'))),
    h('div', { style: { maxWidth: '860px' } }, form));
}
