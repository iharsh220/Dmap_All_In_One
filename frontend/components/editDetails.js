// Item 152 B (user 2026-12-22): "manager edit karke project details change kar sakta hai, PMT wrong information de sakti hai,
// manager ko kyon kar raha vo likhna padega". The project's manager (Creative Head, admin, a Creative Lead while covering)
// corrects what the requester gave wrong. A reason is required; the requester gets a bell + email with what changed and why;
// the change is in the audit log (before / after) and on the project's Updates.
import { h, icon } from '../assets/js/core/dom.js';
import { get, put } from '../assets/js/core/api.js';
import { modal, field, toast, PRIO_LABEL } from '../assets/js/core/ui.js';
import { searchSelect } from './workForm.js';

const PRIORITIES = ['low', 'medium', 'high', 'critical'];
const words = (t = '') => (t.trim() ? t.trim().split(/\s+/).length : 0);
const day = (v) => (v ? String(v).slice(0, 10) : '');
const brief = (wr) => { let b = wr.brief || {}; if (typeof b === 'string') { try { b = JSON.parse(b); } catch (_) { b = {}; } } return b || {}; };

export function editDetailsButton(wr, onDone) {
  if (!wr.can_manage || !wr.can_manage.edit_details) return null;
  return h('button.btn.btn-sm.btn-secondary', { type: 'button', title: 'Correct details the requester gave wrong', onclick: () => editDetails(wr, onDone) }, icon('edit'), 'Edit details');
}

async function editDetails(wr, onDone) {
  const [types, projectTypes, options] = await Promise.all([get('/reference/request-types'), get('/reference/project-types'), get('/reference/brief-options')]);
  const pt = Object.fromEntries(projectTypes.items.map((p) => [p.id, p]));
  // the project stays with its vertical: only the kinds of work this vertical does (else "Send to sister vertical")
  const work = types.items.filter((t) => (t.divisionIds || []).map(Number).includes(Number(wr.handling_division_id)) || Number(t.id) === Number(wr.request_type_id));
  const b0 = brief(wr);

  const name = h('input.input', { maxlength: '255', value: wr.title || '' });
  const brand = h('input.input', { maxlength: '50', value: wr.brand || '' });
  const desc = h('textarea.textarea', { rows: '4' }); desc.value = wr.description || '';
  const wc = h('div.small.muted');
  const paintWords = () => { wc.textContent = `${words(desc.value)} words`; };
  desc.addEventListener('input', paintWords); paintWords();
  const workSel = searchSelect(work.map((t) => ({ value: t.id, label: t.name, desc: t.description || '' })), { id: 'ed-work', value: wr.request_type_id, placeholder: 'Choose or type the type of work', label: 'Type of work' });
  const projSel = searchSelect([], { id: 'ed-proj', placeholder: 'Choose or type the type of project', label: 'Type of project' });
  const fillProjects = (keep) => {
    const t = work.find((x) => String(x.id) === String(workSel.value()));
    const ids = t ? t.projectTypeIds || [] : [];
    projSel.setOptions(ids.map((id) => ({ value: id, label: (pt[id] && pt[id].name) || `#${id}`, desc: (pt[id] && pt[id].description) || '' })), keep && ids.includes(Number(keep)) ? keep : '');
    projSel.setDisabled(!ids.length);
    projSel.setPlaceholder(t ? (ids.length ? 'Choose or type the type of project' : 'Not needed for this work') : 'Choose the type of work first');
  };
  workSel.onChange(() => fillProjects()); fillProjects(wr.project_type_id);
  const checks = (group, chosen = []) => h('div.check-grid', { role: 'group' }, (options[group] || []).map((label) => h('label.check',
    h('input', { type: 'checkbox', value: label, checked: chosen.includes(label) }), h('span.box', icon('check')), h('span', label))));
  const devices = checks('output_devices', b0.output_devices || []);
  const audience = checks('target_audience', b0.target_audience || []);
  const picked = (box) => [...box.querySelectorAll('input:checked')].map((x) => x.value);
  const prio = h('select.select', PRIORITIES.map((p) => h('option', { value: p, selected: p === (wr.priority || 'medium') }, PRIO_LABEL[p] || p)));
  const goLive = h('input.input', { type: 'date', 'data-work': true, value: day(wr.execution_date) }); // item 169
  const reason = h('textarea.textarea', { rows: '3', maxlength: '500', placeholder: 'For example: the brand name was wrong, the requester asked for a video but needs a leaflet…' });

  modal({ title: 'Correct the project details', wide: true,
    body: h('div.stack',
      h('div.info-box', icon('info'), h('div', 'Change only what the requester gave wrong. The requester gets a message with each change and your reason. Everything is kept in the logs.')),
      h('div.form-grid',
        h('div.span-2', field('Project name', name, { required: true })),
        h('div.span-2', field('Description', desc, { required: true }), wc),
        field('Brand', brand),
        field('Urgency', prio),
        h('div.span-2', h('div.field', h('label', { for: 'ed-work', class: 'req' }, 'Type of work'), workSel.el)),
        h('div.span-2', h('div.field', h('label', { for: 'ed-proj' }, 'Type of project'), projSel.el)),
        field('Go live date', goLive),
        h('div'),
        h('div.span-2.field', h('span.label', 'Where will it be used?'), devices),
        h('div.span-2.field', h('span.label', 'Who is it for?'), audience),
        h('div.span-2', field('Why do you change it? (the requester reads this)', reason, { required: true })))),
    actions: [{ label: 'Cancel' }, { label: 'Save and tell the requester', kind: 'primary', onClick: async () => {
      if (!name.value.trim()) { toast('Write the project name', 'err'); name.focus(); return false; }
      if (!desc.value.trim()) { toast('Write the description', 'err'); desc.focus(); return false; }
      if (!workSel.value()) { toast('Choose the type of work', 'err'); return false; }
      if (!projSel.disabled() && !projSel.value()) { toast('Choose the type of project', 'err'); return false; }
      if (!reason.value.trim()) { reason.setAttribute('aria-invalid', 'true'); reason.focus(); toast('Write why you change it', 'err'); return false; }
      // only what changed goes to the server
      const body = {};
      if (name.value.trim() !== (wr.title || '')) body.title = name.value.trim();
      if (desc.value !== (wr.description || '')) body.description = desc.value;
      if (brand.value.trim() !== (wr.brand || '')) body.brand = brand.value.trim();
      if (prio.value !== (wr.priority || 'medium')) body.priority = prio.value;
      if (String(workSel.value()) !== String(wr.request_type_id)) body.requestTypeId = Number(workSel.value());
      if (String(projSel.value() || '') !== String(wr.project_type_id || '')) body.projectTypeId = Number(projSel.value()) || null;
      if (goLive.value && goLive.value !== day(wr.execution_date)) body.executionDate = goLive.value;
      const nb = { ...b0, output_devices: picked(devices), target_audience: picked(audience) };
      if (JSON.stringify([...(nb.output_devices || [])].sort()) !== JSON.stringify([...(b0.output_devices || [])].sort())
        || JSON.stringify([...(nb.target_audience || [])].sort()) !== JSON.stringify([...(b0.target_audience || [])].sort())) body.brief = nb;
      if (!Object.keys(body).length) { toast('Nothing is changed', 'info'); return false; }
      const res = await put(`/work-requests/${wr.id}/details`, { ...body, reason: reason.value.trim(), rowVersion: wr.row_version });
      toast(res.changed && res.changed.length ? 'Saved. The requester is told what changed and why.' : 'Nothing is changed');
      if (onDone) await onDone();
      return true;
    } }] });
}
