// Who is signed in: user, roles, permissions, plus the workflow catalogue
// (state labels / colours / transitions) and the menu badge numbers.
import { get } from './api.js';

export const session = { me: null, workflow: null, summary: null };

const ADMIN = ['PLATFORM_ADMIN', 'TENANT_ADMIN'];
const MANAGER = ['MANAGER', 'CREATIVE_LEAD', 'CREATIVE_HEAD']; // item 105: the Creative Head = a manager in every vertical

export async function loadSession() {
  const [me, workflow] = await Promise.all([get('/auth/me'), session.workflow ? session.workflow : get('/workflow')]);
  session.me = me;
  session.workflow = workflow;
  // item 169: regional holidays for every work date box (deadline, start, go live ...); weekends are blocked by the calendar itself
  get('/holidays', { kind: 'regional' }).then((r) => { if (window.DMapDate && window.DMapDate.setWorkHolidays) window.DMapDate.setWorkHolidays(r.items || []); }).catch(() => { /* boxes still block weekends */ });
  // keep the legacy admin panel happy: it reads userData.jobRole.id (1 = admin, 2 / 3 = managers)
  try {
    const roles = me.roles.map((r) => r.role);
    const jobRoleId = roles.some((r) => ADMIN.includes(r)) ? 1 : roles.includes('MANAGER') || roles.includes('CREATIVE_HEAD') ? 2 : roles.includes('CREATIVE_LEAD') ? 3 : 0; // 0 = creative team / others (legacy role 4 shows the same pages)
    localStorage.setItem('userData', JSON.stringify({ id: me.id, name: me.name, email: me.email, jobRole: { id: jobRoleId, role_title: (jobRoleId === 2 && roles.includes('CREATIVE_HEAD') ? 'Creative Head' : ['Creative Team', 'Super Admin', 'Creative Manager', 'Creative Lead'][jobRoleId]) || 'Member' }, department: me.department ? { department_name: me.department } : null, pmt: kind() === 'pmt', support: Boolean(me.isSupport) }));
  } catch (_) { /* storage not available */ }
  return me;
}

export const roles = () => (session.me ? session.me.roles.map((r) => r.role) : []);
export const can = (perm) => Boolean(session.me && session.me.permissions.includes(perm));
// item 105 (T1): a requester starts a project for themselves, a manager for a requester
export const canStartProject = () => can('work_request.create') || can('work_request.accept');
export const newLabel = () => (can('work_request.create') ? 'New request' : 'New project');
export const isAdmin = () => roles().some((r) => ADMIN.includes(r));
export const isSupport = () => Boolean(session.me && session.me.isSupport); // item 213: Help required people + admins
export const isManager = () => roles().some((r) => MANAGER.includes(r));
export const isArtist = () => roles().includes('ARTIST');
export const isPmt = () => roles().includes('PMT');

// the main "kind" decides the menu (legacy menus: PMT / creative user / creative manager)
export function kind() {
  if (isAdmin()) return 'admin';
  if (isManager()) return 'manager';
  if (isArtist()) return 'artist';
  if (isPmt()) return 'pmt';
  return 'viewer';
}

export function stateOf(entity, code) {
  const s = session.workflow && session.workflow.states.find((x) => x.entity_type === entity && x.code === code);
  return s || { code, label: code ? code.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase()) : '—', badge_color: 'gray', is_terminal: 0 };
}

// transitions a user could press from this state (the server still decides scope)
export function transitionsFrom(entity, state) {
  if (!session.workflow) return [];
  return session.workflow.transitions.filter((t) => t.entity_type === entity && t.from_state === state && can(t.permission_code));
}

export async function refreshSummary() {
  try { session.summary = await get('/me/summary'); } catch (_) { /* badges are optional */ }
  document.dispatchEvent(new CustomEvent('dmap:summary', { detail: session.summary }));
  return session.summary;
}
