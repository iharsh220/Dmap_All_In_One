#!/usr/bin/env node
/*
 * generate-postman.js
 * Writes docs/postman/DMap_API.postman_collection.json and
 *        docs/postman/DMap_Local.postman_environment.json
 * Run "Run collection" top to bottom: every request saves the ids / rowVersion
 * the next one needs. No password is stored: fill "password" in the environment.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const OUT = path.join(__dirname, '..', 'docs', 'postman');
const id = () => crypto.randomUUID();

// ---- helpers -------------------------------------------------------------
const tests = (lines) => [{ listen: 'test', script: { type: 'text/javascript', exec: lines } }];
const expect = (code) => [`pm.test('status ${code}', () => pm.response.to.have.status(${code}));`];
const save = (pairs) => ['const j = pm.response.code < 300 ? pm.response.json() : {};',
  ...Object.entries(pairs).map(([k, expr]) => `if (${expr} !== undefined) pm.collectionVariables.set('${k}', ${expr});`)];

function req(name, method, url, { body, auth = true, headers = [], test = [], pre = null, desc } = {}) {
  const h = [...headers];
  if (body) h.push({ key: 'Content-Type', value: 'application/json' });
  const r = {
    name,
    request: {
      method,
      header: h,
      url: { raw: `{{baseUrl}}${url}`, host: ['{{baseUrl}}'], path: url.split('?')[0].split('/').filter(Boolean),
        ...(url.includes('?') ? { query: url.split('?')[1].split('&').map((kv) => { const [key, value] = kv.split('='); return { key, value }; }) } : {}) },
      ...(desc ? { description: desc } : {}),
    },
    event: [...(tests(test) || []), ...(pre ? [{ listen: 'prerequest', script: { type: 'text/javascript', exec: pre } }] : [])],
  };
  if (body) r.request.body = { mode: 'raw', raw: JSON.stringify(body, null, 2), options: { raw: { language: 'json' } } };
  if (!auth) r.request.auth = { type: 'noauth' };
  return r;
}
// numbers inside JSON templates: "{{x}}" -> {{x}} (only numeric variables; text stays quoted)
const NUMERIC = /(RowVersion|Version|Id)$/;
const unq = (o) => JSON.parse(JSON.stringify(o));
function fixNums(item) {
  if (item.item) item.item.forEach(fixNums);
  if (item.request && item.request.body && item.request.body.raw) item.request.body.raw = item.request.body.raw.replace(/"(\{\{([A-Za-z0-9_]+)\}\})"/g, (m, v, name) => (NUMERIC.test(name) ? v : m));
}
const folder = (name, items, description) => ({ name, description, item: items });

// task transition with rowVersion bookkeeping
const tt = (name, code, extra = {}, { taskVar = 'taskId', verVar = 'taskRowVersion', status = 200, headers, desc } = {}) =>
  req(name, 'POST', `/tasks/{{${taskVar}}}/transitions/${code}`, {
    body: { rowVersion: `{{${verVar}}}`, ...extra }, headers, desc,
    test: [...expect(status), ...(status === 200 ? [...save({ [verVar]: 'j.rowVersion' }), `pm.test('moved to ' + j.to, () => pm.expect(j.to).to.be.a('string'));`] : [])],
  });
const wt = (name, code, extra = {}, { status = 200, desc } = {}) =>
  req(name, 'POST', `/work-requests/{{wrId}}/transitions/${code}`, {
    body: { rowVersion: '{{wrRowVersion}}', ...extra }, desc,
    test: [...expect(status), ...(status === 200 ? save({ wrRowVersion: 'j.rowVersion' }) : [])],
  });

// ---- request library (one definition, used in module folders AND scenarios) ----
const R = {
  health: () => req('Health', 'GET', '/health', { auth: false, test: [...expect(200), "pm.test('db ok', () => pm.expect(pm.response.json().db).to.eql('ok'));"] }),
  login: () => req('Login', 'POST', '/auth/login', {
    auth: false, body: { email: '{{email}}', password: '{{password}}' },
    test: [...expect(200), 'if (pm.response.code === 200) {', '  const j = pm.response.json();', "  pm.environment.set('token', j.token);", "  pm.environment.set('userId', j.user.id);",
      "  if (j.mustChangePassword) console.warn('mustChangePassword = true: run Auth / Change password first');", '}',
      "if (pm.response.code === 409) console.warn('Already signed in on 5 devices: see error.details.sessions, then send logoutSessionId in the body');"],
    desc: 'Saves token + userId in the environment. Only @alembic.co.in emails are allowed. Max 5 devices: the 6th login answers 409 SESSION_LIMIT with the device list; repeat with `logoutSessionId` to sign one out.' }),
  me: () => req('Me', 'GET', '/auth/me', { test: expect(200) }),
  changePassword: () => req('Change password', 'POST', '/auth/change-password', {
    body: { currentPassword: '{{password}}', newPassword: '{{newPassword}}' },
    test: [...expect(200),
      "if (pm.response.code === 200 && pm.environment.get('newPassword')) {",
      "  pm.environment.set('password', pm.environment.get('newPassword'));",
      "  pm.environment.set('newPassword', '');",
      "}"],
    desc: 'Fill newPassword in the environment (10+ chars, letters + digits, not one of the last 5). On success it becomes `password`.' }),
  logout: () => req('Logout', 'POST', '/auth/logout', { test: expect(200), desc: 'The token stops working. Run Login again to continue.' }),
  sessions: () => req('My signed-in devices', 'GET', '/auth/sessions', { test: expect(200), desc: 'Max 5 devices (setting auth.max_sessions, D-030). `current: true` = this token.' }),
  sessionsOthers: () => req('Sign out all other devices', 'DELETE', '/auth/sessions/others', { test: expect(200), desc: 'Or DELETE /auth/sessions/:id for one device.' }),
  meSummary: () => req('Menu badges (waiting for me, pins, unread)', 'GET', '/me/summary', { test: expect(200) }),
  meUpdates: () => req('Live check: anything new? (every 30 s in the app)', 'GET', '/me/updates?afterId=0', { test: [...expect(200),
    'const j = pm.response.json();', "pm.test('has summary + latestId + items', () => pm.expect(j).to.have.keys('summary', 'latestId', 'items'));"],
    desc: 'The app calls it first without afterId (only remembers latestId), then with afterId = the newest id it has seen. Not logged, does not refresh the idle timer.' }),
  meProfile: () => req('My profile (details, divisions, managers, my numbers)', 'GET', '/me/profile', { test: expect(200) }),
  team: () => req('My Team (members, leave, workload)', 'GET', '/team', { test: [...expect(200),
    'const j = pm.response.json();', "const m = (j.groups[0] || { members: [] }).members.find((x) => !x.me);", "if (m) pm.environment.set('memberId', m.id);"],
    desc: 'Per division: members, on leave today (+ backup), tasks / in review / changes / overdue, load. ?q= searches. Saves {{memberId}} (D-039).' }),
  teamMember: () => req('One team member', 'GET', '/team/members/{{memberId}}', { test: expect(200), desc: '404 when the person is not in your team.' }),
  coversMine: () => req('My leave backups', 'GET', '/me/covers', { test: expect(200), desc: 'canSet = I am a PMT. mine = backups I chose; forMe = where I am the backup (D-038).' }),
  coverCandidates: () => req('Who can be my backup', 'GET', '/me/cover-candidates', { test: expect(200), desc: 'PMT colleagues; same_division first.' }),
  pinsList: () => req('My pins', 'GET', '/pins', { test: expect(200) }),
  pinWr: () => req('Pin work request', 'PUT', '/pins/work-requests/{{wrId}}', { test: expect(200), desc: 'Personal. Pinned items come first in your lists (D-031).' }),
  unpinWr: () => req('Unpin work request', 'DELETE', '/pins/work-requests/{{wrId}}', { test: expect(200) }),
  pinTask: () => req('Pin task', 'PUT', '/pins/tasks/{{taskId}}', { test: expect(200) }),
  unpinTask: () => req('Unpin task', 'DELETE', '/pins/tasks/{{taskId}}', { test: expect(200) }),
  wrAssignees: () => req('Artists for this request (manager)', 'GET', '/work-requests/{{wrId}}/assignees', { test: expect(200), desc: 'Least busy first. Use the id as assigneeUserId.' }),
  wrTurn: () => req('Work requests waiting for me', 'GET', '/work-requests?turn=mine', { test: expect(200), desc: 'Only items where the next step is yours (D-032).' }),
  taskTurn: () => req('Tasks waiting for me', 'GET', '/tasks?turn=mine', { test: expect(200) }),
  logoutCheck: () => req('Token dead after logout -> 401', 'GET', '/auth/me', { test: expect(401) }),
  workflow: () => req('Workflow states + transitions', 'GET', '/workflow', { test: expect(200), desc: 'Labels, colours, whose queue, and which actions exist: used by the UI to build buttons.' }),

  // work requests
  wrCreate: (title = 'Postman test - Diwali banner') => req('Create work request (PMT)', 'POST', '/work-requests', {
    body: { title, description: 'Need 3 sizes of the Diwali banner for app home, Instagram post and the doctor WhatsApp card', requestTypeId: '{{requestTypeId}}',
      requesterDivisionId: '{{requesterDivisionId}}', priority: 'high', executionDate: '{{executionDate}}', brand: 'Alembic',
      brief: { output_devices: ['Mobile'], target_audience: ['Doctors'] } },
    test: [...expect(201), ...save({ wrId: 'j.id', wrRowVersion: 'j.rowVersion' })],
    pre: ["pm.collectionVariables.set('executionDate', new Date(Date.now() + 40 * 864e5).toISOString().slice(0, 10));"],
    desc: 'executionDate = the day the work is used (required). sendOn (optional) = send it on a later working day. Same fields as the legacy form. brief = legacy about_project (labels from GET /reference/brief-options). Answer has team { division, managers, ongoingWorks } for the "Request submitted" screen.' }),
  wrEdit: () => req('Edit request before accept (requester)', 'PUT', '/work-requests/{{wrId}}', {
    body: { title: 'Postman test - Diwali banner (edited)', brief: { output_devices: ['Mobile', 'Desktop'], target_audience: ['Doctors'] }, rowVersion: '{{wrRowVersion}}' },
    test: [...expect(200), ...save({ wrRowVersion: 'j.rowVersion' })],
    desc: 'Only the requester, only in DRAFT / REQUESTED / DEFERRED. After a defer: edit, then transition resubmit. Logged as WORK_REQUEST.UPDATED.' }),
  wrDraft: () => req('Save draft (PMT)', 'POST', '/work-requests', {
    body: { title: 'Postman draft', description: 'draft', requestTypeId: '{{requestTypeId}}', requesterDivisionId: '{{requesterDivisionId}}', draft: true },
    test: [...expect(201), ...save({ wrId: 'j.id', wrRowVersion: 'j.rowVersion' })] }),
  wrList: () => req('List work requests', 'GET', '/work-requests?limit=20', { test: expect(200), desc: 'Order: pinned, waiting for me, open, latest activity (sort=newest = plain newest). Filters: status, mine=true, turn=mine, pinned=true, q (full-text), limit, offset. Answer has total; rows have pinned + my_turn.' }),
  wrMine: () => req('My work requests', 'GET', '/work-requests?mine=true', { test: expect(200) }),
  wrGet: (name = 'Get work request') => req(name, 'GET', '/work-requests/{{wrId}}', {
    test: [...expect(200), ...save({ wrRowVersion: 'j.row_version' })], desc: 'Also refreshes wrRowVersion (system moves like start/complete change it).' }),
  wrSubmitDraft: () => wt('Submit draft (PMT)', 'submit_draft'),
  wrAccept: () => wt('Accept (manager)', 'accept'),
  wrDefer: () => wt('Defer (manager, reason)', 'defer', { reason: 'Please add sizes', deferReason: 'insufficient_details' }),
  wrResubmit: () => wt('Resubmit (PMT)', 'resubmit'),
  wrReject: () => wt('Reject (manager, reason)', 'reject', { reason: 'Duplicate of another request' }),
  wrCancel: () => wt('Cancel (PMT, reason)', 'cancel', { reason: 'Campaign dropped' }, { desc: 'Also cancels every open task of the request.' }),

  // tasks
  taskCreateAssigned: () => req('Create task + assign (manager)', 'POST', '/work-requests/{{wrId}}/tasks', {
    body: { title: 'Banner 1080x1080', taskTypeId: '{{taskTypeId}}', assigneeUserId: '{{userId}}', deadline: '2026-12-20', quantity: 3 },
    test: [...expect(201), ...save({ taskId: 'j.id', taskRowVersion: 'j.rowVersion' })], desc: 'assigneeUserId = yourself here; use an artist user id in real use.' }),
  taskCreateUnassigned: () => req('Create task unassigned (manager)', 'POST', '/work-requests/{{wrId}}/tasks', {
    body: { title: 'Spare task', taskTypeId: '{{taskTypeId}}' },
    test: [...expect(201), ...save({ taskId: 'j.id', taskRowVersion: 'j.rowVersion' })] }),
  taskList: () => req('List tasks', 'GET', '/tasks?limit=20', { test: expect(200), desc: 'Order: pinned, waiting for me, open, latest activity (sort=newest = plain newest). Filters: status, workRequestId, mine=true, turn=mine, pinned=true. Artists see only their own tasks.' }),
  taskMine: () => req('My tasks (assigned to me)', 'GET', '/tasks?mine=true', { test: expect(200) }),
  taskGet: () => req('Get task (revisions, submissions, decisions, history)', 'GET', '/tasks/{{taskId}}', {
    test: [...expect(200), ...save({ taskRowVersion: 'j.row_version' })], desc: 'Also refreshes taskRowVersion.' }),
  assign: () => tt('Assign (manager)', 'assign', { assigneeUserId: '{{userId}}' }, { desc: 'From UNASSIGNED.' }),
  reassign: () => tt('Reassign (manager, reason)', 'reassign', { assigneeUserId: '{{userId}}', reason: 'Artist on leave' }),
  hold: () => tt('Hold (manager, reason)', 'hold', { reason: 'Waiting for copy' }),
  resume: () => tt('Resume (back to saved state)', 'resume'),
  cancel: () => tt('Cancel task (manager, reason)', 'cancel', { reason: 'Not needed' }),
  accept: (n = 'Accept task (artist)') => tt(n, 'artist_accept'),
  decline: () => tt('Decline task (artist, reason)', 'artist_decline', { reason: 'Not my skill set' }),
  start: (n = 'Start (artist)') => tt(n, 'start'),
  submitIdem: () => {
    const r = req('Submit R1.S1 (artist, Idempotency-Key)', 'POST', '/tasks/{{taskId}}/transitions/submit', {
      headers: [{ key: 'Idempotency-Key', value: '{{idemKey}}' }],
      body: { rowVersion: '{{taskRowVersion}}', comment: 'First cut', link: 'https://example.com/v1' },
      test: [...expect(200), ...save({ taskRowVersion: 'j.rowVersion' }), "pm.test('version label', () => pm.expect(j.versionLabel).to.match(/^R\\d+\\.S\\d+$/));"] });
    r.event.push({ listen: 'prerequest', script: { type: 'text/javascript', exec: [
      "pm.collectionVariables.set('idemKey', 'pm-' + Date.now());",
      "pm.collectionVariables.set('idemVersion', pm.collectionVariables.get('taskRowVersion'));"] } });
    return r;
  },
  submitReplay: () => req('Submit again, same key (replayed, no new row)', 'POST', '/tasks/{{taskId}}/transitions/submit', {
    headers: [{ key: 'Idempotency-Key', value: '{{idemKey}}' }],
    body: { rowVersion: '{{idemVersion}}', comment: 'First cut', link: 'https://example.com/v1' },
    test: [...expect(200), "pm.test('replayed', () => pm.expect(pm.response.headers.get('Idempotent-Replay')).to.eql('true'));"],
    desc: 'Simulates a double click: the first answer is returned again.' }),
  submit: (n = 'Submit (artist)', comment = 'Updated') => tt(n, 'submit', { comment, link: 'https://example.com/v2' }),
  mgrApprove: (n = 'Manager approve') => tt(n, 'manager_approve'),
  mgrReject: () => tt('Manager reject (reason)', 'manager_reject', { reason: 'Logo too small' }),
  pmtApprove: (n = 'PMT approve (COMPLETED)') => tt(n, 'pmt_approve'),
  pmtChanges: () => tt('PMT request changes (reason, opens next revision)', 'pmt_request_changes', { reason: 'Change the tagline', deadline: '2026-12-28', changeTypeIds: [] }),
  postCompletionChange: () => tt('Change on completed task (PMT, reason)', 'post_completion_change', { reason: 'Client wants a new size', deadline: '2027-01-05' },
    { desc: 'Reopens the request; the task gets the next revision.' }),
  acceptChange: () => tt('Accept change (manager)', 'accept_change'),
  assignChange: () => tt('Assign change (manager)', 'assign_change', { assigneeUserId: '{{userId}}' }),

  // notifications
  notifList: () => req('My notifications', 'GET', '/notifications?limit=30', {
    test: [...expect(200), 'const j = pm.response.json();', "if (j.items.length) pm.collectionVariables.set('notificationId', j.items[0].id);"],
    desc: 'You are never notified about your own actions, so a single admin sees few or none.' }),
  notifReadAll: () => req('Mark all my notifications read', 'POST', '/notifications/read-all', { test: expect(200) }),
  notifRead: () => {
    const r = req('Mark notification read', 'POST', '/notifications/{{notificationId}}/read', { test: expect(200) });
    r.event.push({ listen: 'prerequest', script: { type: 'text/javascript', exec: [
      "if (!pm.collectionVariables.get('notificationId')) { console.log('no notification yet - skipped'); pm.execution.skipRequest(); }"] } });
    return r;
  },

  // admin: users
  stamp: () => {
    const r = req('Make a unique stamp (for test names)', 'GET', '/health', { auth: false, test: expect(200),
      desc: 'Sets {{stamp}} so test users / master rows get unique names. Every admin row created here is real: they are deactivated or deleted at the end.' });
    r.event.push({ listen: 'prerequest', script: { type: 'text/javascript', exec: ["pm.collectionVariables.set('stamp', String(Date.now()).slice(-7));"] } });
    return r;
  },
  userList: () => req('List users', 'GET', '/admin/users?limit=50', { test: expect(200), desc: 'Filters: q (name/email), status, role, divisionId, limit, offset. Managers see only members of their divisions.' }),
  userCreate: (name = 'Create user (temporary password)', role = 'ARTIST') => req(name, 'POST', '/admin/users', {
    body: { name: `Postman ${role} {{stamp}}`, email: `postman.${role.toLowerCase()}.{{stamp}}@alembic.co.in`, divisionIds: ['{{handlingDivisionId}}'],
      grants: [{ role, scopeType: 'division', scopeId: '{{handlingDivisionId}}', reason: 'Postman test' }] },
    test: [...expect(201), ...save({ newUserId: 'j.id' }), "pm.test('temporary password returned once', () => pm.expect(j.temporaryPassword).to.be.a('string'));"],
    desc: 'Only @alembic.co.in emails. Without temporaryPassword the API makes one and returns it ONCE; the user must change it at first login.' }),
  userGet: () => req('Get user (grants, divisions, sessions)', 'GET', '/admin/users/{{newUserId}}', { test: expect(200), desc: 'Logged as DATA.USER_VIEWED.' }),
  userUpdate: () => req('Update user', 'PATCH', '/admin/users/{{newUserId}}', { body: { name: 'Postman renamed {{stamp}}', phone: '9000000000' },
    test: [...expect(200), "pm.test('changed', () => pm.expect(pm.response.json().changed).to.include('name'));"] }),
  userReset: () => req('Reset password (admin)', 'POST', '/admin/users/{{newUserId}}/reset-password', { body: { reason: 'Forgot password' },
    test: [...expect(200), "pm.test('new temporary password', () => pm.expect(pm.response.json().temporaryPassword).to.be.a('string'));"],
    desc: 'Signs the user out everywhere. Optional: temporaryPassword to choose it yourself.' }),
  userUnlock: () => req('Unlock user', 'POST', '/admin/users/{{newUserId}}/unlock', { test: ["pm.test('200 or 409 (not locked)', () => pm.expect(pm.response.code).to.be.oneOf([200, 409]));"] }),
  userSessions: () => req('Sign out everywhere', 'POST', '/admin/users/{{newUserId}}/revoke-sessions', { body: { reason: 'Lost laptop' }, test: expect(200) }),
  userDeactivate: () => req('Deactivate user (reason)', 'POST', '/admin/users/{{newUserId}}/deactivate', { body: { reason: 'Left the company' }, test: expect(200) }),
  userActivate: () => req('Activate user', 'POST', '/admin/users/{{newUserId}}/activate', { body: {}, test: expect(200) }),
  userDelete: (name = 'Delete user (soft, reason)') => req(name, 'DELETE', '/admin/users/{{newUserId}}', { body: { reason: 'Postman test cleanup' }, test: expect(200),
    desc: 'Soft delete: the row stays (history keeps actor ids); grants, memberships and sessions are closed.' }),
  memberAdd: () => req('Add to division', 'POST', '/admin/users/{{newUserId}}/divisions', { body: { divisionId: '{{requesterDivisionId}}', isPrimary: false }, test: expect(201) }),
  memberRemove: () => req('Remove from division (reason)', 'DELETE', '/admin/users/{{newUserId}}/divisions/{{requesterDivisionId}}', { body: { reason: 'Moved team' }, test: expect(200) }),
  // admin: roles + grants
  roles: () => req('Roles with permissions', 'GET', '/admin/roles', { test: expect(200) }),
  permissions: () => req('Permission catalog', 'GET', '/admin/permissions', { test: expect(200) }),
  grants: () => req('User grants (history)', 'GET', '/admin/users/{{newUserId}}/grants?history=true', { test: expect(200) }),
  grantAdd: () => req('Grant role (VIEWER on a division, until a date)', 'POST', '/admin/users/{{newUserId}}/grants', {
    body: { role: 'VIEWER', scopeType: 'division', scopeId: '{{requesterDivisionId}}', validTo: '2030-12-31', reason: 'Postman test' },
    test: [...expect(201), ...save({ grantId: 'j.id' })], desc: 'scopeType: tenant | department | division | project. The role must allow that scope.' }),
  grantRevoke: () => req('Revoke grant (reason)', 'POST', '/admin/grants/{{grantId}}/revoke', { body: { reason: 'Postman test' }, test: expect(200),
    desc: 'The last active Admin grant of the organization cannot be revoked (422 LAST_ADMIN).' }),
  // admin: master data
  masterList: (type, n) => req(n || `List ${type}`, 'GET', `/admin/master/${type}`, { test: expect(200) }),
  deptCreate: () => req('Create department', 'POST', '/admin/master/departments', { body: { name: 'Postman Dept {{stamp}}' },
    test: [...expect(201), ...save({ departmentId: 'j.id' })] }),
  divCreate: () => req('Create division', 'POST', '/admin/master/divisions', {
    body: { name: 'Postman Div {{stamp}}', departmentId: '{{departmentId}}', divisionKind: 'creative' }, test: [...expect(201), ...save({ divisionId: 'j.id' })] }),
  divUpdate: () => req('Update division', 'PATCH', '/admin/master/divisions/{{divisionId}}', { body: { code: 'PM{{stamp}}', description: 'Postman test' }, test: expect(200) }),
  divDeactivate: () => req('Deactivate division (reason)', 'POST', '/admin/master/divisions/{{divisionId}}/deactivate', { body: { reason: 'Postman test cleanup' }, test: expect(200) }),
  deptDeactivate: () => req('Deactivate department (reason)', 'POST', '/admin/master/departments/{{departmentId}}/deactivate', { body: { reason: 'Postman test cleanup' }, test: expect(200) }),
  rtDivisions: () => req('Route request type to divisions', 'PUT', '/admin/master/request-types/{{requestTypeId}}/divisions', {
    body: { divisionIds: ['{{handlingDivisionId}}'] }, test: expect(200), desc: 'Replaces the whole list of creative divisions that handle this request type.' }),
  ref: (type) => req(`Reference: ${type}`, 'GET', `/reference/${type}`, { test: expect(200), desc: 'Active rows for dropdowns. Any signed-in user.' }),
  // admin: handover
  hoList: () => req('List handovers', 'GET', '/admin/handovers', { test: expect(200) }),
  hoDraft: () => req('Draft handover (me -> new manager)', 'POST', '/admin/handovers', {
    body: { fromUserId: '{{userId}}', toUserId: '{{newUserId}}', scopeType: 'division', scopeId: '{{handlingDivisionId}}',
      reason: 'Postman test handover', revokeSourceAccess: false },
    test: [...expect(201), ...save({ handoverId: 'j.id' }), "pm.test('items found', () => pm.expect(j.itemsTotal).to.be.above(0));"],
    desc: 'Lists every pending item of the old manager in the scope. The new manager must already have MANAGER on the scope. revokeSourceAccess=false keeps your own Admin access.' }),
  hoGet: () => req('Get handover (items)', 'GET', '/admin/handovers/{{handoverId}}', { test: expect(200) }),
  hoComplete: () => req('Complete handover', 'POST', '/admin/handovers/{{handoverId}}/complete', {
    test: [...expect(200), "pm.test('transferred', () => pm.expect(pm.response.json().itemsTransferred).to.be.above(0));"] }),
  hoCancel: () => req('Cancel handover (reason)', 'POST', '/admin/handovers/{{handoverId}}/cancel', { body: { reason: 'Not needed' },
    test: ["pm.test('200, or 422 when already completed', () => pm.expect(pm.response.code).to.be.oneOf([200, 422]));"] }),

  // comments
  cWr: () => req('Comment on the request', 'POST', '/work-requests/{{wrId}}/comments', { body: { body: 'Please use the new logo' },
    test: [...expect(201), ...save({ commentId: 'j.publicId' })], desc: 'visibility: all_parties (default) or internal (creative team only). parentCommentId for a reply.' }),
  cTask: () => req('Comment on the task (internal)', 'POST', '/tasks/{{taskId}}/comments', { body: { body: 'Client logo is low-res', visibility: 'internal' },
    test: [...expect(201), ...save({ commentId: 'j.publicId' })] }),
  cListWr: () => req('Request comments', 'GET', '/work-requests/{{wrId}}/comments', { test: expect(200), desc: '?taskId= or ?scope=request. PMT never sees internal comments.' }),
  cListTask: () => req('Task comments', 'GET', '/tasks/{{taskId}}/comments', { test: expect(200) }),
  cEdit: () => req('Edit my comment', 'PATCH', '/comments/{{commentId}}', { body: { body: 'Edited text' }, test: expect(200), desc: 'Author only. The old text is kept in the history.' }),
  cHistory: () => req('Comment edit history', 'GET', '/comments/{{commentId}}/history', { test: expect(200) }),
  cHide: () => req('Hide comment (moderator, reason)', 'POST', '/comments/{{commentId}}/hide', { body: { reason: 'Posted on the wrong task' }, test: expect(200) }),
  // files
  fUpload: (where) => {
    const url = where === 'task' ? '/tasks/{{taskId}}/attachments' : '/work-requests/{{wrId}}/attachments';
    const r = req(`Upload file to the ${where} (choose a file)`, 'POST', url, {
      test: [...expect(201), ...save({ attachmentId: 'j.publicId' })],
      desc: 'Body → form-data: pick a file in the "file" row. Allowed: tenant setting upload.allowed_extensions, max upload.max_file_mb. The content must match the extension. purpose: PMT → pmt_upload / request_brief / change_reference; creative → other / submission / comment / change_reference.' });
    r.request.body = { mode: 'formdata', formdata: [{ key: 'file', type: 'file', src: [] }, { key: 'purpose', value: where === 'task' ? 'other' : 'request_brief', type: 'text' }] };
    return r;
  },
  fListWr: () => req('Request files', 'GET', '/work-requests/{{wrId}}/attachments', { test: expect(200), desc: 'PMT sees only its own uploads and files shared with PMT.' }),
  fListTask: () => req('Task files', 'GET', '/tasks/{{taskId}}/attachments', { test: expect(200) }),
  fDownload: () => req('Download file', 'GET', '/attachments/{{attachmentId}}/download', { test: expect(200), desc: 'Always sent as a download. Logged as DATA.ATTACHMENT_DOWNLOADED. In Postman use "Send and Download".' }),
  fShare: () => req('Share file with PMT (manager)', 'POST', '/attachments/{{attachmentId}}/share', { test: expect(200) }),
  fUnshare: () => req('Unshare file', 'POST', '/attachments/{{attachmentId}}/unshare', { test: expect(200) }),
  fDelete: () => req('Delete file (soft, reason)', 'DELETE', '/attachments/{{attachmentId}}', { body: { reason: 'Wrong file' }, test: expect(200),
    desc: 'Uploader (not for submission files) or someone with attachment.delete.' }),

  // ---- 09 background jobs (docs/WORKERS.md)
  jScheduled: () => req('Scheduled jobs (+ last run)', 'GET', '/admin/jobs/scheduled', { test: [...expect(200),
    'const j = pm.response.json();', "const p = j.items.find((x) => x.code === 'log_retention_purge');", "if (p) pm.collectionVariables.set('jobId', p.id);"],
    desc: 'Every cron job: expression, time zone, next run (UTC), last run status. Saves {{jobId}} = log_retention_purge.' }),
  jRuns: () => req('Run history of a job', 'GET', '/admin/jobs/scheduled/{{jobId}}/runs?limit=20', { test: expect(200) }),
  jRunNow: () => req('Run now (log_retention_purge)', 'POST', '/admin/jobs/scheduled/{{jobId}}/run', { body: { reason: 'Postman check' }, test: expect(200),
    desc: 'Tenant admin: only tenant-aware jobs (task_auto_start, pmt_review_reminder, log_retention_purge), for the own tenant. Logged as JOB.RETRIED_MANUALLY.' }),
  jOutbox: () => req('Outbox (failed / dead)', 'GET', '/admin/jobs/outbox?status=FAILED,DEAD&limit=50', { test: [...expect(200),
    'const j = pm.response.json();', "if (j.items.length) pm.collectionVariables.set('outboxId', j.items[0].id);", "pm.test('counts', () => pm.expect(j.counts).to.have.property('DONE'));"],
    desc: 'Filters: status (comma list), jobType. counts = rows per status for the tenant.' }),
  jOutboxAll: () => req('Outbox (all, newest first)', 'GET', '/admin/jobs/outbox?limit=20', { test: [...expect(200),
    'const j = pm.response.json();', "if (j.items.length && !pm.collectionVariables.get('outboxId')) pm.collectionVariables.set('outboxId', j.items[0].id);"] }),
  jOutboxGet: () => req('Outbox job detail (attempts + mail deliveries)', 'GET', '/admin/jobs/outbox/{{outboxId}}', { test: expect(200) }),
  jRetry: () => req('Retry a FAILED / DEAD job', 'POST', '/admin/jobs/outbox/{{outboxId}}/retry', { body: { reason: 'SMTP fixed' },
    test: ["pm.test('200 or 409 (not failed)', () => pm.expect(pm.response.code).to.be.oneOf([200, 409]));"], desc: '409 NOT_RETRYABLE when the job is not FAILED / DEAD.' }),
  jDeliveries: () => req('Email delivery attempts', 'GET', '/admin/jobs/deliveries?limit=50', { test: expect(200), desc: 'status=SENT / FAILED. Addresses are masked.' }),

  // ---- 10 log viewer (docs/LOG_VIEWER.md); every call here is itself logged
  lSummary: () => req('Security summary (last 24 h)', 'GET', '/admin/logs/summary?hours=24', { test: expect(200),
    desc: 'Logins ok / failed / locked, top failed emails, security events, API 4xx / 5xx + slow routes, top errors, outbox + job failures.' }),
  lTypes: () => req('Event catalog (filter dropdown)', 'GET', '/admin/logs/event-types', { test: expect(200) }),
  lAudit: () => req('Audit log (last 7 days)', 'GET', '/admin/logs/audit?limit=50', { test: [...expect(200),
    'const j = pm.response.json();', "if (j.items.length) pm.collectionVariables.set('logId', j.items[0].id);"],
    desc: 'Filters (comma list = any of): eventCode, category, outcome, severity, actorType, actorUserId, entityType, entityId, workRequestId, taskId, divisionId, correlationId, q; from / to (UTC date or ISO, max 366 days). Saves {{logId}}.' }),
  lAuditWr: () => req('Audit log of one work request', 'GET', '/admin/logs/audit?workRequestId={{wrId}}&from=2026-01-01', { test: expect(200) }),
  lAuditGet: () => req('Audit entry detail (before / after + related)', 'GET', '/admin/logs/audit/{{logId}}', { test: expect(200) }),
  lExport: () => req('Export audit log (CSV)', 'GET', '/admin/logs/audit/export?format=csv', { test: expect(200),
    desc: 'audit.export. Max 10 000 rows (X-Export-Truncated header). format=json also works. Logged as DATA.AUDIT_LOG_EXPORTED.' }),
  lAuth: () => req('Failed logins', 'GET', '/admin/logs/auth?eventCode=AUTH.LOGIN_FAILED', { test: expect(200), desc: 'Also: userId, failureReason, ip, q (typed email).' }),
  lSecurity: () => req('Security events', 'GET', '/admin/logs/security', { test: expect(200), desc: 'Denied access, scope violations, blocked uploads ...' }),
  lApi: () => req('API calls with errors (4xx)', 'GET', '/admin/logs/api?statusClass=4xx', { test: expect(200), desc: 'Also: route, method, status, userId, minMs (slow calls), requestId.' }),
  lErrors: () => req('Server errors', 'GET', '/admin/logs/errors', { test: expect(200), desc: 'Filters: level, source (api/worker/scheduler), fingerprint. Stack only in /admin/logs/errors/:id.' }),
  lData: () => req('Who viewed / downloaded / exported', 'GET', '/admin/logs/data-access', { test: expect(200) }),
  lRetention: () => req('Retention policies', 'GET', '/admin/logs/retention', { test: expect(200),
    desc: 'To change: PATCH /admin/logs/retention/:table { retainDays (30-3650) and/or legalHold, reason } - audit.retention_manage.' }),
  lPurges: () => req('Purge runs', 'GET', '/admin/logs/purge-runs', { test: expect(200) }),

  // ---- 11 leaves (docs/LEAVES.md)
  lvOptions: () => req('Leave options (day types, reasons)', 'GET', '/leaves/options', { test: expect(200) }),
  lvUsers: () => req('People I can record leaves for', 'GET', '/leaves/users', { test: expect(200), desc: 'Self (leave.apply) + team (leave.manage) or everyone (admin).' }),
  lvCreate: () => req('Record a leave (own)', 'POST', '/leaves', {
    body: { fromDate: '2026-12-28', toDate: '2026-12-29', dayType: 'Full day', leaveType: 'Planned', informStatus: 'Inform', leaveReason: 'Personal', remark: 'Postman test' },
    test: [...expect(201), ...save({ leaveId: 'j.id' })],
    desc: 'userId (optional) = record for a team member (leave.manage). days_count is calculated (Sat/Sun not counted, Half day 0.5). Sends the "Leave applied" email (employee, CC managers + LEAVE_CC_EMAIL). Saves {{leaveId}}.' }),
  lvList: () => req('My leaves', 'GET', '/leaves', { test: expect(200), desc: 'view=team for team leaves (leave.view). Filters: from, to (overlap), userId, divisionId, dayType, leaveType, informStatus, leaveReason, q.' }),
  lvTeam: () => req('Team leaves (this month)', 'GET', '/leaves?view=team&from=2026-12-01&to=2026-12-31', { test: expect(200) }),
  lvGet: () => req('Leave detail (history + email status)', 'GET', '/leaves/{{leaveId}}', { test: expect(200) }),
  lvUpdate: () => req('Edit a leave', 'PATCH', '/leaves/{{leaveId}}', { body: { toDate: '2026-12-28', reason: 'One day only' }, test: expect(200),
    desc: 'Only changed fields are logged (LEAVE.UPDATED). checkerRemark: admin only. 409 NO_CHANGE when nothing changes.' }),
  lvKpis: () => req('Leave KPIs', 'GET', '/leaves/kpis?from=2026-12-01&to=2026-12-31', { test: expect(200) }),
  lvExport: () => req('Export leaves (CSV)', 'GET', '/leaves/export?format=csv&from=2026-12-01&to=2026-12-31', { test: expect(200), desc: 'format=json also works. Max 10 000 rows. Logged as DATA.REPORT_EXPORTED.' }),
  lvDelete: () => req('Delete a leave', 'DELETE', '/leaves/{{leaveId}}', { body: { reason: 'Postman test' }, test: expect(200) }),

  // ---- 12 daily work report (docs/WORK_REPORTS.md)
  wrpOptions: () => req('Work report options', 'GET', '/work-reports/options', { test: expect(200),
    desc: 'Work types, operational tasks, statuses, own divisions, task types, people you can log for.' }),
  wrpCreate: () => req('Log work (Operational, admin vertical)', 'POST', '/work-reports', {
    body: { divisionId: null, workName: 'Postman test', workType: 'Operational', operationalTask: 'Meeting', startDate: '2026-12-07', quantity: 1, status: 'Completed' },
    test: [...expect(201), ...save({ workReportId: 'j.id' })],
    desc: 'Task / Changes need taskTypeId; Operational needs operationalTask. divisionId null = "Operational" vertical (tenant-wide work_report.manage only); omit it to use your own division. userId = log for a team member. Saves {{workReportId}}.' }),
  wrpList: () => req('My work report', 'GET', '/work-reports', { test: expect(200), desc: 'view=team for the team. Filters: from, to, userId, divisionId, taskTypeId, status, workType, q.' }),
  wrpTeam: () => req('Team work report (this month)', 'GET', '/work-reports?view=team&from=2026-12-01&to=2026-12-31', { test: expect(200) }),
  wrpGet: () => req('Work report entry (with history)', 'GET', '/work-reports/{{workReportId}}', { test: expect(200) }),
  wrpUpdate: () => req('Edit an entry', 'PATCH', '/work-reports/{{workReportId}}', { body: { quantity: 2, reason: 'Postman edit' }, test: expect(200) }),
  wrpExport: () => req('Export work report (CSV)', 'GET', '/work-reports/export?view=team&format=csv', { test: expect(200) }),
  dash: () => req('Dashboard (last 90 days)', 'GET', '/dashboard', { test: expect(200),
    desc: 'from / to (YYYY-MM-DD, max 366 days), divisionId. Same scope as the lists; artists see only their tasks.' }),
  fActList: () => req('Field activities', 'GET', '/field/activities', { test: expect(200), desc: 'HO: activities of your divisions (status, divisionId, q). Field user: active ones for your level.' }),
  fActCreate: () => req('Create activity (HO)', 'POST', '/field/activities', { body: { divisionId: '{{divisionId}}', name: 'Postman activity', visibleTo: ['MR', 'AM'], startDate: '2026-12-01', endDate: '2026-12-31', activityLink: 'https://example.com/activity' },
    test: ["pm.test('201 or 400 (no divisionId yet)', () => pm.expect(pm.response.code).to.be.oneOf([201, 400]));", "if (pm.response.code === 201) pm.collectionVariables.set('activityId', pm.response.json().id);"],
    desc: 'visibleTo: list of MR, AM, RM, ZM, NSM, HO or "ALL". Links must be http(s). Saves {{activityId}}.' }),
  fActDelete: () => req('Delete activity (HO)', 'DELETE', '/field/activities/{{activityId}}', { body: { reason: 'Postman test' },
    test: ["pm.test('200 or 404', () => pm.expect(pm.response.code).to.be.oneOf([200, 404]));"] }),
  fDoctors: () => req('Doctors', 'GET', '/field/doctors', { test: expect(200), desc: 'q, sapCode, divisionId. Field users: own (+ reporting) doctors.' }),
  fUsers: () => req('Field users (HO)', 'GET', '/field/users', { test: expect(200), desc: 'level (MR ... HO), q.' }),
  uSendLink: () => req('Email a set-password link', 'POST', '/admin/users/{{newUserId}}/send-password-link', { body: { reason: 'Postman test' },
    test: ["pm.test('200 (sent true/false) or 404', () => pm.expect(pm.response.code).to.be.oneOf([200, 404]));"],
    desc: 'invite (never signed in, 7 days) or password_reset (24 h). Answer: { sent, reason?, purpose, expiresAt }. The token is only in the email. Public pages call POST /auth/password-link/check and /use.' }),
  wrpDelete: () => req('Delete an entry', 'DELETE', '/work-reports/{{workReportId}}', { body: { reason: 'Postman test' }, test: expect(200) }),
};

// ---- collection ----------------------------------------------------------------
const collection = {
  info: {
    _postman_id: id(),
    name: 'DMap All-in-One API',
    description: [
      'DMap revamp API. Full docs: docs/API.md and docs/POSTMAN.md.',
      '',
      '**Setup:** import the environment "DMap Local", select it, put your password in `password`, then run `01 Auth / Login`.',
      '',
      '**Folders**',
      '- `00`-`06`: one folder per module, for clicking single requests. Ids and rowVersion are saved in collection variables as you go.',
      '- `07 Admin`: users, roles + grants, master data, manager handover (Admin only).',
      '- `08 Comments + Files`: comments (internal / all parties, edit history, hide) and file upload / download / share with PMT.',
      '- `90 Scenarios`: complete flows in the right order. Right-click a scenario and choose **Run folder**. E and F test the admin API and clean up after themselves.',
      '',
      'The admin (TENANT_ADMIN, tenant scope) can do every step, so in the scenarios you play PMT, manager and artist yourself.',
      'Errors look like `{ error: { code, message, details, requestId } }`. Find the requestId in error_logs / api_request_logs.',
    ].join('\n'),
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
  },
  auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}', type: 'string' }] },
  variable: ['wrId', 'wrRowVersion', 'taskId', 'taskRowVersion', 'notificationId', 'idemKey', 'idemVersion', 'stamp', 'newUserId', 'grantId', 'departmentId', 'divisionId', 'handoverId', 'commentId', 'attachmentId', 'jobId', 'outboxId', 'logId', 'leaveId', 'workReportId', 'activityId'].map((key) => ({ key, value: '' })),
  item: [
    folder('00 Health', [R.health()]),
    folder('01 Auth', [R.login(), R.me(), R.sessions(), R.sessionsOthers(), R.changePassword(), R.logout()]),
    folder('02 Work Requests', [
      folder('Read', [R.wrList(), R.wrMine(), R.wrTurn(), R.wrGet()]),
      folder('Create', [R.wrCreate(), R.wrEdit(), R.wrDraft()]),
      folder('Actions - PMT', [R.wrSubmitDraft(), R.wrResubmit(), R.wrCancel()]),
      folder('Actions - Manager', [R.wrAccept(), R.wrDefer(), R.wrReject()]),
    ], 'Uses {{wrId}} / {{wrRowVersion}} (set by Create or Get).'),
    folder('03 Tasks', [
      folder('Read', [R.taskList(), R.taskMine(), R.taskTurn(), R.taskGet()]),
      folder('Create (manager)', [R.wrAssignees(), R.taskCreateAssigned(), R.taskCreateUnassigned()]),
      folder('Actions - Manager', [R.assign(), R.reassign(), R.hold(), R.resume(), R.cancel()]),
      folder('Actions - Artist', [R.accept(), R.decline(), R.start(), R.submitIdem(), R.submitReplay()]),
      folder('Review - Manager', [R.mgrApprove(), R.mgrReject()]),
      folder('Review - PMT', [R.pmtApprove(), R.pmtChanges(), R.postCompletionChange()]),
      folder('Change requests - Manager', [R.acceptChange(), R.assignChange()]),
    ], 'Uses {{taskId}} / {{taskRowVersion}} (set by Create or Get). Each action answers { from, to, transition, rowVersion }.'),
    folder('04 Notifications', [R.notifList(), R.notifRead(), R.notifReadAll()]),
    folder('05 Reference', [R.workflow(), R.ref('divisions'), R.ref('request-types'), R.ref('project-types'), R.ref('brief-options'), R.ref('task-types'), R.ref('change-types'), R.ref('departments')]),
    folder('06 Negative checks', [
      req('No token -> 401', 'GET', '/tasks', { auth: false, test: expect(401) }),
      req('Email outside @alembic.co.in -> 401', 'POST', '/auth/login', { auth: false, body: { email: 'someone@gmail.com', password: 'whatever-123' }, test: expect(401) }),
      req('Stale rowVersion -> 409', 'POST', '/tasks/{{taskId}}/transitions/hold', { body: { rowVersion: 1, reason: 'x' }, test: expect(409) }),
      tt('Action not allowed in this state -> 422', 'accept_change', {}, { status: 422 }),
      req('Validation error -> 400', 'POST', '/work-requests', { body: { title: '' }, test: expect(400) }),
      req('Unknown route -> 404', 'GET', '/does-not-exist', { test: expect(404) }),
    ], 'Run after a scenario (needs a completed {{taskId}}). Each refusal is also written to security_events / auth_events.'),
    folder('07 Admin', [
      folder('Users', [R.stamp(), R.userList(), R.userCreate(), R.userGet(), R.userUpdate(), R.memberAdd(), R.memberRemove(),
        R.userReset(), R.uSendLink(), R.userUnlock(), R.userSessions(), R.userDeactivate(), R.userActivate(), R.userDelete()]),
      folder('Roles + grants', [R.roles(), R.permissions(), R.grants(), R.grantAdd(), R.grantRevoke()]),
      folder('Master data', [R.masterList('departments'), R.masterList('divisions'), R.masterList('locations'), R.masterList('designations'),
        R.masterList('job-roles'), R.masterList('request-types'), R.masterList('project-types'), R.masterList('task-types'), R.masterList('change-types'),
        R.deptCreate(), R.divCreate(), R.divUpdate(), R.divDeactivate(), R.deptDeactivate(), R.rtDivisions()]),
      folder('Handover', [R.hoList(), R.hoDraft(), R.hoGet(), R.hoComplete(), R.hoCancel()]),
    ], 'Needs Admin (TENANT_ADMIN). Uses {{newUserId}}, {{grantId}}, {{departmentId}}, {{divisionId}}, {{handoverId}}. Rows made here are real: use the scenarios E/F, they clean up after themselves.'),
    folder('08 Comments + Files', [
      folder('Comments', [R.cListWr(), R.cListTask(), R.cWr(), R.cTask(), R.cEdit(), R.cHistory(), R.cHide()]),
      folder('Files', [R.fListWr(), R.fListTask(), R.fUpload('request'), R.fUpload('task'), R.fDownload(), R.fShare(), R.fUnshare(), R.fDelete()]),
    ], 'Uses {{wrId}} / {{taskId}} from the folders above, and saves {{commentId}} / {{attachmentId}}. Uploads need a file chosen by hand (form-data, key "file").'),
    folder('09 Jobs + Emails', [R.jScheduled(), R.jRuns(), R.jRunNow(), R.jOutboxAll(), R.jOutbox(), R.jOutboxGet(), R.jRetry(), R.jDeliveries()],
      'Admin (job.view / job.retry, tenant scope). See docs/WORKERS.md.'),
    folder('10 Logs', [R.lSummary(), R.lTypes(), R.lAudit(), R.lAuditWr(), R.lAuditGet(), R.lExport(), R.lAuth(), R.lSecurity(), R.lApi(), R.lErrors(), R.lData(), R.lRetention(), R.lPurges()],
      'Admin / auditor log viewer. Every request here writes DATA.AUDIT_LOG_VIEWED / DATA.SECURITY_LOG_VIEWED. See docs/LOG_VIEWER.md.'),
    folder('11 Leaves', [R.lvOptions(), R.lvUsers(), R.lvCreate(), R.lvList(), R.lvTeam(), R.lvGet(), R.lvUpdate(), R.lvKpis(), R.lvExport(), R.lvDelete()],
      'Leave records (no approval step, same as legacy). Run in order: Record saves {{leaveId}}, Delete removes it again. See docs/LEAVES.md.'),
    folder('12 Work reports', [R.wrpOptions(), R.wrpCreate(), R.wrpList(), R.wrpTeam(), R.wrpGet(), R.wrpUpdate(), R.wrpExport(), R.wrpDelete()],
      'Daily work report. Run in order: Log saves {{workReportId}}, Delete removes it again. See docs/WORK_REPORTS.md.'),
    folder('13 Dashboard', [R.dash()], 'Overview numbers. See docs/DASHBOARD.md.'),
    folder('14 Field', [R.fActList(), R.fActCreate(), R.fActDelete(), R.fDoctors(), R.fUsers()], 'Field force: HO activities, doctors, field users. See docs/FIELD.md.'),
    folder('15 Me + Pins', [R.meSummary(), R.meUpdates(), R.meProfile(), R.team(), R.teamMember(), R.coversMine(), R.coverCandidates(), R.pinsList(), R.pinWr(), R.unpinWr(), R.pinTask(), R.unpinTask()], 'Profile, My Team, leave backups (D-038 / D-039), personal pins (D-031) and menu badges (D-032). Uses {{wrId}} / {{taskId}}.'),
    folder('90 Scenarios (run folder)', [
      folder('A. Full lifecycle R1 -> changes -> R2 -> completed', [
        R.health(), R.login(), R.me(),
        R.wrCreate(), R.wrAccept(),
        R.taskCreateAssigned(), R.accept(), R.start(), R.submitIdem(), R.submitReplay(),
        R.mgrReject(), R.submit('Submit R1.S2 (rework)', 'Bigger logo'), R.mgrApprove(),
        R.pmtChanges(), R.acceptChange(), R.assignChange(),
        R.accept('Accept R2 (artist)'), R.start('Start R2 (artist)'), R.submit('Submit R2.S1', 'New tagline'),
        R.mgrApprove('Manager approve R2'), R.pmtApprove(),
        R.taskGet(),
        req('Request is COMPLETED automatically', 'GET', '/work-requests/{{wrId}}', {
          test: [...expect(200), "pm.test('COMPLETED', () => pm.expect(pm.response.json().status).to.eql('COMPLETED'));"] }),
      ]),
      folder('B. Draft -> defer -> resubmit -> reject', [R.login(), R.wrDraft(), R.wrSubmitDraft(), R.wrDefer(), R.wrResubmit(), R.wrReject()]),
      folder('C. Hold -> resume -> cancel', [
        R.login(), R.wrCreate('Postman test - hold flow'), R.wrAccept(), R.taskCreateUnassigned(),
        R.hold(), R.resume(), R.cancel(), R.wrGet('Get request (refresh rowVersion)'), R.wrCancel(),
      ]),
      folder('E. Admin: user lifecycle, grants, master data', [
        R.login(), R.stamp(), R.userCreate(), R.userGet(), R.userUpdate(), R.memberAdd(), R.memberRemove(),
        R.grantAdd(), R.grants(), R.grantRevoke(), R.userReset(), R.userDeactivate(), R.userActivate(), R.userDelete(),
        R.deptCreate(), R.divCreate(), R.divUpdate(), R.ref('divisions'), R.divDeactivate(), R.deptDeactivate(),
      ]),
      folder('F. Admin: manager handover', [
        R.login(), R.stamp(), R.wrCreate('Postman test - handover'), R.wrAccept(), R.taskCreateUnassigned(),
        R.userCreate('Create new manager (MANAGER on the division)', 'MANAGER'),
        R.hoDraft(), R.hoGet(), R.hoComplete(),
        req('Task now belongs to the new manager', 'GET', '/tasks/{{taskId}}', {
          test: [...expect(200), "pm.test('responsible manager changed', () => pm.expect(pm.response.json().responsible_manager_id).to.eql(Number(pm.collectionVariables.get('newUserId'))));"] }),
        R.wrGet('Get request (refresh rowVersion)'), R.wrCancel(), R.userDelete('Delete test manager (cleanup)'),
      ]),
      folder('G. Comments: post, reply, edit, history, hide', [
        R.login(), R.wrCreate('Postman test - comments'), R.wrAccept(), R.taskCreateAssigned(),
        R.cWr(), R.cEdit(), R.cHistory(), R.cTask(), R.cListTask(), R.cHide(), R.cListWr(),
        R.wrGet('Get request (refresh rowVersion)'), R.wrCancel(),
      ]),
    ], 'Each scenario starts with Login, so it can run on its own.'),
    folder('99 Logout', [R.logout(), R.logoutCheck()]),
  ],
};
// scenario D = the negative checks of folder 06 (they need the completed task of scenario A)
const scen = collection.item.find((f) => f.name.startsWith('90 '));
const neg = collection.item.find((f) => f.name.startsWith('06 '));
scen.item.splice(3, 0, folder('D. Negative checks (after A)', [R.login(), ...JSON.parse(JSON.stringify(neg.item))]));
fixNums(collection);

const environment = {
  id: id(), name: 'DMap Local', _postman_variable_scope: 'environment',
  values: [
    { key: 'baseUrl', value: 'http://localhost:1010/api', type: 'default', enabled: true },
    { key: 'email', value: 'admin@alembic.co.in', type: 'default', enabled: true },
    { key: 'password', value: '', type: 'secret', enabled: true },
    { key: 'newPassword', value: '', type: 'secret', enabled: true },
    { key: 'token', value: '', type: 'secret', enabled: true },
    { key: 'userId', value: '', type: 'default', enabled: true },
    { key: 'requestTypeId', value: '1', type: 'default', enabled: true, description: 'Design & Graphics -> handled by Graphic (division 1)' },
    { key: 'requesterDivisionId', value: '6', type: 'default', enabled: true, description: 'Corporate Communication' },
    { key: 'handlingDivisionId', value: '1', type: 'default', enabled: true, description: 'Graphic: the creative division that handles requestTypeId' },
    { key: 'taskTypeId', value: '1', type: 'default', enabled: true, description: 'Visual Aid' },
  ],
};

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'DMap_API.postman_collection.json'), JSON.stringify(unq(collection), null, 2) + '\n');
fs.writeFileSync(path.join(OUT, 'DMap_Local.postman_environment.json'), JSON.stringify(environment, null, 2) + '\n');
console.log('wrote docs/postman/DMap_API.postman_collection.json + DMap_Local.postman_environment.json');
