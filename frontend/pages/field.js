// Field force (item 54, user 2026-12-10) for HO staff (field_activity.manage): per division
//   Field users (list, set-password links) · Doctors · Activities (add / edit / remove) · Upload (preview, import, last uploads)
// The field users themselves sign in from the Field Force app (/salesusers/sales_login, legacy shape).
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get, post, api, del, download } from '../assets/js/core/api.js';
import { query, setQuery } from '../assets/js/core/router.js';
import { errorBox, skeletonRows, empty, toast, toastError, fmtDate, fmtDateTime, modal, confirmBox, busy, debounce, field } from '../assets/js/core/ui.js';
import { tabsBar } from './tasks.js';

const LEVELS = ['MR', 'AM', 'RM', 'ZM', 'NSM', 'HO'];
const pill = (text, tone) => h('span.badge', { class: tone ? `b-${tone}` : '' }, text);
const table = (cols, rows) => h('div.card.fl-table', h('div.tt-wrap', h('table.table', h('thead', h('tr', cols.map((c) => h('th', c[0])))),
  h('tbody', rows.map((r) => h('tr', { style: { cursor: 'default' } }, cols.map((c) => h('td', { class: c[2] || '' }, c[1](r)))))))));

export default async function fieldPage({ el, title }) {
  title('Field force');
  const qp = query();
  let divs;
  try { divs = (await get('/field/divisions')).items; } catch (e) { el.append(errorBox(e)); return; }
  if (!divs.length) { el.append(empty({ icon: 'users', title: 'No division to manage', text: 'You need field force rights on a division.' })); return; }
  let divId = Number(qp.get('division')) || divs[0].id;
  if (!divs.some((d) => d.id === divId)) divId = divs[0].id;
  let tab = qp.get('tab') || 'users';

  const pick = h('select.select', { 'aria-label': 'Division', style: { minWidth: '220px' } },
    divs.map((d) => h('option', { value: d.id, selected: d.id === divId }, `${d.name}${d.field_users ? ` · ${d.field_users} field users` : ''}`)));
  const body = h('div.stack');
  el.append(h('div.page-head', h('div.grow', h('h1', 'Field force'), h('p', 'Field users (MR, AM, RM, ZM, NSM, HO), their doctors and activities. Field users sign in from the Field Force app with their SAP code, employee code or email.')),
    h('label.rp-f', h('span.small.muted', 'Division'), pick)));
  const tabs = tabsBar([{ id: 'users', label: 'Field users' }, { id: 'doctors', label: 'Doctors' }, { id: 'activities', label: 'Activities' }, { id: 'upload', label: 'Upload' }],
    tab, (id) => { tab = id; show(); });
  el.append(tabs, body);
  pick.addEventListener('change', () => { divId = Number(pick.value); show(); });

  function show() {
    setQuery({ division: divId, tab: tab === 'users' ? undefined : tab });
    clear(body);
    ({ users, doctors, activities, upload })[tab](body);
  }

  // ------------------------------------------------ field users
  function users(box) {
    const search = h('input.input', { type: 'search', placeholder: 'Search name, SAP or employee code, HQ', 'aria-label': 'Search field users', style: { maxWidth: '340px' } });
    const lvl = h('select.select', { 'aria-label': 'Level', style: { maxWidth: '160px' } }, h('option', { value: '' }, 'All levels'), LEVELS.map((l) => h('option', { value: l }, l)));
    const links = h('button.btn.btn-secondary', { type: 'button' }, icon('mail'), 'Send set-password links');
    const list = h('div');
    box.append(h('div.toolbar', search, lvl, h('div.grow'), links), list);
    links.addEventListener('click', async () => {
      const ok = await confirmBox('Send set-password links', 'Every active field user of this division who has no password yet gets an email with a link (valid 30 minutes). They can also use "Forgot password" any time.', { okLabel: 'Send links' });
      if (!ok) return;
      const stop = busy(links);
      try {
        const r = await post('/field/users/send-links', { divisionId: divId });
        toast(r.users ? `${r.sent} of ${r.users} links sent${r.failed ? ` · ${r.failed} not sent` : ''}` : 'Everyone already has a password');
        load();
      } catch (e) { toastError(e); } finally { stop(); }
    });
    async function load() {
      clear(list).append(skeletonRows(5));
      let r;
      try { r = await get('/field/users', { divisionId: divId, q: search.value.trim(), level: lvl.value, limit: 200 }); } catch (e) { clear(list).append(errorBox(e, load)); return; }
      clear(list);
      if (!r.items.length) { list.append(empty({ icon: 'users', title: 'No field users', text: 'Upload the field user file on the Upload tab.' })); return; }
      list.append(h('p.small.muted', `${r.total} field user${r.total === 1 ? '' : 's'}${r.total > r.items.length ? ` · first ${r.items.length} shown, search to narrow` : ''}`),
        table([['Name', (u) => h('div', h('b', u.name), h('div.cell-sub', u.email || ''))], ['Level', (u) => pill(u.field_level, 'indigo')],
          ['SAP code', (u) => u.sap_code, 'nowrap'], ['Emp code', (u) => u.emp_code, 'nowrap'], ['HQ', (u) => [u.hq, u.region].filter(Boolean).join(' · ') || '—'],
          ['Reports to (AM / RM / ZM)', (u) => [u.am_sap_code, u.rm_sap_code, u.zm_sap_code].map((x) => x || '—').join(' / '), 'nowrap'],
          ['Status', (u) => (u.status !== 'active' ? pill('Inactive', 'gray') : u.has_password ? pill('Can sign in', 'green') : pill('No password yet', 'amber'))],
          ['Last sign-in', (u) => (u.last_login_at ? fmtDateTime(u.last_login_at) : '—'), 'nowrap']], r.items));
    }
    search.addEventListener('input', debounce(load, 300)); lvl.addEventListener('change', load);
    load();
  }

  // ------------------------------------------------ doctors
  function doctors(box) {
    const search = h('input.input', { type: 'search', placeholder: 'Search name, code, speciality', 'aria-label': 'Search doctors', style: { maxWidth: '340px' } });
    const sap = h('input.input', { type: 'search', placeholder: 'SAP code of the field user', 'aria-label': 'SAP code', style: { maxWidth: '220px' } });
    const list = h('div');
    box.append(h('div.toolbar', search, sap), list);
    async function load() {
      clear(list).append(skeletonRows(5));
      let r;
      try { r = await get('/field/doctors', { divisionId: divId, q: search.value.trim(), sapCode: sap.value.trim(), limit: 200 }); } catch (e) { clear(list).append(errorBox(e, load)); return; }
      clear(list);
      if (!r.items.length) { list.append(empty({ icon: 'users', title: 'No doctors', text: 'Upload the doctor file on the Upload tab.' })); return; }
      list.append(h('p.small.muted', `${r.total} doctor${r.total === 1 ? '' : 's'}${r.total > r.items.length ? ` · first ${r.items.length} shown` : ''}`),
        table([['Doctor', (d) => h('b', d.name)], ['Code', (d) => d.pcode || '—', 'nowrap'], ['Field user SAP', (d) => d.sap_code || '—', 'nowrap'],
          ['Speciality', (d) => d.speciality || '—'], ['Prescriber', (d) => d.prescriber_status || '—'], ['Updated', (d) => fmtDate(d.updated_at), 'nowrap']], r.items));
    }
    search.addEventListener('input', debounce(load, 300)); sap.addEventListener('input', debounce(load, 400));
    load();
  }

  // ------------------------------------------------ activities
  function activities(box) {
    const add = h('button.btn.btn-primary', { type: 'button' }, icon('plus'), 'Add activity');
    const status = h('select.select', { 'aria-label': 'Status', style: { maxWidth: '160px' } }, h('option', { value: '' }, 'All'), h('option', { value: 'active' }, 'Active'), h('option', { value: 'inactive' }, 'Inactive'));
    const list = h('div');
    box.append(h('div.toolbar', status, h('div.grow'), add), list);
    add.addEventListener('click', () => edit(null));
    status.addEventListener('change', load);
    async function load() {
      clear(list).append(skeletonRows(4));
      let r;
      try { r = await get('/field/activities', { divisionId: divId, status: status.value, limit: 200 }); } catch (e) { clear(list).append(errorBox(e, load)); return; }
      clear(list);
      if (!r.items.length) { list.append(empty({ icon: 'calendar', title: 'No activities', text: 'Add the first activity for this division.' })); return; }
      list.append(table([['Activity', (a) => h('div', h('b', a.name), a.description ? h('div.cell-sub', a.description.slice(0, 120)) : null)],
        ['For', (a) => a.visible_to.join(', '), 'nowrap'], ['Dates', (a) => `${a.start_date ? fmtDate(a.start_date) : '—'} → ${a.end_date ? fmtDate(a.end_date) : '—'}`, 'nowrap'],
        ['Links', (a) => h('div', a.activity_link ? h('a', { href: a.activity_link, target: '_blank', rel: 'noopener' }, 'Activity') : null, a.data_link ? [' · ', h('a', { href: a.data_link, target: '_blank', rel: 'noopener' }, 'Data')] : null)],
        ['Status', (a) => pill(a.status === 'active' ? 'Active' : 'Inactive', a.status === 'active' ? 'green' : 'gray')],
        ['', (a) => h('div.row', { style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
          h('button.btn.btn-sm.btn-secondary', { type: 'button', onclick: () => edit(a) }, icon('edit'), 'Edit'),
          h('button.btn.btn-sm.btn-danger', { type: 'button', onclick: async () => {
            if (!(await confirmBox('Remove activity', `Remove "${a.name}"? Field users will not see it any more.`, { okLabel: 'Remove', kind: 'danger' }))) return;
            try { await del(`/field/activities/${a.id}`); toast('Activity removed'); load(); } catch (e) { toastError(e); }
          } }, icon('trash'))), 'nowrap']], r.items));
    }
    function edit(a) {
      const v = (k) => (a ? a[k] || '' : '');
      const name = h('input.input', { value: v('name'), maxlength: 255 });
      const checks = LEVELS.map((l) => h('label.check', h('input', { type: 'checkbox', value: l, checked: a ? a.visible_to.includes(l) : true }), ` ${l}`));
      const sd = h('input.input', { type: 'date', value: v('start_date') }); const ed = h('input.input', { type: 'date', value: v('end_date') });
      const al = h('input.input', { type: 'url', value: v('activity_link'), placeholder: 'https://' }); const dl = h('input.input', { type: 'url', value: v('data_link'), placeholder: 'https://' });
      const desc = h('textarea.textarea', { rows: 3 }, v('description')); const com = h('textarea.textarea', { rows: 2 }, v('comment'));
      const st = h('select.select', h('option', { value: 'active', selected: !a || a.status === 'active' }, 'Active'), h('option', { value: 'inactive', selected: a && a.status === 'inactive' }, 'Inactive'));
      modal({ title: a ? 'Edit activity' : 'Add activity', wide: true,
        body: h('div.form-grid', h('div.span-2', field('Name', name, { required: true })),
          h('div.span-2', field('Who sees it', h('div.row', checks), { required: true })),
          field('Start', sd), field('End', ed), field('Activity link', al), field('Data link', dl),
          h('div.span-2', field('Description', desc)), field('Comment', com), field('Status', st)),
        actions: [{ label: 'Cancel' }, { label: a ? 'Save' : 'Add activity', kind: 'primary', onClick: async () => {
          const b = { divisionId: divId, name: name.value.trim(), visibleTo: checks.map((c) => c.querySelector('input')).filter((x) => x.checked).map((x) => x.value),
            startDate: sd.value || null, endDate: ed.value || null, activityLink: al.value.trim() || null, dataLink: dl.value.trim() || null,
            description: desc.value.trim() || null, comment: com.value.trim() || null, status: st.value };
          if (a) await api(`/field/activities/${a.id}`, { method: 'PATCH', body: b }); else await post('/field/activities', b);
          toast(a ? 'Activity saved' : 'Activity added'); load();
        } }] });
    }
    load();
  }

  // ------------------------------------------------ upload
  function upload(box) {
    const last = h('div');
    box.append(h('div.fl-up', card('users', 'Field users', 'One row per field user. Matched on emp_code: changed rows are updated, new people are added and get a set-password link, people missing from the file are set inactive.'),
      card('doctors', 'Doctors', 'One row per doctor. Matched on dr_pcode: changed rows are updated, new doctors are added, doctors missing from the file are set inactive.')),
    h('div.section-title', h('h2', 'Last uploads')), last);
    loadLast();
    async function loadLast() {
      clear(last).append(skeletonRows(2));
      try {
        const r = await get('/field/imports', { divisionId: divId });
        clear(last);
        if (!r.items.length) { last.append(h('p.muted', 'No uploads for this division yet.')); return; }
        last.append(table([['File', (x) => x.source_file], ['Kind', (x) => (x.import_type === 'doctors' ? 'Doctors' : 'Field users')], ['Rows', (x) => String(x.rows_total ?? '—'), 'num'],
          ['Skipped', (x) => String(x.rows_failed), 'num'], ['Result', (x) => pill(x.status === 'SUCCESS' ? 'Done' : x.status === 'PARTIAL' ? 'Done, rows skipped' : x.status, x.status === 'SUCCESS' ? 'green' : 'amber')],
          ['By', (x) => x.uploaded_by_name || '—'], ['When', (x) => fmtDateTime(x.created_at), 'nowrap']], r.items));
      } catch (e) { clear(last).append(errorBox(e, loadLast)); }
    }
    function card(kind, label, text) {
      const file = h('input', { type: 'file', accept: '.csv,.xlsx', 'aria-label': `${label} file` });
      const prev = h('button.btn.btn-secondary', { type: 'button', disabled: true }, icon('eye'), 'Preview');
      const out = h('div');
      const tpl = h('button.btn.btn-ghost.btn-sm', { type: 'button' }, icon('download'), 'Empty template (.csv)');
      tpl.addEventListener('click', () => download(`/field/import/template/${kind}`, `field-${kind}-template.csv`).catch(toastError));
      file.addEventListener('change', () => { prev.disabled = !file.files.length; clear(out); });
      const send = async (dryRun) => {
        const fd = new FormData(); fd.append('divisionId', String(divId)); fd.append('dryRun', String(dryRun)); fd.append('file', file.files[0]);
        return api(`/field/import/${kind}`, { method: 'POST', body: fd });
      };
      prev.addEventListener('click', async () => {
        const stop = busy(prev);
        try { const r = await send(true); show(r, true); } catch (e) { toastError(e); } finally { stop(); }
      });
      function show(r, preview) {
        clear(out);
        const n = (x, l, tone) => h('div.fl-n', { class: tone ? `t-${tone}` : '' }, h('b', String(x)), h('span', l));
        out.append(h('div.fl-sum', n(r.rows, 'rows'), n(r.added, 'new', 'green'), n(r.updated, 'changed', 'blue'), n(r.reactivated, 'active again', 'blue'),
          n(r.deactivated, 'set inactive', 'orange'), n(r.unchanged, 'same'), n(r.skipped.length, 'skipped', r.skipped.length ? 'red' : '')));
        if (r.skipped.length) {
          out.append(h('details.fl-skip', h('summary', `${r.skipped.length} row${r.skipped.length === 1 ? '' : 's'} skipped: why`),
            h('ul', r.skipped.slice(0, 100).map((s) => h('li', `Row ${s.line}${s.emp_code || s.dr_pcode ? ` (${s.emp_code || s.dr_pcode})` : ''}: ${s.reason}`)))));
        }
        if (r.deactivated && preview) out.append(h('p.warn-box.small', `${r.deactivated} ${kind === 'users' ? 'field user(s)' : 'doctor(s)'} of this division are not in the file and will be set inactive (not deleted).`));
        if (preview) {
          const go = h('button.btn.btn-primary', { type: 'button' }, icon('upload'), 'Import now');
          go.addEventListener('click', async () => {
            const stop = busy(go);
            try {
              const done = await send(false);
              show(done, false);
              toast(`Imported: ${done.added} new, ${done.updated + done.reactivated} changed, ${done.deactivated} set inactive`);
              if (done.links && (done.links.sent || done.links.failed)) toast(`${done.links.sent} set-password link(s) sent${done.links.failed ? `, ${done.links.failed} not sent` : ''}`);
              file.value = ''; prev.disabled = true; loadLast();
            } catch (e) { toastError(e); } finally { stop(); }
          });
          out.append(h('div.row', { style: { justifyContent: 'flex-end' } }, go));
        } else out.append(h('p.ok-box.small', 'Imported. Every change is in the log.'));
      }
      return h('div.card.card-pad.stack', h('div.row', h('h2.grow', label), tpl), h('p.small.muted', text),
        h('div.row', file, h('div.grow'), prev), out);
    }
  }

  show();
}
