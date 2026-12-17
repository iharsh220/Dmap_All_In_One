'use strict';
// Item 36 (legacy admin panel copy): shared data. Same JSON shape as legacy adminController / whatsNew.
const fs = require('fs');
const path = require('path');
const { select } = require('../../utils/db');

// legacy status codes (the admin pages filter and colour by these)
const WORK_REQUEST_STATUSES = ['draft', 'pending', 'accepted', 'assigned', 'in_progress', 'completed', 'rejected', 'deferred', 'cancelled'];
const TASK_STATUSES = WORK_REQUEST_STATUSES;
const ISSUE_STATUSES = ['m_pending', 'm_accepted', 'u_pending', 'u_accepted', 'in_progress', 'completed', 'rejected', 'on_hold', 'cancelled'];
const LEAVE_DAY_TYPES = ['Full day', 'Half day', 'Short Hours', 'WFH', 'Optional Leave'];

const ADMIN = ['PLATFORM_ADMIN', 'TENANT_ADMIN'];
const MANAGERS = ['MANAGER', 'CREATIVE_LEAD', 'CREATIVE_HEAD'];

async function roleCodes(user) {
  if (user._legacyRoles) return user._legacyRoles;
  const rows = await select(`SELECT DISTINCT r.code FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
    WHERE g.user_id = ? AND g.revoked_at IS NULL AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`, [user.id]);
  user._legacyRoles = rows.map((r) => r.code);
  return user._legacyRoles;
}
// legacy job role ids: 1 Super Admin, 2 Creative Manager, 3 Creative Lead, 0 others
async function jobRoleId(user) {
  const r = await roleCodes(user);
  return r.some((x) => ADMIN.includes(x)) ? 1 : r.includes('CREATIVE_HEAD') || r.includes('MANAGER') ? 2 : r.includes('CREATIVE_LEAD') ? 3 : 0;
}
// item 105 (T2): the Creative Head has the pages of a manager, but sees every vertical
const isHead = async (user) => (await roleCodes(user)).includes('CREATIVE_HEAD');

const usersWithRoles = (tenantId, codes) => select(`SELECT DISTINCT u.name AS v FROM users u
    JOIN user_role_scopes g ON g.user_id = u.id AND g.revoked_at IS NULL JOIN roles r ON r.id = g.role_id
    WHERE u.tenant_id = ? AND u.deleted_at IS NULL AND r.code IN (${codes.map(() => '?').join(',')}) ORDER BY v`, [tenantId, ...codes]);

async function filterOptions(user) {
  const t = user.tenantId;
  const list = (p) => p.then((rows) => rows.map((r) => r.v));
  const fyOf = (c) => `CONCAT('FY ', YEAR(${c}) - (MONTH(${c}) < 4), '-', RIGHT(YEAR(${c}) - (MONTH(${c}) < 4) + 1, 2))`;
  const [requestTypes, projectTypes, taskTypes, divisions, verticals, fys, creative, managers, clients, deadlineFys] = await Promise.all([
    list(select('SELECT DISTINCT name AS v FROM request_types WHERE tenant_id = ? ORDER BY v', [t])),
    list(select('SELECT DISTINCT name AS v FROM project_types WHERE tenant_id = ? ORDER BY v', [t])),
    list(select('SELECT DISTINCT name AS v FROM task_types WHERE tenant_id = ? ORDER BY v', [t])),
    list(select('SELECT DISTINCT name AS v FROM divisions WHERE tenant_id = ? ORDER BY v', [t])),
    list(select("SELECT DISTINCT name AS v FROM divisions WHERE tenant_id = ? AND division_kind = 'creative' ORDER BY v", [t])),
    list(select('SELECT DISTINCT financial_year AS v FROM rate_cards WHERE tenant_id = ? ORDER BY v', [t])),
    list(usersWithRoles(t, ['CREATIVE_HEAD', 'MANAGER', 'CREATIVE_LEAD', 'ARTIST'])),
    list(usersWithRoles(t, [...ADMIN, ...MANAGERS])),
    list(select(`SELECT DISTINCT u.name AS v FROM work_requests wr JOIN users u ON u.id = wr.requester_user_id
      WHERE wr.tenant_id = ? AND wr.deleted_at IS NULL ORDER BY v`, [t])),
    list(select(`SELECT v FROM (SELECT DISTINCT ${fyOf('deadline')} AS v FROM tasks WHERE tenant_id = ? AND deleted_at IS NULL AND deadline IS NOT NULL) fy ORDER BY v DESC`, [t])),
  ]);
  return {
    success: true,
    data: {
      request_types: requestTypes, project_types: projectTypes, task_types: taskTypes, divisions, digilabs_verticals: verticals,
      financial_years: fys, deadline_financial_years: deadlineFys, creative_team: creative, managers, clients,
      priorities: ['low', 'medium', 'high', 'critical'],
      work_request_statuses: WORK_REQUEST_STATUSES, task_statuses: TASK_STATUSES, issue_statuses: ISSUE_STATUSES,
      review_statuses: ['pending', 'approved', 'change_request'],
      review_stages: ['not_started', 'manager_review', 'pm_review', 'change_requested', 'final_approved'],
      leave_day_types: LEAVE_DAY_TYPES, leave_types: ['Planned', 'Unplanned', 'Policy'], leave_statuses: ['Inform', 'Not Inform', 'Same-day Info'],
    },
  };
}

// What's new: the new app's docs/CHANGELOG.md ("## 0.44.0 (2026-12-09): title" + "- " lines)
const CHANGELOG = path.join(__dirname, '..', '..', '..', '..', 'docs', 'CHANGELOG.md');
let cl = null;
function versions() {
  let st;
  try { st = fs.statSync(CHANGELOG); } catch (_) { return []; }
  if (cl && cl.mtime === st.mtimeMs) return cl.list;
  const list = [];
  let cur = null;
  for (const line of fs.readFileSync(CHANGELOG, 'utf8').split('\n')) {
    const m = line.match(/^## (\d+\.\d+\.\d+) \((\d{4}-\d{2}-\d{2})\):?\s*(.*)$/);
    if (m) { cur = { version: m[1], date: m[2], title: m[3].trim(), changes: [] }; list.push(cur); continue; }
    if (/^## /.test(line)) { cur = null; continue; }
    const b = line.match(/^- (.+)$/);
    if (cur && b && cur.changes.length < 12) {
      const text = b[1].replace(/\*\*/g, '').replace(/`/g, '');
      const api = /^(API|DB)\b/.test(text);
      cur.changes.push({ type: api ? 'api' : 'improved', area: api ? 'API' : 'D-Map', text });
    }
  }
  cl = { mtime: st.mtimeMs, list: list.slice(0, 30) };
  return cl.list;
}
async function whatsNew(user) {
  const canSeeApi = (await jobRoleId(user)) > 0;
  const list = versions().map((v) => ({ ...v, changes: canSeeApi ? v.changes : v.changes.filter((c) => c.type !== 'api') }));
  // no popup: the new app shows its own news; the page lists every release
  return { success: true, data: { current: list[0] ? list[0].version : '0.0.0', seen: list[0] ? list[0].version : null, canSeeApi, unseen: [], versions: list } };
}
const whatsNewSeen = (user, body) => ({ success: true, data: { version: String((body && body.version) || ''), saved: false } });

module.exports = { filterOptions, whatsNew, whatsNewSeen, jobRoleId, isHead, roleCodes, WORK_REQUEST_STATUSES, TASK_STATUSES, ISSUE_STATUSES, LEAVE_DAY_TYPES };
