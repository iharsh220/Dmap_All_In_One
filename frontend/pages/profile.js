// Profile: who I am (designation, contact, roles with division names, my managers, my work),
// leave backup for PMTs (D-038), my signed-in devices (max 5, D-030), change password,
// comments on my work (item 56). One tab per part (item 55).
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get, post, del } from '../assets/js/core/api.js';
import { session, refreshSummary } from '../assets/js/core/session.js';
import { ago, busy, toast, toastError, confirmBox, errorBox, initials, field, fmtDate } from '../assets/js/core/ui.js';
import { href } from '../assets/js/core/router.js';
import { passwordFields } from './changePassword.js';
import { signOut } from '../components/shell.js';
import { group as teamGroup } from './team.js';
import { tabsBar } from './tasks.js';
import { commentPath } from '../components/search.js';
import { resetTips } from '../components/helpTips.js'; // item 162
import { alertsCard } from '../components/push.js'; // item 163

export default async function profile({ el, title }) {
  title('Profile');
  const me = session.me;
  let p = null;
  try { p = await get('/me/profile'); } catch (_) { /* the basic card still works */ }
  const roleText = (r) => `${(r.role_name || r.role).replace(/_/g, ' ')}${r.division ? ` · ${r.division}` : r.scope_type && r.scope_type !== 'tenant' && r.scope_type !== 'division' ? ` · ${r.scope_type}` : ''}`;
  const roles = [...new Set((p ? p.roles : me.roles).map(roleText))];

  const head = h('div.card.profile-hero', h('div.row', { style: { gap: '16px', alignItems: 'flex-start' } },
    h('div.avatar', { style: { width: '64px', height: '64px', fontSize: '22px', cursor: 'default' } }, initials(me.name)),
    h('div', { style: { flex: '1', minWidth: '0' } }, h('h1', me.name),
      p && (p.designation || p.job_role) ? h('div.muted', [p.designation, p.job_role].filter(Boolean).join(' · ')) : null,
      h('div.row', { style: { marginTop: '8px', gap: '6px', flexWrap: 'wrap' } }, roles.map((r) => h('span.badge.plain.b-indigo', r)))),
    h('button.btn.btn-secondary.desktop-only', { type: 'button', onclick: signOut }, icon('logout'), 'Sign out')),
  h('div.kv-line', h('span', icon('mail'), me.email), p && p.phone ? h('span', icon('phone'), `+91 ${p.phone}`) : null,
    p && p.department ? h('span', icon('inbox'), p.department) : null, p && p.location ? h('span', icon('home'), p.location) : null));

  // my work + my managers + team link
  const w = p && p.workload;
  const about = p ? h('div.card', h('div.card-head', h('h2', 'My work and team'), h('a.btn.btn-sm.btn-ghost', { href: href('/team') }, 'My Team', icon('chevronRight'))),
    h('div.card-body.stack',
      h('div.team-stats', stat(w.tasks_running, 'Tasks running', 'task'), stat(w.changes_running, 'Changes running', 'change'), stat(w.in_review, 'In review', 'violet'),
        stat(w.overdue, 'Overdue', 'red'), w.open_projects ? stat(w.open_projects, 'Open projects') : null),
      p.divisions.length ? h('div', h('div.label', { style: { marginBottom: '6px' } }, 'My divisions'),
        h('div.row', { style: { gap: '6px', flexWrap: 'wrap' } }, p.divisions.map((d) => h('span.badge.plain.b-blue', d.name)))) : null,
      p.managers.length ? h('div', h('div.label', { style: { marginBottom: '6px' } }, 'My managers'),
        h('div.stack', { style: { gap: '6px' } }, p.managers.map((m) => h('div.row', { style: { gap: '10px' } },
          h('div.avatar.sm', initials(m.name)), h('div', { style: { flex: '1', minWidth: '0' } }, h('b', m.name), h('div.small.muted', `${m.division} · ${m.email}`)),
          m.on_leave ? h('span.badge.b-orange', 'On leave') : null)))) : null)) : null;
  // all my details (user 2026-12-08: "profile me sara details dikhna chahiye")
  const dkv = (k, v) => (v ? h('div', h('dt', k), h('dd', String(v))) : null);
  const details = p ? h('div.card', h('div.card-head', h('h2', 'My details')), h('div.card-body',
    h('dl.kv', dkv('Name', p.name), dkv('Email', p.email), dkv('Phone', p.phone ? `+91 ${p.phone}` : null), dkv('Designation', p.designation),
      dkv('Job role', p.job_role), dkv('Department', p.department), dkv('Location', p.location),
      dkv('Divisions', p.divisions.map((d) => d.name).join(', ')), dkv('Roles', roles.join(', ')),
      dkv('Member since', p.created_at ? fmtDate(p.created_at) : null), dkv('Last sign-in', p.last_login_at ? ago(p.last_login_at) : null)))) : null;

  // my team right here (same list as My Team)
  const teamBox = h('div.stack', h('div.center', h('div.spinner')));
  get('/team').then((r) => { clear(teamBox); if (!r.groups.length) teamBox.append(h('p.muted.small', 'You are not part of a division yet.')); else teamBox.append(...r.groups.map(teamGroup)); })
    .catch(() => clear(teamBox).append(h('p.muted.small', 'Could not load your team.')));

  // devices
  const devBox = h('div.stack', { style: { gap: '8px' } });
  const devCard = h('div.card', { id: 'devices' }, h('div.card-head', h('h2', 'My devices'), h('span.small.muted.devmax')), h('div.card-body', devBox));
  async function loadDevices() {
    clear(devBox).append(h('div.center', h('div.spinner')));
    try {
      const res = await get('/auth/sessions');
      devCard.querySelector('.devmax').textContent = `${res.items.length} of ${res.maxSessions} used`;
      clear(devBox);
      for (const s of res.items) {
        const phone = /iPhone|Android|iPad/.test(s.device);
        devBox.append(h('div.device', { class: s.current ? 'current' : '' }, h('div.ico', icon(phone ? 'phone' : 'laptop')),
          h('div', { style: { flex: '1', minWidth: '0' } }, h('div.nm', s.device, s.current ? h('span.small', { style: { color: 'var(--success)', marginLeft: '8px' } }, 'This device') : null),
            h('div.small.muted', `Signed in ${ago(s.signedInAt)} · last active ${ago(s.lastSeenAt)}${s.ip ? ` · ${String(s.ip).replace(/^::ffff:/, '')}` : ''}`),
            s.remembered ? h('div.small', { style: { color: 'var(--success)' } }, icon('lock'), ' Kept signed in (ends after 90 days without use)') : null), // item 170
          s.current ? null : h('button.btn.btn-sm.btn-danger', { type: 'button', onclick: async (e) => {
            const stop = busy(e.currentTarget);
            try { await del(`/auth/sessions/${s.id}`); toast('Device signed out'); await loadDevices(); } catch (x) { toastError(x); stop(); }
          } }, 'Sign out')));
      }
      if (res.items.length > 1) {
        devBox.append(h('div', { style: { textAlign: 'right' } }, h('button.btn.btn-sm.btn-ghost', { type: 'button', onclick: async () => {
          if (!(await confirmBox('Sign out other devices?', 'Every device except this one will be signed out.', { okLabel: 'Sign out others', kind: 'danger' }))) return;
          try { const r = await del('/auth/sessions/others'); toast(`${r.signedOut} device(s) signed out`); loadDevices(); } catch (x) { toastError(x); }
        } }, 'Sign out all other devices')));
      }
    } catch (e) { clear(devBox).append(errorBox(e, loadDevices)); }
  }

  // password
  const f = passwordFields({ withCurrent: true });
  const msg = h('div.error-box.hidden', { role: 'alert' });
  const save = h('button.btn.btn-primary', { type: 'submit' }, 'Change password');
  const pwForm = h('form.stack', { novalidate: true, style: { maxWidth: '440px' } }, msg, f.el, h('div', save),
    h('p.small.muted', 'Your other devices are signed out after a password change.'));
  pwForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = f.check(); if (err) { msg.replaceChildren(icon('alert'), h('div', err)); msg.classList.remove('hidden'); return; }
    msg.classList.add('hidden');
    const stop = busy(save);
    try { await post('/auth/change-password', { currentPassword: f.current(), newPassword: f.value() }); f.reset(); toast('Password changed'); loadDevices(); }
    catch (x) { msg.replaceChildren(icon('alert'), h('div', x.message)); msg.classList.remove('hidden'); } finally { stop(); }
  });

  const coverCard = await backupCard();
  // item 55 (user 2026-12-10): one tab per part instead of one long page
  const pwCard = h('div.card', { id: 'password' }, h('div.card-head', h('h2', 'Change password')), h('div.card-body', pwForm));
  const panes = [
    { id: 'details', label: 'My details', el: h('div.stack', details, about, h('div', { id: 'team' }, h('h2.section-title', 'My team'), teamBox)) },
    (() => { const c = commentsTab(); return { id: 'comments', label: 'Comments', el: c.el, onShow: c.onShow, count: (session.summary && session.summary.unreadComments) || 0 }; })(),
    coverCard ? { id: 'cover', label: 'When I am on leave', el: coverCard } : null,
    { id: 'devices', label: 'My devices', el: devCard },
    (() => { const c = alertsCard(); return { id: 'alerts', label: 'Alerts & app', el: c.el, onShow: c.onShow }; })(), // item 163
    { id: 'help', label: 'Help tips', el: h('div.card', { id: 'help' }, h('div.card-head', h('h2', 'Help tips')), h('div.card-body.stack', // item 162
      h('p.muted', 'Every page shows short tips the first time you open it. The ? button at the top shows them again at any time.'),
      h('div', h('button.btn.btn-secondary', { type: 'button', onclick: async (e) => { const stop = busy(e.currentTarget); try { await resetTips(); toast('Done. Each page shows its tips again the next time you open it.'); } catch (err) { toastError(err); } finally { stop(); } } }, 'Show all tips again')))) },
    { id: 'password', label: 'Change password', el: pwCard },
  ].filter(Boolean);
  const alias = { team: 'details' };
  const fromHash = () => { const k = location.hash.replace('#', ''); const id = alias[k] || k; return panes.some((x) => x.id === id) ? id : 'details'; };
  let active = fromHash();
  const body = h('div.profile-pane');
  const show = () => { const pn = panes.find((x) => x.id === active); body.replaceChildren(pn.el); if (pn.onShow) pn.onShow(); };
  const tabs = tabsBar(panes.map(({ id, label, count }) => ({ id, label, count })), active, (id) => {
    active = id; show();
    try { history.replaceState(history.state, '', `${location.pathname}${location.search}${id === 'details' ? '' : `#${id}`}`); } catch (_) { /* ignore */ }
  });
  tabs.classList.add('profile-tabs');
  // item 58: the Comments tab count goes away once its comments are read
  document.addEventListener('dmap:comments-read', () => { const n = tabs.querySelectorAll('.tab')[panes.findIndex((x) => x.id === 'comments')]; const c = n && n.querySelector('.n'); if (c) c.remove(); }, { once: true });
  show();
  el.append(h('div.stack', head, h('div', tabs, body)));
  loadDevices();
}

const stat = (n, label, tone) => h('div.tstat', { class: tone ? `t-${tone}` : '' }, h('b', String(n || 0)), h('span', label));

// D-038: a PMT going on leave picks a backup; the backup sees "you cover for …"
async function backupCard() {
  let data;
  try { data = await get('/me/covers'); } catch (_) { return null; }
  if (!data.canSet && !data.forMe.length) return null;
  const body = h('div.card-body.stack');
  const card = h('div.card', { id: 'cover' }, h('div.card-head', h('h2', 'When I am on leave')), body);
  const dates = (c) => (c.starts_on === c.ends_on ? fmtDate(c.starts_on) : `${fmtDate(c.starts_on)} – ${fmtDate(c.ends_on)}`);
  function paint() {
    clear(body);
    for (const c of data.forMe) {
      body.append(h('div.info-box', icon('user'), h('div', h('b', `You take care of the projects of ${c.absent_name}`), ` · ${dates(c)}`,
        h('div.small', c.active ? 'Today you see and handle their projects. They show up in your lists.' : 'Starts on the first day.'),
        c.note ? h('div.small.muted', `“${c.note}”`) : null)));
    }
    if (!data.canSet) return;
    body.append(h('p.small.muted', 'Going on leave? Choose up to 2 colleagues of your division. On those days they take care of your projects: approve work, ask for changes, answer the manager. Without this, colleagues can only view them. It ends by itself.'));
    for (const c of data.mine) {
      body.append(h('div.device', h('div.ico', icon('user')), h('div', { style: { flex: '1', minWidth: '0' } },
        h('div.nm', c.cover_name, c.active ? h('span.small', { style: { color: 'var(--success)', marginLeft: '8px' } }, 'Active now') : null),
        h('div.small.muted', `${dates(c)}${c.note ? ` · ${c.note}` : ''}`)),
      h('button.btn.btn-sm.btn-danger', { type: 'button', onclick: async () => {
        if (!(await confirmBox('Remove this person?', `${c.cover_name} will no longer see your projects.`, { okLabel: 'Remove', kind: 'danger' }))) return;
        try { await del(`/me/covers/${c.id}`); toast('Backup removed'); data = await get('/me/covers'); paint(); } catch (x) { toastError(x); }
      } }, 'Remove')));
    }
    body.append(form());
  }
  function form() {
    const who = h('select.select', { id: 'cover-who' }, h('option', { value: '' }, 'Loading…'));
    // only PMT colleagues of my own division can be my backup (user 2026-12-08)
    get('/me/cover-candidates').then((r) => who.replaceChildren(
      h('option', { value: '' }, r.items.length ? 'Choose a colleague of your division' : 'No other requester in your division'),
      ...r.items.map((x) => { const taken = data.mine.some((c) => Number(c.cover_user_id) === Number(x.id));
        return h('option', { value: String(x.id), disabled: x.on_leave || taken }, `${x.name}${x.divisions ? ` · ${x.divisions}` : ''}${x.on_leave ? ' – on leave' : ''}${taken ? ' – already chosen' : ''}`); })))
      .catch(() => who.replaceChildren(h('option', { value: '' }, 'Could not load')));
    const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    const from = h('input.input', { type: 'date', id: 'cover-from', min: today, value: today });
    const to = h('input.input', { type: 'date', id: 'cover-to', min: today, value: today });
    from.addEventListener('change', () => { to.min = from.value; if (to.value < from.value) to.value = from.value; });
    const note = h('input.input', { id: 'cover-note', maxlength: '255', placeholder: 'e.g. On leave, call me only if urgent' });
    const save = h('button.btn.btn-primary', { type: 'submit' }, 'Set backup');
    const f = h('form.form-grid', { novalidate: true }, h('div.span-2', field('Backup', who, { required: true })),
      field('From', from, { required: true }), field('To', to, { required: true }), h('div.span-2', field('Note (optional)', note)), h('div', save));
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!who.value) { toast('Choose a colleague', 'err'); return; }
      const stop = busy(save);
      try {
        await post('/me/covers', { coverUserId: Number(who.value), startsOn: from.value, endsOn: to.value, note: note.value.trim() || undefined });
        toast('Saved. They are told.');
        data = await get('/me/covers'); paint();
      } catch (x) { toastError(x); } finally { stop(); }
    });
    return f;
  }
  paint();
  return card;
}

// item 56 (user 2026-12-10): every comment on the projects / tasks I can see, newest first; a click opens it there
function commentsTab() {
  const views = [['to_me', 'On my work'], ['all', 'All'], ['mine', 'Written by me']];
  let view = 'to_me'; let offset = 0; let started = false;
  const seg = h('div.segmented', { role: 'radiogroup', 'aria-label': 'Which comments' }, views.map(([v, label]) => h('label',
    h('input', { type: 'radio', name: 'cm-view', value: v, checked: v === view, onchange: () => { view = v; offset = 0; load(); } }), h('span', label))));
  const list = h('div.cm-feed');
  const moreBtn = h('button.btn.btn-secondary.hidden', { type: 'button', onclick: () => load(true) }, 'Load older comments');
  const hint = h('p.small.muted', 'Comments on the projects and tasks you can see, newest first. Click one to open it in its project or task.');
  const card = h('div.card', { id: 'comments' }, h('div.card-head', h('h2', 'Comments'), seg), h('div.card-body.stack', hint, list, h('div.center', moreBtn)));
  async function load(more) {
    if (!more) { offset = 0; clear(list).append(h('div.center', h('div.spinner'))); }
    const stop = more ? busy(moreBtn) : () => {};
    try {
      const r = await get('/me/comments', { view, offset, limit: 30 });
      if (!more) clear(list);
      if (!r.items.length && !more) list.append(h('div.empty-mini', icon('message'), h('div', h('b', view === 'mine' ? 'You have not written any comments yet.' : 'No comments yet.'),
        h('div.small.muted', view === 'to_me' ? 'Comments by others on projects you raised, tasks given to you or threads you wrote in show up here.' : ''))));
      for (const c of r.items) {
        const where = c.taskId ? `${c.taskNo} · ${c.taskTitle}` : `${c.requestNo} · ${c.requestTitle}`;
        list.append(h('a.cm-row', { href: href(commentPath(c)), class: [c.mine ? 'mine' : '', c.unread ? 'unread' : ''].filter(Boolean).join(' ') },
          h('div.avatar.sm', initials(c.author.name)),
          h('div.cm-text',
            h('div.cm-top', c.unread ? h('span.cm-new', 'New') : null, h('b', c.mine ? 'You' : c.author.name), h('span.muted', ` · ${ago(c.createdAt)}`),
              c.visibility === 'internal' ? h('span.badge.plain.b-orange', 'Internal') : null, c.edited ? h('span.small.muted', ' · edited') : null),
            h('div.cm-body', c.body + (c.long ? '…' : '')),
            h('div.cm-where', icon(c.taskId ? 'tasks' : 'inbox'), h('span', where), c.taskId ? h('span.muted', ` · in ${c.requestNo}`) : null)),
          h('span.cm-go', icon('chevronRight'))));
      }
      offset += r.items.length;
      moreBtn.classList.toggle('hidden', !r.more);
    } catch (e) { if (!more) clear(list).append(errorBox(e, () => load())); else toastError(e); } finally { stop(); }
  }
  // load when the tab is first shown; then mark everything as read (the "New" tags stay until the next visit)
  async function onShow() {
    if (started) return; started = true;
    await load();
    try { await post('/me/comments/read', {}); await refreshSummary(); document.dispatchEvent(new CustomEvent('dmap:comments-read')); } catch (_) { /* badge only */ }
  }
  return { el: card, onShow };
}
