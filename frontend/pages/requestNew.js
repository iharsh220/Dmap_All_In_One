// New work request: same fields, order and rules as the legacy PMT form (JobRequestv02_singleform),
// in the new design. The same page edits a request that is not accepted yet (/work-requests/:id/edit),
// e.g. after the manager sent it back ("deferred"): save + send again in one go.
//
// Order: project name -> description (10-100 words) -> brand (max 50) -> type of work ->
// type of project (depends on the type of work) -> where published (checkboxes) -> target audience
// (checkboxes) -> files (max 10) -> how planned (4 options) -> needed by (auto from how planned) -> Submit (confirm) / Cancel (confirm).
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get, post, put, del } from '../assets/js/core/api.js';
import { go, href, showPublicId, query } from '../assets/js/core/router.js';
import { session, can } from '../assets/js/core/session.js';
import { busy, toast, toastError, field, errorBox, empty, confirmBox, modal, fmtDate } from '../assets/js/core/ui.js';
import { fileDrop, uploadFiles } from '../components/files.js';

export const PRIORITY = [
  { value: 'low', label: 'Visionary Request', text: 'Planned well in advance with clear intent.', tone: 'ok' },
  { value: 'medium', label: 'Well-timed Request', text: 'Submitted with adequate notice for smooth delivery.', tone: 'ok' },
  { value: 'high', label: 'Rushed Request', text: 'Requires urgent turnaround.', tone: 'warn', tag: 'Manager will be notified' },
  { value: 'critical', label: 'Delayed Request', text: 'Submitted late, affecting timelines.', tone: 'bad', tag: 'DH will be notified' },
];
const MAX_FILES = 10;
const MIN_WORDS = 10; const MAX_WORDS = 100; const MAX_BRAND = 50;
const words = (t = '') => (t.trim() ? t.trim().split(/\s+/).length : 0);

export default async function requestNew({ el, params = {}, title }) {
  const editing = Boolean(params.id);
  title(editing ? 'Edit request' : 'New Work Request');
  if (!can('work_request.create')) { el.append(empty({ icon: 'lock', title: 'Not allowed', text: 'Only marketing / PMT users can raise requests.' })); return; }

  let types; let divisions; let projectTypes; let options; let leads; let wr = null; let oldFiles = [];
  let src = null; // item 86: "Repeat" an old project (/work-requests/new?repeat=<uuid>)
  const repeatId = !editing ? query().get('repeat') : null;
  try {
    [types, divisions, projectTypes, options, leads] = await Promise.all([get('/reference/request-types'), get('/reference/divisions'),
      get('/reference/project-types'), get('/reference/brief-options'), get('/reference/lead-times')]);
    if (editing) {
      wr = await get(`/work-requests/${encodeURIComponent(params.id)}`);
      showPublicId('/work-requests', params.id, wr.public_id, '/edit'); // the URL shows the UUID
      if (!wr.can_edit) { el.append(empty({ icon: 'lock', title: 'Cannot edit', text: 'Only the person who raised it can edit, and only before a manager accepts it.' })); return; }
      oldFiles = (await get(`/work-requests/${wr.id}/attachments`)).items || [];
    }
    if (repeatId) src = await get(`/work-requests/${encodeURIComponent(repeatId)}`);
  } catch (e) { el.append(errorBox(e, () => location.reload())); return; }

  const divName = Object.fromEntries(divisions.items.map((d) => [d.id, d.name]));
  const pt = Object.fromEntries(projectTypes.items.map((p) => [p.id, p]));
  const usable = types.items.filter((t) => t.divisionIds && t.divisionIds.length);
  // the divisions I may raise for (PMT grants)
  const mine = session.me.roles.filter((r) => r.role === 'PMT' || r.scope_type === 'tenant');
  const tenantWide = mine.some((r) => r.scope_type === 'tenant' || r.scope_type === 'platform');
  const myDivs = tenantWide ? divisions.items.map((d) => d.id) : [...new Set(mine.filter((r) => r.scope_type === 'division').map((r) => Number(r.scope_id)))];

  const pre = wr || src; // what fills the form: the request being edited, or the old project being repeated
  const brief = (pre && pre.brief) || {};
  const st = { files: [], keep: new Set(oldFiles.map((f) => f.public_id)) };

  // ---- fields (legacy labels) ------------------------------------------------
  const name = h('input.input', { id: 'title', maxlength: '255', placeholder: 'E.g., Q4 Campaign Creatives, Product Launch…', value: pre ? pre.title : '' });
  const desc = h('textarea.textarea', { id: 'desc', rows: '4', placeholder: 'Describe the project requirements, objectives and details that can help the team understand your needs better.' });
  desc.value = pre ? pre.description || '' : '';
  const wc = h('div.wordcount');
  const paintWords = () => {
    const n = words(desc.value);
    const bad = n < MIN_WORDS || n > MAX_WORDS;
    wc.replaceChildren(h('span', { class: bad ? 'bad' : 'good' }, n < MIN_WORDS ? `Minimum ${MIN_WORDS} words required` : n > MAX_WORDS ? `Maximum ${MAX_WORDS} words allowed` : 'Looks good'),
      h('span', `${n} / ${MAX_WORDS} words`));
    desc.classList.toggle('invalid', bad && desc.value.length > 0);
  };
  desc.addEventListener('input', () => { paintWords(); check(); });
  paintWords();
  const brand = h('input.input', { id: 'brand', maxlength: String(MAX_BRAND), placeholder: 'Enter your brand name', value: pre ? pre.brand || '' : '' });

  const workSel = h('select.select', { id: 'worktype' }, h('option', { value: '' }, 'Select request type'),
    usable.map((t) => h('option', { value: String(t.id) }, t.name)));
  const workHint = h('div.small.muted.hint-line');
  const projSel = h('select.select', { id: 'projtype', disabled: true }, h('option', { value: '' }, 'Select project type'));
  const projHint = h('div.small.muted.hint-line');
  const teamSel = h('select.select', { id: 'team' });
  const teamField = field('Which team should do it?', teamSel); teamField.classList.add('hidden');

  function fillProjects(keep) {
    const t = usable.find((x) => String(x.id) === workSel.value);
    workHint.textContent = t && t.description ? t.description : '';
    const ids = t ? t.projectTypeIds || [] : [];
    projSel.replaceChildren(h('option', { value: '' }, t ? (ids.length ? 'Select project type' : 'No project type needed') : 'Choose the type of work first'),
      ...ids.map((id) => h('option', { value: String(id) }, (pt[id] && pt[id].name) || `#${id}`)));
    projSel.disabled = !ids.length;
    if (keep && ids.includes(Number(keep))) projSel.value = String(keep);
    projHint.textContent = '';
    teamSel.replaceChildren(...(t ? t.divisionIds : []).map((id) => h('option', { value: String(id) }, divName[id] || `#${id}`)));
    teamField.classList.toggle('hidden', !t || t.divisionIds.length < 2 || editing);
  }
  workSel.addEventListener('change', () => { fillProjects(); check(); });
  projSel.addEventListener('change', () => { const p = pt[projSel.value]; projHint.textContent = p && p.description ? p.description : ''; check(); });
  if (pre && usable.some((x) => Number(x.id) === Number(pre.request_type_id))) {
    workSel.value = String(pre.request_type_id); fillProjects(pre.project_type_id);
    if (src && src.handling_division_id && [...teamSel.options].some((o) => Number(o.value) === Number(src.handling_division_id))) teamSel.value = String(src.handling_division_id);
  } else fillProjects();

  const checks = (group, chosen = []) => {
    const box = h('div.check-grid', { role: 'group' });
    for (const label of options[group] || []) {
      const cb = h('input', { type: 'checkbox', value: label, checked: chosen.includes(label), onchange: check });
      box.append(h('label.check', cb, h('span.box', icon('check')), h('span', label)));
    }
    if (!(options[group] || []).length) box.append(h('p.small.muted', 'No options set up yet. Ask your admin.'));
    return box;
  };
  const devices = checks('output_devices', brief.output_devices || []);
  const audience = checks('target_audience', brief.target_audience || []);
  const picked = (box) => [...box.querySelectorAll('input:checked')].map((x) => x.value);

  // files: kept old ones (edit) + new ones
  const fileList = h('div.files');
  const paintFiles = () => {
    const rows = [];
    for (const f of oldFiles.filter((x) => st.keep.has(x.public_id))) {
      rows.push(fileRow(f.original_name, Number(f.size_bytes || 0), () => { st.keep.delete(f.public_id); paintFiles(); check(); }));
    }
    st.files.forEach((f, i) => rows.push(fileRow(f.name, f.size, () => { st.files.splice(i, 1); paintFiles(); check(); })));
    fileList.replaceChildren(...rows);
  };
  const fileCount = () => st.keep.size + st.files.length;
  const drop = fileDrop((files) => {
    if (fileCount() + files.length > MAX_FILES) { toast(`You can upload a maximum of ${MAX_FILES} files.`, 'err'); return; }
    st.files.push(...files); paintFiles();
  }, { label: 'Browse files or drop them here' });
  drop.querySelector('.small').textContent = `Accepted formats: Images, PDFs, Documents, Presentations · Max ${MAX_FILES} files`;
  paintFiles();

  const lead = Object.fromEntries((leads.items || []).map((x) => [x.priority, x]));
  let prioValue = wr ? wr.priority : '';
  const prioBox = h('div.prio-cards', { role: 'radiogroup', 'aria-label': 'How planned is your request?' },
    PRIORITY.map((p) => {
      const r = h('input', { type: 'radio', name: 'prio', value: p.value, checked: p.value === prioValue, onchange: () => { prioValue = p.value; setDue(true); check(); } });
      const lt = lead[p.value];
      return h('label.prio-card', { class: `tone-${p.tone}` }, r,
        h('span.pc-dot'), h('span.pc-body', h('b', p.label), h('span.small.muted', p.text),
          lt ? h('span.pc-days', icon('calendar'), ` ${lt.days} working days · from ${fmtDate(lt.earliest)}`) : null,
          p.tag ? h('span.pc-tag', p.tag) : null));
    }));

  // user 2026-12-08: "how planned" fills the needed-by date (7 / 5 / 3 / 2 working days, Sat + Sun skipped);
  // a later date may be picked, never an earlier one (the API checks it too)
  const due = h('input.input', { type: 'date', id: 'due', disabled: !prioValue });
  const dueHint = h('div.small.muted.due-hint');
  const oldDue = wr && wr.due_date ? String(wr.due_date).slice(0, 10) : '';
  function setDue(fromPick) {
    const lt = lead[prioValue];
    if (!lt) { dueHint.textContent = 'Choose how planned your request is first.'; return; }
    due.disabled = false;
    due.min = lt.earliest;
    if (fromPick || !due.value || due.value < lt.earliest) due.value = !fromPick && oldDue && oldDue >= lt.earliest ? oldDue : lt.earliest;
    dueHint.replaceChildren(h('b', `Earliest: ${fmtDate(lt.earliest)}`), ` (${lt.days} working days, Saturday and Sunday not counted). You can pick a later date, not an earlier one. `,
      h('span.due-note', icon('info'), ` ${leads.note}`));
  }
  due.addEventListener('change', () => {
    const lt = lead[prioValue];
    if (lt && due.value && due.value < lt.earliest) { toast(`The earliest date for this request is ${fmtDate(lt.earliest)}`, 'err'); due.value = lt.earliest; }
    if (!due.value && lt) due.value = lt.earliest;
  });
  if (prioValue) { due.value = oldDue; setDue(false); } else setDue(false);

  const rdSel = h('select.select', { id: 'rd' }, myDivs.map((id) => h('option', { value: String(id) }, divName[id] || `#${id}`)));
  const rdField = field('Your division', rdSel); if (myDivs.length < 2 || editing) rdField.classList.add('hidden');
  if (src && myDivs.includes(Number(src.requester_division_id))) rdSel.value = String(src.requester_division_id);

  const msg = h('div.error-box.hidden', { role: 'alert' });
  const submit = h('button.btn.btn-primary.btn-lg', { type: 'submit', disabled: true }, icon('send'), editing && wr.status === 'DEFERRED' ? 'Save & send again' : editing ? 'Save changes' : 'Submit');
  const cancel = h('button.btn.btn-secondary.btn-lg', { type: 'button' }, 'Cancel');
  const missing = h('div.small.muted', { style: { flex: '1' } });

  // Submit stays disabled until everything the legacy form required is there
  function problems() {
    const p = [];
    if (!name.value.trim()) p.push('project name');
    const n = words(desc.value); if (n < MIN_WORDS || n > MAX_WORDS) p.push(`description (${MIN_WORDS}-${MAX_WORDS} words)`);
    if (!brand.value.trim()) p.push('brand');
    if (!workSel.value) p.push('type of work');
    if (!projSel.disabled && !projSel.value) p.push('type of project');
    if (!picked(devices).length) p.push('where to publish');
    if (!picked(audience).length) p.push('target audience');
    if (!prioValue) p.push('how planned');
    if (prioValue && !due.value) p.push('needed by date');
    if (!editing && !rdSel.value) p.push('your division (ask your admin)');
    return p;
  }
  function check() {
    const p = problems();
    submit.disabled = p.length > 0;
    missing.textContent = p.length ? `Still needed: ${p.join(', ')}.` : 'All set.';
  }
  [name, brand].forEach((x) => x.addEventListener('input', check));

  const form = h('form.stack.req-form', { novalidate: true },
    editing && wr.deferral ? h('div.warn-box', icon('undo'), h('div', h('b', `Sent back by ${wr.deferral.deferred_by_name || 'the manager'}: `),
      { insufficient_details: 'more details needed', incorrect_request_type: 'wrong type of work', other: 'see the note' }[wr.deferral.reason] || '',
      wr.deferral.message ? h('div', { style: { marginTop: '4px' } }, `“${wr.deferral.message}”`) : null)) : null,
    msg,
    h('div.card.card-pad.stack',
      field('Give your project a clear name', name, { required: true }),
      h('div', field(`Tell us about your project (minimum ${MIN_WORDS} words)`, desc, { required: true }), wc),
      field(`Which brand is this for? (Max ${MAX_BRAND} Characters)`, brand, { required: true }),
      h('div.form-grid',
        h('div', field('What type of work do you need?', workSel, { required: true }), workHint),
        h('div', field('What type of project do you need?', projSel, { required: true }), projHint),
        teamField, rdField),
      h('div.field', h('span.label.req', 'Where do you need this published?'), devices),
      h('div.field', h('span.label.req', 'Whom are you targeting?'), audience),
      h('div.field', h('span.label', 'Upload briefs, references, designs or inspirations'), drop, fileList),
      h('div.field', h('span.label.req', 'How planned is your request?'), prioBox),
      h('div.field.due-field', field('Needed by', due, { required: true }), dueHint)),
    h('div.row.form-foot', missing, cancel, submit));

  cancel.addEventListener('click', async () => {
    if (await confirmBox(editing ? 'Discard your changes?' : 'Cancel this project?', 'If you cancel now, your progress won’t be saved.', { okLabel: 'Yes', cancelLabel: 'No', kind: 'danger' })) {
      if (history.length > 1) history.back(); else go(editing ? `/work-requests/${wr.public_id || wr.id}` : '/work-requests');
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (problems().length) return;
    const ok = await confirmBox(editing ? 'Save changes?' : 'Confirm Submission?',
      editing && wr.status === 'DEFERRED' ? 'Your changes are saved and the request goes back to the creative manager.'
        : editing ? 'Your changes are saved on the request.' : 'Your project request will be shared with the respective team lead.',
      { okLabel: 'Confirm', cancelLabel: 'Cancel' });
    if (!ok) return;
    msg.classList.add('hidden');
    const stop = busy(submit);
    const body = { title: name.value.trim(), description: desc.value.trim(), brand: brand.value.trim(), requestTypeId: Number(workSel.value),
      projectTypeId: Number(projSel.value) || null, priority: prioValue, dueDate: due.value || undefined, brief: { output_devices: picked(devices), target_audience: picked(audience) } };
    try {
      if (!editing) {
        const res = await post('/work-requests', { ...body, projectTypeId: body.projectTypeId || undefined, requesterDivisionId: Number(rdSel.value),
          handlingDivisionId: Number(teamSel.value) || undefined, repeatOf: src ? src.public_id : undefined });
        if (st.files.length) await uploadFiles(`/work-requests/${res.id}/attachments`, st.files, { purpose: 'request_brief' });
        clear(el).append(submitted(res));
        title('Request submitted');
        return;
      }
      const res = await put(`/work-requests/${wr.id}`, { ...body, rowVersion: wr.row_version });
      for (const f of oldFiles.filter((x) => !st.keep.has(x.public_id))) {
        try { await del(`/attachments/${f.public_id}`, { body: { reason: 'Removed by the requester while editing' } }); } catch (x) { toastError(x); }
      }
      if (st.files.length) await uploadFiles(`/work-requests/${wr.id}/attachments`, st.files, { purpose: 'request_brief' });
      if (wr.status === 'DEFERRED') await post(`/work-requests/${wr.id}/transitions/resubmit`, { rowVersion: res.rowVersion });
      toast(wr.status === 'DEFERRED' ? 'Request updated and sent again' : 'Request updated successfully.');
      go(`/work-requests/${wr.public_id || wr.id}`, { replace: true });
    } catch (x) {
      msg.replaceChildren(icon('alert'), h('div', x.message, x.details && Array.isArray(x.details) ? `: ${x.details.join(', ')}` : ''));
      msg.classList.remove('hidden'); msg.scrollIntoView({ block: 'center' });
    } finally { stop(); }
  });

  check();
  el.append(...[h('div.page-head', h('div.grow', h('h1', editing ? `Edit ${wr.request_no}` : src ? 'Repeat a project' : 'New Work Request'),
    h('p', editing ? 'Change what is needed. The creative manager sees the new details.' : 'Fill in the details. The creative team gets it right away.'))),
  src ? h('div.repeat-box', { style: { maxWidth: '860px' } }, icon('copy'), h('div', h('b', `Copied from ${src.request_no} · ${src.title}`),
    h('div.small', 'Name, description, brand, type of work, where published and audience are filled in. Choose how planned it is and the date; change anything that is new. Files are not copied: add them again if needed.'))) : null,
  h('div', { style: { maxWidth: '860px' } }, form)].filter(Boolean)); // a null child would show as the text "null"
  setTimeout(() => name.focus(), 50);
}

function fileRow(nameText, bytes, onRemove) {
  const sz = bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return h('div.file', h('div.ico', icon('file')), h('div', { style: { flex: '1', minWidth: '0' } }, h('div.nm', nameText), h('div.small.light', sz)),
    h('button.icon-btn', { type: 'button', 'aria-label': `Remove ${nameText}`, onclick: onRemove }, icon('x')));
}

// legacy "Project Request Submitted!" screen
function submitted(res) {
  const t = res.team || {};
  const team = t.division || 'Digilabs';
  const copy = (text) => async () => { try { await navigator.clipboard.writeText(text); toast('Email copied'); } catch (_) { /* no clipboard */ } };
  return h('div.done-screen',
    h('div.done-ico', icon('checkCircle')),
    h('h1', 'Project Request Submitted!'),
    h('p.muted', h('i', `Your project request ${res.requestNo} has been shared with the ${team} team.`)),
    h('div.team-card',
      h('div.team-badge', `${team} team`),
      h('div.team-stat', h('b', String(t.ongoingWorks ?? '—')), h('span.small.muted', 'Ongoing works')),
      (t.managers || []).length ? h('div.team-mgr', h('div.small.label-up', 'Creative Manager'),
        t.managers.map((m) => h('div.mgr-row', h('b', m.name), h('button.btn.btn-sm.btn-ghost', { type: 'button', onclick: copy(m.email), 'aria-label': `Copy ${m.email}` }, m.email, icon('copy')))))
        : null),
    h('p.small.muted', h('i', 'Rest assured! We will notify you as soon as your request is accepted.')),
    h('div.row', { style: { justifyContent: 'center' } },
      h('a.btn.btn-secondary', { href: href(`/work-requests/${res.publicId || res.public_id || res.id}`) }, 'Open the request'),
      h('a.btn.btn-primary', { href: href('/') }, 'Back to Projects')));
}
