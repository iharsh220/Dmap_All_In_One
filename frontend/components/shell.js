// App frame: sidebar (PC), topbar, bottom navigation + "new request" button (phone),
// notification bell and the profile menu. Menus follow the legacy app per role.
import { BRAND_LIBRARY } from '../assets/js/core/features.js';
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get, post, token } from '../assets/js/core/api.js';
import { canStartProject, newLabel, roles, session, kind, can, refreshSummary, isSupport } from '../assets/js/core/session.js';
import { go, href, appPath } from '../assets/js/core/router.js';
import { initials, ago, toast, toastError, setTitleCount } from '../assets/js/core/ui.js';
import { startLive, stopLive, poll, kindOf } from './live.js';
import { globalSearch } from './search.js';
import { helpButton } from './helpTips.js'; // item 162
import { awayBar } from './away.js'; // item 146
import { pushBar, pushSignOut } from './push.js'; // item 163
import { openHelpContacts } from './helpContacts.js'; // item 166
import { openReportIssue } from './reportIssue.js'; // item 213
import { assistant } from './assistant.js'; // item 214: the D-Map helper (chat bot)

// item 53: menu in sections like the Dashboard (Workspace / Insights / Account)
// item 120 (user 2026-12-17): Home = what needs my attention; My work = what is given to me; Requests = what comes in;
// Projects = find any project / task / change. The Dashboard stays as it is.
const home = { path: '/', area: 'home', icon: 'home', label: 'Home', badge: (s) => s.myTurn.workRequests + s.myTurn.tasks };
const myWork = { path: '/my-work', area: 'mywork', icon: 'briefcase', label: 'My work' };
const requests = (label = 'Requests') => ({ path: '/work-requests', area: 'requests', icon: 'inbox', label, badge: (s) => s.myTurn.workRequests });
// item 222 (user 2026-12-31): a manager's Requests badge = the rows of the "Acceptance pending" tab (an accepted project that
// still needs tasks stays in Home "waiting for you", not here)
const mgrRequests = { ...requests(), badge: (s) => s.pendingRequests ?? s.myTurn.workRequests };
const projects = { path: '/projects', area: 'projects', icon: 'folder', label: 'Projects' };
const team = { path: '/team', area: 'team', icon: 'users', label: 'My Team' };
const profile = { path: '/profile', area: 'profile', icon: 'user', label: 'Profile', section: 'Account', sideOnly: true, badge: (s) => s.unreadComments || 0 }; // item 58: unread comments
const reports = { path: '/reports', area: 'reports', icon: 'history', label: 'Reports', sideOnly: true, section: 'Insights' }; // TAT report (phone: avatar menu)
// item 36: the admin dashboard (legacy admin panel copy); PMT: "coming soon" page (user 2026-12-09)
const myFeedback = { path: '/feedback', area: 'feedback', icon: 'star', label: 'My feedback', sideOnly: true, section: 'Insights', badge: (s) => s.feedbackDue || 0 }; // item 90
const adminDash = { path: '/admin', area: 'admin', icon: 'grid', label: 'Dashboard', sideOnly: true, section: 'Insights' };
// item 54: field force (HO staff with field_activity.manage), added to any role that has the right
const fieldForce = { path: '/field', area: 'field', icon: 'flag', label: 'Field force', sideOnly: true, section: 'Insights', perm: 'field_activity.manage' };
// item 98: the team's task templates (managers / Creative Leads: who may add tasks)
const templates = { path: '/task-templates', area: 'templates', icon: 'copy', label: 'Task templates', sideOnly: true, perm: 'task.create' };
// item 87: logos, fonts, guidelines per brand (everyone who may see files)
const brands = { path: '/brands', area: 'brands', icon: 'folder', label: 'Brand library', sideOnly: true, perm: 'attachment.view', off: !BRAND_LIBRARY }; // item 108: hidden for now
const SECTIONS = ['Workspace', 'Insights', 'Account'];
const ROLE_LABEL = { pmt: 'Requester', manager: 'Manager', artist: 'Creative team', admin: 'Admin' };
const NAV = {
  pmt: [home, requests('Request status') /* item 189: was "My requests" */, projects, brands, team, profile, myFeedback, { ...adminDash, soon: true }],
  artist: [home, myWork, projects, brands, team, profile, adminDash],
  manager: [home, myWork, mgrRequests, projects, templates, brands, team, reports, profile, adminDash],
  admin: [home, requests(), projects, templates, brands, team, reports, profile, adminDash],
  viewer: [home, requests(), projects, team, profile],
};

const navItems = () => [...(NAV[kind()] || NAV.viewer), fieldForce].filter((it) => !it.off && (!it.perm || can(it.perm)));

let frame = null;
let off = () => {};

function themeButton(menu = false) {
  const toggle = () => {
    const root = document.documentElement;
    const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    root.dataset.theme = theme;
    try { localStorage.setItem('themePreference', theme); } catch (_) { /* session only */ }
  };
  const attrs = menu ? { role: 'menuitem' } : { title: 'Toggle light / dark', 'aria-label': 'Toggle theme' };
  return h(menu ? 'button' : 'button.icon-btn.theme-toggle', { type: 'button', onclick: toggle, ...attrs },
    h('span.to-dark', h('i.bi.bi-moon-stars', { 'aria-hidden': 'true' }), menu ? 'Dark theme' : null),
    h('span.to-light', h('i.bi.bi-sun', { 'aria-hidden': 'true' }), menu ? 'Light theme' : null));
}

export function shell() {
  if (frame && document.body.contains(frame.root)) return frame;
  const items = navItems();
  const me = session.me;
  const collapsed = localStorage.getItem('dmap.sidebar') === 'collapsed';
  const content = h('main#main.content', { tabindex: '-1' });
  const title = h('div.title');
  const navLinks = []; const bottomLinks = [];

  const mkCount = () => h('span.count.hidden');
  const navItem = (it) => {
    const c = mkCount();
    const a = h('a', { href: href(it.path), title: it.label, 'data-area': it.area }, h('i.nav-ico', icon(it.icon)), h('span', it.label), it.soon ? h('span.soon-tag', 'Soon') : null, c);
    navLinks.push({ a, it, c });
    return h('li', a);
  };
  // user 2026-12-14: the way to the Dashboard is highlighted at the top, so everyone sees where to go
  const dash = items.find((it) => it.area === 'admin');
  const dashLink = dash ? h('a.nav-switch', { href: href(dash.path), title: 'Open the Dashboard (reports and admin)', 'data-area': 'admin' },
    h('i.nav-ico', icon(dash.icon)), h('span.ns-text', h('b', 'Dashboard'), h('small', dash.soon ? 'Coming soon' : 'Reports & admin')), h('i.ns-go', icon('external'))) : null;
  const sideNav = h('div.nav-scroll', dashLink, SECTIONS.map((sec) => {
    const list = items.filter((it) => (it.section || 'Workspace') === sec && it.area !== 'admin');
    return list.length ? [h('div.nav-label', sec), h('ul.nav', list.map(navItem))] : null;
  }),
  // item 166: "Help required" for everyone (a popup with the people to contact)
  h('div.nav-label', 'Support'), h('ul.nav', h('li', h('a.nav-help', { href: '#', title: 'Help required: who to contact for a D-Map issue',
    onclick: (e) => { e.preventDefault(); openHelpContacts(); } }, h('i.nav-ico', icon('lifebuoy')), h('span', 'Help required'))),
  // item 213: report an issue with screenshots; my issues (the support team: every issue)
  h('li', h('a.nav-help', { href: '#', title: 'Report an issue to the support team, with screenshots',
    onclick: (e) => { e.preventDefault(); openReportIssue(); } }, h('i.nav-ico', icon('alert')), h('span', 'Report an issue'))),
  h('li', h('a', { href: href(isSupport() ? '/support?scope=all' : '/support'), title: isSupport() ? 'Every reported issue' : 'The issues you reported', 'data-area': 'support' },
    h('i.nav-ico', icon('inbox')), h('span', isSupport() ? 'Support issues' : 'My issues')))));
  const roleLabel = kind() === 'manager' && roles().includes('CREATIVE_HEAD') ? 'Creative Head' : ROLE_LABEL[kind()] || 'Member';
  const toggleSide = () => {
    if (window.matchMedia('(max-width: 768px)').matches) return;
    const on = !root.classList.contains('collapsed');
    root.classList.toggle('collapsed', on);
    try { localStorage.setItem('dmap.sidebar', on ? 'collapsed' : 'open'); } catch (_) { /* ignore */ }
  };
  const newBtn = canStartProject()
    ? h('div.sidebar-cta', h('a.btn.btn-primary.btn-block', { href: href('/work-requests/new'), title: newLabel() }, icon('plus'), h('span', newLabel())))
    : null;
  const sidebar = h('nav.sidebar', { 'aria-label': 'Main' },
    h('a.brand', { href: href('/'), style: { textDecoration: 'none' } }, h('div.brand-mark', 'D'), h('span', 'D-Map', h('small', 'Digilabs'))),
    newBtn, sideNav,
    h('div.side-foot', h('span.live-dot'), h('span.side-foot-text', 'Live updates on'),
      h('button.btn.btn-ghost.collapse-btn', { type: 'button', 'aria-label': 'Collapse menu', onclick: toggleSide }, icon('chevronLeft'))));

  // bell
  const bellDot = h('span.dot.hidden');
  const bellWrap = h('div.pop-wrap');
  const bell = h('button.icon-btn', { type: 'button', 'aria-label': 'Notifications', 'aria-haspopup': 'true', onclick: () => openNotifications(bellWrap) }, icon('bell'), bellDot);
  bellWrap.append(bell);

  // profile menu
  const menuWrap = h('div.pop-wrap');
  const avatar = h('button.user-chip', { type: 'button', 'aria-label': 'Account menu', 'aria-haspopup': 'true', onclick: () => openMenu(menuWrap) },
    h('span.avatar', initials(me.name)), h('span.user-chip-text', h('b', me.name), h('small', roleLabel)), h('span.user-chip-caret', icon('chevronDown')));
  menuWrap.append(avatar);

  const sideBtn = h('button.icon-btn.side-toggle', { type: 'button', 'aria-label': 'Show or hide the menu', onclick: toggleSide }, icon('menu'));
  const crumbs = h('div.crumbs', h('a.crumb-home', { href: href('/') }, 'D-Map'), h('span.crumb-sep', icon('chevronRight')), title);
  // item 55: universal search (only for users with search.global)
  const gs = can('search.global') ? globalSearch() : null;
  // phone: the sidebar is hidden, so the Dashboard gets its own highlighted button in the top bar (user 2026-12-14)
  const dashTop = dash ? h('a.top-dash', { href: href(dash.path), title: 'Open the Dashboard (reports and admin)' }, icon('grid'), h('span', 'Dashboard')) : null;
  const topbar = h('header.topbar', sideBtn, crumbs, h('div.grow'), gs ? gs.el : null, gs ? gs.openBtn : null, dashTop, helpButton(() => appPath()), themeButton(), bellWrap, menuWrap);
  const bottom = h('nav.bottomnav', { 'aria-label': 'Main' }, items.filter((it) => !it.sideOnly).map((it) => {
    const c = mkCount();
    const a = h('a', { href: href(it.path), 'data-area': it.area }, icon(it.icon), it.label, c);
    bottomLinks.push({ a, it, c });
    return a;
  }));
  const fab = canStartProject() ? h('a.fab', { href: href('/work-requests/new'), 'aria-label': newLabel() }, icon('plus')) : null;

  const away = awayBar(); // item 146: "You are away" / "You act for …"
  const bot = assistant(); // item 214: bottom right, for everyone signed in
  const root = h('div.app.has-bot', { class: collapsed ? 'collapsed' : '' }, sidebar, h('div.main', topbar, away.el, pushBar().el, content), bottom, fab, bot.el);

  const setActive = (path) => {
    for (const { a, it } of [...navLinks, ...bottomLinks]) {
      const on = it.path === '/' ? path === '/' : path === it.path || path.startsWith(it.path + '/');
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    }
    if (fab) fab.classList.toggle('hidden', path === '/work-requests/new');
  };
  const setBadges = (s) => {
    if (!s) return;
    for (const { it, c } of [...navLinks, ...bottomLinks]) {
      const n = it.badge ? it.badge(s) : 0;
      c.textContent = n > 99 ? '99+' : String(n);
      c.classList.toggle('hidden', !n);
    }
    bellDot.textContent = s.unreadNotifications > 9 ? '9+' : String(s.unreadNotifications);
    bellDot.classList.toggle('hidden', !s.unreadNotifications);
    setTitleCount(s.unreadNotifications);
  };
  // listeners live as long as this frame: removed again in resetShell()
  const onSummary = (e) => { if (frame && frame.root === root) { setBadges(e.detail); away.paint(e.detail); } };
  const onBell = () => { if (frame && frame.root === root && !bellWrap.querySelector('.menu')) openNotifications(bellWrap); };
  document.addEventListener('dmap:summary', onSummary);
  document.addEventListener('dmap:open-bell', onBell);
  off = () => { document.removeEventListener('dmap:summary', onSummary); document.removeEventListener('dmap:open-bell', onBell); if (gs) gs.destroy(); };

  frame = { root, content, setActive, setTitle: (t) => { title.textContent = t || ''; } };
  return frame;
}

export function resetShell() { off(); off = () => {}; frame = null; stopLive(); }

// start the 30-second "anything new?" check once the frame is on screen (D-035)
export function goLive() { startLive(); }

function closeOnOutside(wrap, menu) {
  const off = (e) => { if (!wrap.contains(e.target)) { menu.remove(); document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc); } };
  const esc = (e) => { if (e.key === 'Escape') { menu.remove(); document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc); } };
  setTimeout(() => { document.addEventListener('mousedown', off); document.addEventListener('keydown', esc); });
  menu.addEventListener('click', (e) => { if (e.target.closest('a, button')) setTimeout(() => menu.remove()); });
}

function openMenu(wrap) {
  const old = wrap.querySelector('.menu'); if (old) { old.remove(); return; }
  const me = session.me;
  const items = navItems(); // the menu items of this role (shell() keeps its own copy)
  const roles = [...new Set(me.roles.map((r) => r.role.replace(/_/g, ' ').toLowerCase()))].join(', ');
  const menu = h('div.menu', { role: 'menu' },
    h('div.who', h('b', me.name), h('span.small.muted', me.email), h('div.small.light', roles)),
    h('hr'),
    h('a', { href: href('/profile'), role: 'menuitem' }, icon('user'), 'Profile'),
    themeButton(true),
    items.includes(templates) ? h('a', { href: href('/task-templates'), role: 'menuitem' }, icon('copy'), 'Task templates') : null,
    items.includes(brands) ? h('a', { href: href('/brands'), role: 'menuitem' }, icon('folder'), 'Brand library') : null,
    items.includes(reports) ? h('a', { href: href('/reports'), role: 'menuitem' }, icon('history'), 'Reports (TAT)') : null,
    items.includes(myFeedback) ? h('a', { href: href('/feedback'), role: 'menuitem' }, icon('star'), 'My feedback') : null,
    items.some((it) => it.area === 'admin') ? h('a.menu-switch', { href: href('/admin'), role: 'menuitem' }, icon('grid'), 'Dashboard', kind() === 'pmt' ? h('span.soon-tag', 'Soon') : null) : null,
    items.includes(fieldForce) ? h('a', { href: href('/field'), role: 'menuitem' }, icon('flag'), 'Field force') : null,
    h('a', { href: href('/profile#comments'), role: 'menuitem' }, icon('message'), 'Comments',
      session.summary && session.summary.unreadComments ? h('span.menu-count', session.summary.unreadComments > 99 ? '99+' : String(session.summary.unreadComments)) : null),
    h('a', { href: href('/whats-new'), role: 'menuitem' }, icon('sparkles'), 'What\'s new'), // item 101
    h('button', { type: 'button', role: 'menuitem', onclick: () => openHelpContacts() }, icon('lifebuoy'), 'Help required'), // item 166
    h('button', { type: 'button', role: 'menuitem', onclick: () => openReportIssue() }, icon('alert'), 'Report an issue'), // item 213
    h('a', { href: href(isSupport() ? '/support?scope=all' : '/support'), role: 'menuitem' }, icon('inbox'), isSupport() ? 'Support issues' : 'My issues'),
    h('a', { href: href('/profile#devices'), role: 'menuitem' }, icon('laptop'), 'My devices'),
    h('a', { href: href('/profile#password'), role: 'menuitem' }, icon('lock'), 'Change password'),
    h('hr'),
    h('button', { type: 'button', role: 'menuitem', onclick: signOut }, icon('logout'), 'Sign out'));
  wrap.append(menu);
  closeOnOutside(wrap, menu);
  const first = menu.querySelector('a'); if (first) first.focus();
}

// item 163 (user 2026-12-23): bell = same layout as the phone alert: task name / project - IDs / what happened / due · priority · by / extra
function bellText(n) {
  const c = n.card;
  if (!c) return [h('div.t', n.title)];
  return [h('div.t.nc-head', c.heading), c.sub ? h('div.nc-sub', c.sub) : null, c.what ? h('div.nc-what', c.what) : null,
    c.meta ? h('div.nc-meta', c.meta) : null, c.extra ? h('div.nc-extra', c.extra) : null].filter(Boolean);
}

async function openNotifications(wrap) {
  const old = wrap.querySelector('.menu'); if (old) { old.remove(); return; }
  const list = h('div.menu.notif-list', { role: 'menu' }, h('div.center', h('div.spinner')));
  wrap.append(list);
  closeOnOutside(wrap, list);
  try {
    const { items } = await get('/notifications', { limit: 20 });
    clear(list);
    const unread = items.filter((n) => !n.read_at).length;
    const allRead = h('button.btn.btn-sm.btn-ghost', { type: 'button', disabled: !unread, onclick: async (e) => {
      e.stopPropagation();
      try {
        const r = await post('/notifications/read-all');
        list.querySelectorAll('.notif.unread').forEach((x) => x.classList.remove('unread'));
        allRead.disabled = true;
        toast(r.marked ? `${r.marked} marked as read` : 'All caught up');
        refreshSummary();
      } catch (x) { toastError(x); }
    } }, icon('check'), 'Mark all read');
    const nothing = () => { list.querySelectorAll('.notif-row').forEach((x) => x.remove()); allRead.remove(); clearAll.remove();
      if (!list.querySelector('.empty')) list.append(h('div.empty', h('h3', 'All caught up'), h('p', 'No notifications.'))); };
    // 103.8: empties the bell. Only what is there now: one that arrives in this moment stays.
    const clearAll = h('button.btn.btn-sm.btn-ghost.notif-clear', { type: 'button', title: 'Remove all notifications from this list', onclick: async (e) => {
      e.stopPropagation();
      clearAll.disabled = true;
      try { await post('/notifications/clear-all', { upToId: Math.max(...items.map((n) => Number(n.id))) }); nothing(); toast('Notifications cleared'); refreshSummary(); } catch (x) { clearAll.disabled = false; toastError(x); }
    } }, icon('trash'), 'Clear all');
    list.append(h('div.notif-head', h('b', 'Notifications'), items.length ? allRead : null, items.length ? clearAll : null));
    if (!items.length) { nothing(); return; }
    for (const n of items) {
      const k = kindOf(n.event_code);
      const row = h('button.notif', { type: 'button', class: n.read_at ? '' : 'unread', style: { textAlign: 'left', border: 0, width: '100%', background: undefined } },
        h('span.ni', icon(k.ic)),
        h('div', { style: { flex: '1', minWidth: '0' } }, ...bellText(n), h('div.small.light', ago(n.created_at))));
      row.addEventListener('click', async () => {
        list.remove();
        if (!n.read_at) { try { await post(`/notifications/${n.id}/read`); poll(); } catch (_) { /* ignore */ } }
        if (n.link_path) go(n.link_path.split('#')[0]);
      });
      const x = h('button.icon-btn.notif-x', { type: 'button', 'aria-label': `Clear: ${n.title}`, title: 'Clear', onclick: async (e) => {
        e.stopPropagation(); x.disabled = true;
        try { await post(`/notifications/${n.id}/clear`); line.remove(); if (!list.querySelector('.notif-row')) nothing(); refreshSummary(); } catch (err) { x.disabled = false; toastError(err); }
      } }, icon('x'));
      const line = h('div.notif-row', row, x);
      list.append(line);
    }
  } catch (e) { list.remove(); toastError(e); }
}

export async function signOut() {
  await pushSignOut(); // item 163: this device gets no more alerts for this person
  try { await post('/auth/logout'); } catch (_) { /* already gone */ }
  resetShell();
  token.clear();
  session.me = null;
  go('/login', { replace: true });
}
