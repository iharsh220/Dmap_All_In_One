// New work request: same fields, order and rules as the legacy PMT form (JobRequestv02_singleform),
// in the new design. The same page edits a request that is not accepted yet (/work-requests/:id/edit),
// e.g. after the manager sent it back ("deferred"): save + send again in one go.
//
// Order: project name -> description (10-100 words) -> brand (max 50) -> type of work ->
// type of project (depends on the type of work) -> where published (checkboxes) -> target audience
// (checkboxes) -> files (max 10, more can be added later on the project page) -> go live date (the urgency is picked from it: item 185) ->
// when the work is used (required) -> send now or on a later day (item 144) -> Submit (confirm) / Cancel (confirm).
import { dayPicker } from '../components/dayPicker.js';
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get, post, put, del } from '../assets/js/core/api.js';
import { go, href, showPublicId, query } from '../assets/js/core/router.js';
import { session, can } from '../assets/js/core/session.js';
import { busy, toast, toastError, field, errorBox, empty, confirmBox, modal, fmtDate, debounce } from '../assets/js/core/ui.js';
import { fileDrop, uploadFiles } from '../components/files.js';
import { requesterPick } from '../components/requesterPick.js';
import { todayIndia, searchSelect } from '../components/workForm.js';

export const PRIORITY = [
  { value: 'low', label: 'Planned early (Visionary)', text: 'You have a lot of time.', tone: 'ok' },
  { value: 'medium', label: 'Normal (Well-timed)', text: 'There is enough time to do it well.', tone: 'ok' },
  { value: 'high', label: 'Urgent (Rushed)', text: 'You need it fast.', tone: 'warn', tag: 'Short time' },
  { value: 'critical', label: 'Very late (Delayed)', text: 'You ask late and need it very fast.', tone: 'bad', tag: 'Very short time' },
];
const MAX_FILES = 10;
const MIN_WORDS = 10; const MAX_WORDS = 100; const MAX_BRAND = 50;
const words = (t = '') => (t.trim() ? t.trim().split(/\s+/).length : 0);

export default async function requestNew({ el, params = {}, title }) {
  const editing = Boolean(params.id);
  // item 105 (T1): a manager starts the project for a requester (someone with both rights chooses with ?for=other)
  const forOther = !editing && can('work_request.accept') && (!can('work_request.create') || query().get('for') === 'other');
  title(editing ? 'Edit request' : forOther ? 'Start a project' : 'New request');
  if (!can('work_request.create') && !forOther) { el.append(empty({ icon: 'lock', title: 'Not allowed', text: 'You do not have the right to start a project. Please ask the admin.' })); return; }

  let types; let divisions; let projectTypes; let options; let leads; let tat = { items: [] }; let wr = null; let oldFiles = [];
  let teams = null; // item 105 (T1): my verticals (null = all)
  let src = null; // item 86: "Repeat" an old project (/work-requests/new?repeat=<uuid>)
  const repeatId = !editing ? query().get('repeat') : null;
  try {
    [types, divisions, projectTypes, options, leads] = await Promise.all([get('/reference/request-types'), get('/reference/divisions'),
      get('/reference/project-types'), get('/reference/brief-options'), get('/reference/lead-times')]);
    tat = await get('/reference/turnaround-times').catch(() => ({ items: [] })); // item 186: no table is fine (old server)
    if (editing) {
      wr = await get(`/work-requests/${encodeURIComponent(params.id)}`);
      showPublicId('/work-requests', params.id, wr.public_id, '/edit'); // the URL shows the UUID
      if (!wr.can_edit) { el.append(empty({ icon: 'lock', title: 'Cannot edit', text: 'Only the person who asked for it can change it, and only before the manager accepts it.' })); return; }
      oldFiles = (await get(`/work-requests/${wr.id}/attachments`)).items || [];
    }
    if (forOther) teams = (await get('/me/requesters')).teams;
    if (repeatId) src = await get(`/work-requests/${encodeURIComponent(repeatId)}`);
  } catch (e) { el.append(errorBox(e, () => location.reload())); return; }

  const divName = Object.fromEntries(divisions.items.map((d) => [d.id, d.name]));
  const pt = Object.fromEntries(projectTypes.items.map((p) => [p.id, p]));
  const usable = types.items.map((t) => ({ ...t, divisionIds: (t.divisionIds || []).filter((id) => !teams || teams.includes(Number(id))) })).filter((t) => t.divisionIds.length);
  const who = forOther ? requesterPick({ divisions: divisions.items, onChange: () => check(),
    start: src ? { id: src.requester_user_id, name: src.requester_name, divisionId: src.requester_division_id, divisions: [{ id: src.requester_division_id, name: src.requester_division }] } : null }) : null;
  // the divisions I may raise for (PMT grants)
  const mine = session.me.roles.filter((r) => r.role === 'PMT' || r.scope_type === 'tenant');
  const tenantWide = mine.some((r) => r.scope_type === 'tenant' || r.scope_type === 'platform');
  const myDivs = tenantWide ? divisions.items.map((d) => d.id) : [...new Set(mine.filter((r) => r.scope_type === 'division').map((r) => Number(r.scope_id)))];

  const pre = wr || src; // what fills the form: the request being edited, or the old project being repeated
  const brief = (pre && pre.brief) || {};
  const st = { files: [], keep: new Set(oldFiles.map((f) => f.public_id)) };

  // ---- fields (legacy labels) ------------------------------------------------
  const name = h('input.input', { id: 'title', maxlength: '255', placeholder: 'For example: Diwali poster, new product launch', value: pre ? pre.title : '' });
  const nameInfo = { taken: false }; // item 215: is the name already used by another project?
  const desc = h('textarea.textarea', { id: 'desc', rows: '4', placeholder: 'What do you need? What is it for? Write sizes, text and anything the team should know.' });
  desc.value = pre ? pre.description || '' : '';
  const wc = h('div.wordcount');
  // item 152 (user 2026-12-22): live count while typing: how many written, how many still needed / left
  const plural = (k) => `${k} word${k === 1 ? '' : 's'}`;
  const paintWords = () => {
    const n = words(desc.value);
    const bad = n < MIN_WORDS || n > MAX_WORDS;
    const say = n === 0 ? `Write at least ${plural(MIN_WORDS)}` : n < MIN_WORDS ? `${plural(MIN_WORDS - n)} more needed`
      : n > MAX_WORDS ? `${plural(n - MAX_WORDS)} too many: at most ${MAX_WORDS}` : `Looks good · ${plural(MAX_WORDS - n)} left`;
    // item 174 (user 2026-12-24): no progress bar ("old type lagta hai"); only the message and the count
    wc.replaceChildren(h('span', { class: bad ? 'bad' : 'good', 'aria-live': 'polite' }, say), h('span.wc-n', `${plural(n)} written`));
    desc.classList.toggle('invalid', bad && desc.value.length > 0);
  };
  desc.addEventListener('input', () => { paintWords(); check(); });
  paintWords();
  const brand = h('input.input', { id: 'brand', maxlength: String(MAX_BRAND), placeholder: 'Name of the brand or product', value: pre ? pre.brand || '' : '' });
  const brandBox = brandSuggest(brand); // item 175: own most used + recent brands under the box; a new brand can still be typed

  // item 152 (user 2026-12-22): both types as a list with a search box; each choice shows its description under the name
  // (Dashboard > Master data: Request types / Project types > Description, for example "VA, LBL, Standees, SNS post, …")
  const workSel = searchSelect(usable.map((t) => ({ value: t.id, label: t.name, desc: t.description || '' })),
    { id: 'worktype', placeholder: 'Choose or type the type of work', label: 'Type of work' });
  const workHint = h('div.small.muted.hint-line');
  // item 172: the grey line under a project type = its task types (was its description, user 2026-12-22)
  // item 172 (user 2026-12-24): under a project type its task types (Master data), not its description
  // item 181 (user 2026-12-24): for Web & Digital Solutions show the project type's description (Master data) instead
  const isWeb = () => { const t = usable.find((x) => String(x.id) === String(workSel.value())); return Boolean(t && /^\s*web\b/i.test(t.name)); };
  const ptDesc = (id) => {
    if (!pt[id]) return '';
    if (isWeb()) return pt[id].description || '';
    return Array.isArray(pt[id].taskTypes) ? pt[id].taskTypes.join(', ') : '';
  };
  const projSel = searchSelect([], { id: 'projtype', placeholder: 'Choose the type of work first', label: 'Type of project' });
  projSel.setDisabled(true);
  const projHint = h('div.small.muted.hint-line');
  // item 186 (user 2026-12-24): after a project type is chosen, the turnaround times of the chosen type of work
  // (Digilabs Turnaround Times.xlsx, table turnaround_times): a table on a computer, cards on a phone (CSS .tat-*)
  // user 2026-12-24: open / close so a big table can be hidden, on a phone and on a computer; open at first (user, later the same day)
  const tatBox = h('details.tat-box.hidden', { open: true });
  const TAT_LEVELS = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra']];
  function paintTat() {
    const g = projSel.value() ? (tat.items || []).find((x) => String(x.requestTypeId) === String(workSel.value())) : null;
    tatBox.classList.toggle('hidden', !g);
    if (!g) { tatBox.replaceChildren(); return; }
    tatBox.open = true;
    tatBox.replaceChildren(
      h('summary.tat-head', icon('clock'), h('div', h('b', `Typical turnaround times: ${g.sheet}`),
        h('div.small.muted', 'The days we need depend on the complexity of your request. Based on our past 5 years of data.')),
        h('span.tat-toggle', h('span.tat-show', 'Show'), h('span.tat-hide', 'Hide'), icon('chevron-down'))),
      h('div.tat-table-wrap', h('table.tat-table',
        h('thead', h('tr', h('th', 'Task type'), ...TAT_LEVELS.map(([, l]) => h('th', l)))),
        h('tbody', g.rows.map((r) => h('tr', h('th', { scope: 'row' }, r.task), ...TAT_LEVELS.map(([k]) => h('td', r[k]))))))),
      h('div.tat-cards', g.rows.map((r) => h('div.tat-card', h('b', r.task),
        h('dl', TAT_LEVELS.map(([k, l]) => [h('dt', l), h('dd', r[k])]).flat())))));
  }
  const teamSel = h('select.select', { id: 'team' });
  const teamField = field('Which team should do it?', teamSel); teamField.classList.add('hidden');

  function fillProjects(keep) {
    const t = usable.find((x) => String(x.id) === String(workSel.value()));
    workHint.textContent = t && t.description ? t.description : '';
    const ids = t ? t.projectTypeIds || [] : [];
    projSel.setOptions(ids.map((id) => ({ value: id, label: (pt[id] && pt[id].name) || `#${id}`, desc: ptDesc(id) })),
      keep && ids.includes(Number(keep)) ? keep : '');
    projSel.setPlaceholder(t ? (ids.length ? 'Choose or type the type of project' : 'Not needed for this work') : 'Choose the type of work first');
    projSel.setDisabled(!ids.length);
    projHint.textContent = ptDesc(projSel.value());
    paintTat();
    teamSel.replaceChildren(...(t ? t.divisionIds : []).map((id) => h('option', { value: String(id) }, divName[id] || `#${id}`)));
    teamField.classList.toggle('hidden', !t || t.divisionIds.length < 2 || editing);
  }
  // item 171 (user 2026-12-24): content is mostly a part of a video / art / web work. Choosing a "Content ..." type of work asks
  // if content is really the final output; if not, the request goes to the vertical of the final output and its manager
  // routes the content part inside Digilabs.
  const isContent = (id) => { const t = usable.find((x) => String(x.id) === String(id)); return Boolean(t && /^\s*content\b/i.test(t.name)); };
  async function askContent() {
    const others = usable.filter((x) => !isContent(x.id)).map((x) => x.name).filter((n) => /video|design|graphic|web|digital/i.test(n));
    const yes = await confirmBox('Is content the final output you need?',
      `If the final output is a video, an art / design or a web link, please send the request for that type of work${others.length ? ` (${others.join(', ')})` : ''}. `
      + 'The Digilabs manager of that vertical will route the content part internally.',
      { okLabel: 'Yes, I need only the content', cancelLabel: 'No, choose another type of work' });
    if (yes) return;
    workSel.set('', true); fillProjects(); check();
    setTimeout(() => workSel.input.focus(), 50);
  }
  workSel.onChange(() => { fillProjects(); check(); if (isContent(workSel.value())) askContent(); });
  projSel.onChange(() => { projHint.textContent = ptDesc(projSel.value()); paintTat(); check(); });
  if (pre && usable.some((x) => Number(x.id) === Number(pre.request_type_id))) {
    workSel.set(pre.request_type_id, true); fillProjects(pre.project_type_id);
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
    if (fileCount() + files.length > MAX_FILES) { toast(`You can add at most ${MAX_FILES} files.`, 'err'); return; }
    st.files.push(...files); paintFiles();
  }, { label: 'Choose files or drop them here' });
  drop.querySelector('.small').textContent = `Pictures, PDF, Word, PowerPoint · at most ${MAX_FILES} files`;
  paintFiles();

  /*
   * Item 144 (user 2026-12-21): two questions instead of "how much time" + "needed by":
   *   1. How urgent is your request? (item 185: no longer asked, picked from the go live date) -> only a tentative timeline (7 / 5 / 3 / 2 working days, no date shown: item 145); the manager decides the final deadline
   *   2. When do you want to go live? -> the requester's own day (required, any WORKING day from the day the request is sent: item 169)
   * and the request can be sent on a later working day: the tentative date is then counted from that day.
   */
  const isDraft = editing && wr.status === 'DRAFT'; // a scheduled request, or a draft from before item 107
  const lead = Object.fromEntries((leads.items || []).map((x) => [x.priority, x]));
  const holidays = leads.holidays || []; const holSet = new Set(holidays.map((x) => x.date));
  const day10 = (v) => (v ? String(v).slice(0, 10) : '');
  const nextDay = (v) => new Date(Date.parse(`${v}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
  const works = (v) => ![0, 6].includes(new Date(`${v}T00:00:00Z`).getUTCDay()) && !holSet.has(v);
  const addWork = (from, n) => { let v = from; for (let left = n; left > 0;) { v = nextDay(v); if (works(v)) left -= 1; } return v; };
  const today = leads.today || todayIndia();

  const maySchedule = !forOther && (!editing || isDraft);
  let later = Boolean(isDraft && wr.send_on);
  let firstDay = nextDay(today); while (!works(firstDay)) firstDay = nextDay(firstDay);
  const oldSend = isDraft ? day10(wr.send_on) : '';
  const sendPick = dayPicker({ id: 'sendon', holidays, min: firstDay, value: oldSend >= firstDay ? oldSend : '', foot: 'Choose a working day after today. Grey days cannot be chosen.', onChange: () => { paintDates(); check(); } });
  const sendDay = () => (later ? sendPick.value : '');

  /*
   * Item 185 (user 2026-12-24): "How urgent is your request?" is not asked any more. The requester only chooses the go live date
   * (at the earliest the next working day: 24 hours later, weekends + holidays not counted) and the urgency is picked from it:
   * working days from the day the request is sent to the go live date >= the lead days of Visionary (7) / Well-timed (5) /
   * Rushed (3), else Delayed (lead days + holidays from /reference/lead-times = backend utils/leadTime.js).
   * Under the date only the picked urgency shows (one card, read only); nothing before a date is chosen.
   * A sent request whose date is not changed keeps its urgency.
   */
  let prioValue = wr ? wr.priority : '';
  const workDaysTo = (from, to) => { let n = 0; for (let v = from; v < to;) { v = nextDay(v); if (works(v)) n += 1; } return n; };
  const firstAfter = (from) => { let v = nextDay(from); while (!works(v)) v = nextDay(v); return v; };
  const byLead = PRIORITY.map((p) => ({ value: p.value, days: Number(lead[p.value] && lead[p.value].days) || 0 })).sort((a, b) => b.days - a.days);
  // user 2026-12-24 (later): no heading and no list of the four; after a date is chosen only the picked urgency shows under it
  const prioBox = h('div.prio-picked', { 'aria-live': 'polite' });
  const tentative = h('div.small.muted.due-hint', { 'aria-live': 'polite' });
  const oldUse = wr ? day10(wr.execution_date) : '';
  const use = dayPicker({ id: 'usedate', holidays, min: firstAfter(today), value: oldUse, foot: 'Choose a working day from tomorrow. Grey days (weekends, holidays) cannot be chosen.', // items 169 + 185
    onChange: () => { paintDates(); check(); } });
  function autoPrio() {
    if (!use.value) return editing && !isDraft ? wr.priority : '';
    if (editing && !isDraft && use.value === oldUse && !later) return wr.priority; // a sent request keeps its urgency while the date stays
    const n = workDaysTo(sendDay() || today, use.value);
    const fit = byLead.find((x) => x.days > 0 && n >= x.days);
    return fit ? fit.value : byLead[byLead.length - 1].value;
  }
  const useHint = h('div.small.muted.due-hint', { 'aria-live': 'polite' });
  // the tentative date now: a request that is already with the manager keeps its own date while the urgency stays the same
  function tentativeDay() {
    const lt = lead[prioValue]; if (!lt) return '';
    const soon = addWork(sendDay() || today, lt.days);
    const had = editing && !isDraft && prioValue === wr.priority ? day10(wr.due_date) : '';
    return had && had > soon ? had : soon;
  }
  const useTooEarly = () => Boolean(use.value) && use.value < firstAfter(sendDay() || today) && !(use.value === oldUse && !later);
  function paintDates() {
    const from = sendDay() || today;
    prioValue = autoPrio();
    const t = tentativeDay();
    const pick = use.value ? PRIORITY.find((p) => p.value === prioValue) : null;
    prioBox.replaceChildren(pick ? h('div.prio-card.is-picked', { class: `tone-${pick.tone}` }, h('span.pc-dot'),
      h('span.pc-body', h('b', pick.label), h('span.small.muted', pick.text), pick.tag ? h('span.pc-tag', pick.tag) : null)) : '');
    tentative.replaceChildren(pick ? h('span.due-note.later-note', icon('info'), h('span', 'This timeline is tentative. The creative manager decides the final deadline, and you will see it on the project page.')) : '');
    use.min = firstAfter(from);
    useHint.replaceChildren(h('span', 'The day the work goes to the field or your digital activity starts. Choose a working day from tomorrow; weekends and holidays are not counted.'),
      useTooEarly() ? h('div.due-warn', icon('alert'), ' The go live date must be at least one working day after the day the request is sent. Please choose a later day.')
        : use.value && t && use.value < t ? h('div.due-warn', icon('alert'), ' Your go live date is very close. The work may not be ready by then. You can still send it, and the creative manager will confirm the deadline.') : '');
  }
  const sendRadio = (v, text) => h('label', h('input', { type: 'radio', name: 'sendwhen', value: v, checked: (v === 'later') === later,
    onchange: () => { later = v === 'later'; schedBox.classList.toggle('hidden', !later); paintDates(); paintButtons(); check(); } }), h('span', text));
  const schedBox = h('div.sched-pick', { class: later ? '' : 'hidden' }, sendPick.el,
    h('div.small.muted.due-hint', 'It goes to the creative manager that morning. Until then only you see it, and you can edit it, cancel it or send it earlier.'));
  const schedField = maySchedule ? h('div.field.sched-field', h('span.label', 'When should we send this request?'),
    h('div.segmented', { role: 'radiogroup', 'aria-label': 'When should we send this request?' }, sendRadio('now', 'Now'), sendRadio('later', 'On a later day')), schedBox) : null;

  const rdSel = h('select.select', { id: 'rd' }, myDivs.map((id) => h('option', { value: String(id) }, divName[id] || `#${id}`)));
  const rdField = field('Your division', rdSel); if (myDivs.length < 2 || editing || forOther) rdField.classList.add('hidden');
  if (src && myDivs.includes(Number(src.requester_division_id))) rdSel.value = String(src.requester_division_id);

  const msg = h('div.error-box.hidden', { role: 'alert' });
  const submit = h('button.btn.btn-primary.btn-lg', { type: 'submit', disabled: true });
  const okText = () => (later ? 'Schedule request' : forOther ? 'Start project' : editing && wr.status === 'DEFERRED' ? 'Save and send again' : editing && !isDraft ? 'Save changes' : 'Send request');
  const paintButtons = () => { submit.replaceChildren(icon(later ? 'calendar' : 'send'), okText()); if (draftBtn) draftBtn.classList.toggle('hidden', later); };
  const cancel = h('button.btn.btn-secondary.btn-lg', { type: 'button' }, 'Cancel');
  // B-38: keep it and finish later; nobody is told, only the requester sees it
  // item 107 (user 2026-12-17): "Draft is not required as of now": no new drafts; an old draft can still be saved and sent

  const draftBtn = isDraft && !wr.send_on ? h('button.btn.btn-secondary.btn-lg', { type: 'button' }, 'Save draft') : null;
  const missing = h('div.small.muted', { style: { flex: '1' } });

  // Submit stays disabled until everything the legacy form required is there
  function problems() {
    const p = [];
    if (who && who.problem()) p.push(who.problem());
    if (!name.value.trim()) p.push('project name'); else if (nameInfo.taken) p.push('a different project name'); // item 215
    const n = words(desc.value); if (n < MIN_WORDS || n > MAX_WORDS) p.push(`description (${MIN_WORDS}-${MAX_WORDS} words)`);
    if (!brand.value.trim()) p.push('brand');
    if (!workSel.value()) p.push('type of work');
    if (!projSel.disabled() && !projSel.value()) p.push('type of project');
    if (!picked(devices).length) p.push('where it will be used');
    if (!picked(audience).length) p.push('who it is for');
    if (!use.value) p.push('go live date'); else if (useTooEarly()) p.push('a later go live date');
    if (later && !sendPick.value) p.push('the day to send it');
    if (!editing && !forOther && !rdSel.value) p.push('your division (ask your admin)');
    return p;
  }
  function check() {
    const p = problems();
    submit.disabled = p.length > 0;
    missing.textContent = p.length ? `Still needed: ${p.join(', ')}.` : 'Everything is filled in.';
  }
  [name, brand].forEach((x) => x.addEventListener('input', check));

  // item 215 (user 2026-12-30): two projects may not have the same name; checked while typing, with free names to pick
  const nameHint = h('div.name-taken.hidden', { role: 'alert' });
  const normName = (v) => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const paintName = (info) => {
    Object.assign(nameInfo, { taken: Boolean(info && info.usedBy), usedBy: info && info.usedBy, suggestions: (info && info.suggestions) || [] });
    nameHint.classList.toggle('hidden', !nameInfo.taken);
    name.setAttribute('aria-invalid', nameInfo.taken ? 'true' : 'false');
    nameHint.replaceChildren(...(nameInfo.taken ? [icon('alert'), h('div',
      h('b', `This name is already used by ${nameInfo.usedBy}, which is still open.`), ' Two open projects with the same name cause confusion in search. Pick a suggested name or write your own unique name.',
      nameInfo.suggestions.length ? h('div.name-ideas', h('span.small', 'Try: '), ...nameInfo.suggestions.map((s) => h('button.name-idea', { type: 'button',
        onclick: () => { name.value = s; name.dispatchEvent(new Event('input')); name.focus(); } }, s))) : null)] : []));
    check();
  };
  let nameAsk = 0;
  const askName = debounce(async () => {
    const v = name.value.trim(); const n = ++nameAsk;
    if (!v || (editing && normName(v) === normName(wr.title))) { paintName(null); return; } // own name: nothing to check
    try {
      const r = await get('/work-requests/name-check', { title: v, brand: brand.value.trim(), ...(editing ? { except: wr.id } : {}) });
      if (n === nameAsk) paintName(r.free ? null : r);
    } catch (_) { /* the server checks again on save */ }
  }, 400);
  name.addEventListener('input', () => { if (nameInfo.taken) paintName(null); askName(); });
  brand.addEventListener('input', () => { if (nameInfo.taken) askName(); });
  if (name.value.trim()) askName(); // repeat / edit: check the copied name at once

  const form = h('form.stack.req-form', { novalidate: true },
    editing && wr.deferral ? h('div.warn-box', icon('undo'), h('div', h('b', `Sent back by ${wr.deferral.deferred_by_name || 'the manager'}: `),
      { insufficient_details: 'more details needed', incorrect_request_type: 'wrong type of work', other: 'see the note' }[wr.deferral.reason] || '',
      wr.deferral.message ? h('div', { style: { marginTop: '4px' } }, `“${wr.deferral.message}”`) : null)) : null,
    msg,
    who ? h('div.card.card-pad.stack', { id: 'req-who' }, h('div', h('h2', 'Who is this project for?'), h('p.small.muted', 'This person sees every step of the project and gives the final approval.')), who.el) : null,
    h('div.card.card-pad.stack',
      h('div', field(`Give ${forOther ? 'the' : 'your'} project a name`, name, { required: true }), nameHint), // item 215
      h('div', field(`Tell us about ${forOther ? 'the' : 'your'} project (at least ${MIN_WORDS} words)`, desc, { required: true }), wc),
      h('div.field', h('label', { for: 'brand', class: 'req' }, `Which brand is this for? (at most ${MAX_BRAND} letters)`), brandBox),
      h('div.form-grid',
        // item 152: the two types one below the other, full width (long descriptions)
        h('div.span-2', h('div.field', h('label', { for: 'worktype', class: 'req' }, 'What type of work do you need?'), workSel.el), workHint),
        h('div.span-2', h('div.field', h('label', { for: 'projtype', class: 'req' }, 'What type of project do you need?'), projSel.el), projHint, tatBox),
        teamField, rdField),
      h('div.field', h('span.label.req', 'Where will it be used?'), devices),
      h('div.field', h('span.label.req', 'Who is it for?'), audience),
      h('div.field', h('span.label', 'Assets (optional): brief, old designs, text, examples'), drop, fileList,
        h('div.hint.later-note', icon('info'), h('span', 'Not ready yet? You can add more files later, on the project page.'))),
      h('div.field.due-field', field(forOther ? 'When do they want to go live?' : 'When do you want to go live?', use.el, { required: true }), useHint, prioBox, tentative), // item 185
      schedField),
    h('div.row.form-foot', missing, cancel, draftBtn, submit));

  cancel.addEventListener('click', async () => {
    if (await confirmBox(editing ? 'Leave without saving?' : 'Leave this form?', 'What you wrote is not saved.', { okLabel: 'Yes, leave', cancelLabel: 'No, stay', kind: 'danger' })) {
      if (history.length > 1) history.back(); else go(editing ? `/work-requests/${wr.public_id || wr.id}` : '/work-requests');
    }
  });

  const send = async (draft) => {
    if (draft) { // a draft needs only what the system cannot save without
      const need = [!name.value.trim() && 'project name', !desc.value.trim() && 'a description', !workSel.value() && 'type of work', !editing && !rdSel.value && 'your division'].filter(Boolean);
      if (need.length) { toast(`For a draft, fill in: ${need.join(', ')}.`, 'err'); return; }
    } else if (problems().length) return;
    const ok = draft || await confirmBox(later ? 'Schedule this request?' : isDraft ? 'Send this request?' : editing ? 'Save changes?' : forOther ? 'Start this project?' : 'Send this request?',
      later ? `It goes to the creative manager on ${fmtDate(sendPick.value)}. Until then only you see it.` : editing && wr.status === 'DEFERRED' ? 'Your changes are saved and the request goes back to the creative manager.'
        : isDraft ? 'The creative manager gets it now and will accept it or ask you a question.' : editing ? 'Your changes are saved on the request.' : forOther ? `The project is for ${who.name()}. It is accepted at once and you are its manager. ${who.name()} gets a message.` : 'The creative manager gets it now and will accept it or ask you a question.',
      { okLabel: later ? 'Schedule' : forOther ? 'Start project' : isDraft ? 'Send request' : editing ? 'Save' : 'Send request', cancelLabel: 'Cancel' });
    if (!ok) return;
    msg.classList.add('hidden');
    const stop = busy(draft ? draftBtn : submit);
    const body = { title: name.value.trim(), description: desc.value.trim(), brand: brand.value.trim(), requestTypeId: Number(workSel.value()),
      projectTypeId: Number(projSel.value()) || null, priority: prioValue || undefined, executionDate: use.value || undefined, brief: { output_devices: picked(devices), target_audience: picked(audience) } };
    try {
      if (!editing) {
        const res = await post(forOther ? '/work-requests/for-requester' : '/work-requests', { ...body, ...(draft ? { draft: true } : {}), ...(forOther ? { requester: who.value() } : { requesterDivisionId: Number(rdSel.value) }), projectTypeId: body.projectTypeId || undefined,
          sendOn: later ? sendPick.value : undefined, handlingDivisionId: Number(teamSel.value) || undefined, repeatOf: src ? src.public_id : undefined });
        // the project exists now: a file that fails must not bring the form back (a second click would make it twice)
        let fileError = null;
        if (st.files.length) { try { await uploadFiles(`/work-requests/${res.id}/attachments`, st.files, { purpose: 'request_brief' }); } catch (x) { fileError = x; } }
        if (draft) { toast(fileError ? `The draft is saved, but a file did not upload: ${fileError.message}` : 'Draft saved. It is not sent yet.', fileError ? 'err' : undefined); go(`/work-requests/${res.publicId}`, { replace: true }); return; }
        clear(el).append(forOther ? started(res) : later ? scheduled(res) : submitted(res));
        title(forOther ? 'Project started' : later ? 'Request scheduled' : 'Request sent');
        if (fileError) toast(`The project is saved, but a file did not upload: ${fileError.message} Add it on the project page.`, 'err');
        return;
      }
      const res = await put(`/work-requests/${wr.id}`, { ...body, ...(isDraft && !draft ? { sendOn: later ? sendPick.value : null } : {}), rowVersion: wr.row_version });
      for (const f of oldFiles.filter((x) => !st.keep.has(x.public_id))) {
        try { await del(`/attachments/${f.public_id}`, { body: { reason: 'Removed by the requester while editing' } }); } catch (x) { toastError(x); }
      }
      if (st.files.length) await uploadFiles(`/work-requests/${wr.id}/attachments`, st.files, { purpose: 'request_brief' });
      if (wr.status === 'DEFERRED') await post(`/work-requests/${wr.id}/transitions/resubmit`, { rowVersion: res.rowVersion });
      if (isDraft && !draft && !later) await post(`/work-requests/${wr.id}/transitions/submit_draft`, { rowVersion: res.rowVersion });
      toast(wr.status === 'DEFERRED' ? 'Saved and sent again' : later ? `Scheduled for ${fmtDate(sendPick.value)}` : isDraft && !draft ? 'Your request is sent' : isDraft ? 'Draft saved' : 'Your changes are saved.');
      go(`/work-requests/${wr.public_id || wr.id}`, { replace: true });
    } catch (x) {
      if (x.code === 'NAME_TAKEN') { paintName(x.details || { usedBy: 'another project' }); name.scrollIntoView({ block: 'center' }); name.focus(); return; } // item 215
      msg.replaceChildren(icon('alert'), h('div', x.message, x.details && Array.isArray(x.details) ? `: ${x.details.join(', ')}` : ''));
      msg.classList.remove('hidden'); msg.scrollIntoView({ block: 'center' });
    } finally { stop(); }
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); send(false); });
  if (draftBtn) draftBtn.addEventListener('click', () => send(true));

  paintDates(); paintButtons(); check();
  el.append(...[h('div.page-head', h('div.grow', h('h1', editing ? `Edit ${wr.request_no}` : src ? 'Repeat a project' : forOther ? 'Start a project' : 'New request'),
    h('p', editing ? 'Change what is needed. The creative manager sees the new details.' : forOther ? 'For a requester who asked you. The project is accepted at once and you are its manager.' : 'Tell us what you need. The creative manager gets it at once, or on the day you choose.'),
    !editing && !forOther && can('work_request.accept') ? h('p', h('a', { href: href('/work-requests/new?for=other') }, 'Start it for someone else')) : null)),
  src ? h('div.repeat-box', { style: { maxWidth: '860px' } }, icon('copy'), h('div', h('b', `Copied from ${src.request_no} · ${src.title}`),
    h('div.small', 'Name, description, brand, type of work, where it is used and who it is for are filled in. Choose the go live date (the urgency is picked from it). Change anything that is new. Files are not copied: add them again if needed.'))) : null,
  h('div', { style: { maxWidth: '860px' } }, form)].filter(Boolean)); // a null child would show as the text "null"
  setTimeout(() => { const first = forOther && !src ? form.querySelector('#req-search') : name; if (first) first.focus(); }, 50);
}

function fileRow(nameText, bytes, onRemove) {
  const sz = bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return h('div.file', h('div.ico', icon('file')), h('div', { style: { flex: '1', minWidth: '0' } }, h('div.nm', nameText), h('div.small.light', sz)),
    h('button.icon-btn', { type: 'button', 'aria-label': `Remove ${nameText}`, onclick: onRemove }, icon('x')));
}

// item 105 (T1): a manager started a project for a requester
function started(res) {
  const r = res.requester; const mailFailed = r.isNew && !(r.invite && r.invite.sent);
  return h('div.done-screen',
    h('div.done-ico', icon('checkCircle')),
    h('h1', 'Project started'),
    h('p.muted', `${res.requestNo} is for ${r.name} (${r.division}). It is accepted and you are its manager.`),
    h('div.team-card.req-done', h('b', r.isNew ? `${r.name} is now in D-Map` : `${r.name} was told`),
      h('p.small', r.isNew ? (mailFailed ? `The email to ${r.email} could not be sent. Ask them to open D-Map and use "Forgot password" to set a password.`
        : `We sent an email to ${r.email} to set a password. If the link is too old, they can use "Forgot password".`) : 'They see the project in their list and give the final approval.')),
    h('p.small.muted', 'Next step: add the tasks and choose who does them.'),
    h('div.row', { style: { justifyContent: 'center' } },
      h('a.btn.btn-secondary', { href: href('/work-requests') }, 'All projects'),
      h('a.btn.btn-primary', { href: href(`/work-requests/${res.publicId}`) }, 'Open the project')));
}

const laterFiles = () => h('p.small.muted', 'Do you have more files? Open the request and add them at any time.');

// item 144: the request waits for its day
function scheduled(res) {
  return h('div.done-screen',
    h('div.done-ico', icon('calendar')),
    h('h1', 'Your request is scheduled'),
    h('p.muted', `Request ${res.requestNo} goes to the creative manager on ${fmtDate(res.sendOn)}. D-Map tells you when it is sent.`),
    h('p.small.muted', 'You find it in Request status under "Scheduled". Until then you can edit it, cancel it or send it now.'),
    laterFiles(),
    h('div.row', { style: { justifyContent: 'center' } },
      h('a.btn.btn-secondary', { href: href(`/work-requests/${res.publicId}`) }, 'Open the request'),
      h('a.btn.btn-primary', { href: href('/work-requests?view=scheduled') }, 'My scheduled requests')));
}

// legacy "Project Request Submitted!" screen
function submitted(res) {
  const t = res.team || {};
  const team = t.division || 'Digilabs';
  const copy = (text) => async () => { try { await navigator.clipboard.writeText(text); toast('Email copied'); } catch (_) { /* no clipboard */ } };
  return h('div.done-screen',
    h('div.done-ico', icon('checkCircle')),
    h('h1', 'Your request is sent'),
    h('p.muted', h('i', `Request ${res.requestNo} is now with the ${team} team.`)),
    h('div.team-card',
      h('div.team-badge', `${team} team`),
      h('div.team-stat', h('b', String(t.ongoingWorks ?? '—')), h('span.small.muted', 'jobs the team is doing now')),
      (t.managers || []).length ? h('div.team-mgr', h('div.small.label-up', 'Creative manager'),
        t.managers.map((m) => h('div.mgr-row', h('b', m.name), h('button.btn.btn-sm.btn-ghost', { type: 'button', onclick: copy(m.email), 'aria-label': `Copy ${m.email}` }, m.email, icon('copy')))))
        : null),
    h('p.small.muted', h('i', 'Next: the manager accepts it or asks for details. D-Map tells you.')),
    laterFiles(),
    h('div.row', { style: { justifyContent: 'center' } },
      h('a.btn.btn-secondary', { href: href(`/work-requests/${res.publicId || res.public_id || res.id}`) }, 'Open the request'),
      h('a.btn.btn-primary', { href: href('/') }, 'Back to my work')));
}

// item 175 (user 2026-12-24): brand suggestions = only my own brands: "Most used" (5) + "Recent" (10 other brands).
// Typing filters the list; any new brand can still be typed. If the list cannot be loaded the box works as before.
function brandSuggest(input) {
  let data = { top: [], recent: [] }; let opts = []; let at = -1;
  const list = h('ul.ss-list.hidden', { id: 'brand-list', role: 'listbox', 'aria-label': 'Your brands' });
  Object.entries({ role: 'combobox', 'aria-autocomplete': 'list', 'aria-controls': 'brand-list', 'aria-expanded': 'false', autocomplete: 'off' })
    .forEach(([k, v]) => input.setAttribute(k, v));
  const el = h('div.ss', input, list);
  const isOpen = () => !list.classList.contains('hidden');
  const close = () => { list.classList.add('hidden'); input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); at = -1; };
  const pick = (b) => { input.value = b.brand; input.dispatchEvent(new Event('input')); close(); };
  const mark = (i) => {
    at = i;
    opts.forEach(({ li }, n) => { li.classList.toggle('on', n === i); if (n === i) { input.setAttribute('aria-activedescendant', li.id); li.scrollIntoView({ block: 'nearest' }); } });
  };
  const paint = () => {
    const term = input.value.trim().toLowerCase();
    const fit = (b) => !term || b.brand.toLowerCase().includes(term);
    const groups = [['Most used by you', data.top.filter(fit)], ['Your recent brands', data.recent.filter(fit)]].filter(([, items]) => items.length);
    if (!groups.length) { list.replaceChildren(); close(); return; }
    opts = []; const rows = [];
    groups.forEach(([title, items]) => {
      rows.push(h('li.ss-head', { role: 'presentation' }, title));
      items.forEach((b) => {
        const li = h('li', { id: `brand-opt-${opts.length}`, role: 'option', onmousedown: (e) => { e.preventDefault(); pick(b); } },
          h('span', b.brand), h('span.bs-n', `${b.count} request${b.count === 1 ? '' : 's'}`));
        opts.push({ li, b }); rows.push(li);
      });
    });
    list.replaceChildren(...rows); list.classList.remove('hidden'); input.setAttribute('aria-expanded', 'true'); at = -1;
  };
  get('/work-requests/my-brands').then((r) => { data = { top: r.top || [], recent: r.recent || [] }; if (document.activeElement === input) paint(); }).catch(() => {});
  input.addEventListener('focus', paint);
  input.addEventListener('click', () => { if (!isOpen()) paint(); });
  input.addEventListener('input', paint);
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen()) paint();
      if (opts.length) mark((at + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length);
    } else if (e.key === 'Enter' && isOpen() && at >= 0) { e.preventDefault(); pick(opts[at].b); } else if (e.key === 'Escape' && isOpen()) { e.stopPropagation(); close(); }
  });
  return el;
}
