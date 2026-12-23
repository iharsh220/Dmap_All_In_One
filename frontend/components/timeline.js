// Status history as a vertical timeline (newest first).
import { h } from '../assets/js/core/dom.js';
import { stateOf } from '../assets/js/core/session.js';
import { phaseOf, phaseFromStep } from '../assets/js/core/phase.js';
import { fmtDate, fmtDateTime, modal } from '../assets/js/core/ui.js';

const VERB = {
  create: 'Started', save_draft: 'Saved as draft', submit_draft: 'Sent', accept: 'Accepted', defer: 'Sent back for details', resubmit: 'Sent again',
  reject: 'Not accepted', transfer: 'Sent to a sister vertical', start: 'Started', complete: 'Completed', reopen: 'Reopened', cancel: 'Cancelled',
  create_unassigned: 'Created', create_assign: 'Created and given', assign: 'Given', reassign: 'Given to someone else', artist_accept: 'Accepted',
  artist_decline: 'Said no', auto_start: 'Started automatically', submit: 'Work sent', manager_approve: 'Approved', manager_reject: 'Sent back to fix',
  pmt_approve: 'Approved (final)', pmt_request_changes: 'Changes asked', post_completion_change: 'Change requested', accept_change: 'Change accepted',
  assign_change: 'Change given', withdraw_change: 'Change cancelled', hold: 'Put on hold', resume: 'Started again',
  pmt_hold: 'Put on hold', pmt_resume: 'Started again', change_deadline: 'Deadline changed', change_expected_deadline: 'Wanted date changed', keep_hold: 'Kept on hold', // item 105
  delegate: 'Sent to a sister vertical', give_back: 'Given back to the project team', edit: 'Details changed',
  admin_correct: 'Corrected by the admin', // item 123
  details_corrected: 'Project details corrected by the manager', // item 152
  task_edited: 'Details changed by the manager', // item 153
  review_extra_days: 'Extra days given to answer', // item 161
  manager_raise_change: 'Change asked by the manager', stop_change: 'Change stopped', // item 160
  requester_confirmed: 'Requester confirmed the change', requester_disputed: 'Requester says the change is not genuine', dispute_decided: 'Manager decided on the change', // item 160
  auto_complete: 'Completed automatically', // item 127: old D-Map steps
};
const FIELD = { title: 'Name', description: 'Description', brand: 'Brand', priority: 'Urgency', due_date: 'Tentative date', execution_date: 'Go live date', send_on: 'Send on', remarks: 'Remarks', brief: 'Where used and who it is for',
  request_type_id: 'Type of work', project_type_id: 'Type of project', handling_division_id: 'Team', complexity: 'Difficulty', change_reason: 'What has to change', change_description: 'Details of the change' };
const TONE = { green: 'green', red: 'red', orange: 'orange', amber: 'orange', gray: 'gray' };
// item 119 (A1): every step shows one of the 9 statuses (the same words as the lists, pages, Dashboard and Excel)
const word = (entity, code) => { const p = phaseOf(phaseFromStep(entity, code)); const s = stateOf(entity, code); return p ? { label: p.label, badge_color: p.color } : s; };

// item 93 (user 2026-12-11): a long step list scrolls inside its own box after SCROLL_AFTER rows (newest stays on top)
const SCROLL_AFTER = 10;
function scrollBox(list, n) {
  if (n <= SCROLL_AFTER) return list;
  return h('div.tl-wrap', h('div.small.muted.tl-count', `${n} updates · newest first · scroll for more`),
    h('div.tl-scroll', { tabindex: '0', role: 'region', 'aria-label': `${n} updates` }, list));
}

export function timeline(entity, history = []) {
  if (!history.length) return h('p.muted.small', 'No history yet.');
  const rows = [...history].reverse();
  return scrollBox(h('ul.timeline', rows.map((x) => {
    const to = word(entity, x.to_status);
    let what = VERB[x.transition_code] || (x.transition_code ? x.transition_code.replace(/_/g, ' ') : 'Status changed');
    if (x.transition_code === 'save_draft' && x.send_on) what = `scheduled to be sent on ${fmtDate(x.send_on)}`; // item 144
    return h('li',
      h('span.tl-dot', { class: TONE[to.badge_color] || '' }),
      h('div.tl-t', to.label),
      h('div.tl-s', `${what[0].toUpperCase()}${what.slice(1)}${x.actor_name ? ` by ${x.actor_name}` : ''}${x.raised_for ? ` for ${x.raised_for}` : ''}${forWhom(x.on_behalf_of)} · ${fmtDateTime(x.occurred_at)}`),
      handOver(x), moved(x),
      x.reason ? h('div.tl-r', x.reason) : null);
  })), rows.length);
}

// leave cover (D-038): "Approved by Ravi for Priya (on leave)"
function forWhom(v) {
  let o = v;
  if (typeof o === 'string') { try { o = JSON.parse(o); } catch (_) { o = null; } }
  if (!o) return '';
  if (o.type === 'pmt_backup') return ` for ${o.name || 'a colleague'} (on leave)`;
  if (o.type === 'manager_leave') return o.name ? ` for ${o.name} (away)` : ' for the manager (on leave)'; // item 146: names the away manager
  return '';
}

// item 105 (U2): "12 Jun -> 20 Jun"
const moved = (x) => (x.new_deadline ? h('div.tl-h', x.old_deadline ? `${fmtDate(x.old_deadline)} → ${fmtDate(x.new_deadline)}` : `New date: ${fmtDate(x.new_deadline)}`) : null);

// who got the work, who had it, who did it first (user 2026-12-08): "Changes given to Rahul · first done by Aarti"
function handOver(x) {
  const js = (v) => { if (typeof v === 'string') { try { return JSON.parse(v); } catch (_) { return v; } } return v || null; };
  const to = js(x.given_to); const from = js(x.taken_from); const first = js(x.first_by);
  const dl = js(x.delegated_to); const back = js(x.back_to); const fromDiv = js(x.from_division);
  const tr = js(x.transferred_to);
  if (x.transition_code === 'edit') {
    const f = js(x.changed_fields);
    return Array.isArray(f) && f.length ? h('div.tl-h', f.map((k) => FIELD[k] || String(k).replace(/_/g, ' ')).join(', ')) : null;
  }
  if (tr && tr.name) return h('div.tl-h', [tr.division ? `To ${tr.division}` : null, tr.name, fromDiv ? `from ${fromDiv}` : null].filter(Boolean).join(' · '));
  if (dl && dl.name) return h('div.tl-h', [`To ${dl.name}`, dl.division || null, fromDiv ? `from ${fromDiv}` : null].filter(Boolean).join(' · '));
  if (x.transition_code === 'give_back') return h('div.tl-h', [fromDiv ? `From the ${fromDiv} team` : null, back && back.name ? `back to ${back.name}` : 'back to the project team'].filter(Boolean).join(' · '));
  if (!to || !to.name) return null;
  const what = x.transition_code === 'assign_change' ? 'Changes given to' : x.transition_code === 'reassign' ? 'Now with' : 'Given to';
  const parts = [`${what} ${to.name}`];
  if (from && from.name && from.name !== to.name) parts.push(`from ${from.name}`);
  if (first && first.name && first.name !== to.name && (!from || first.name !== from.name)) parts.push(`first done by ${first.name}`);
  return h('div.tl-h', parts.join(' · '));
}

// item 32 (user 2026-12-08): every update of a project in one list (newest first), each line says what it is about
export function activityFeed(items = []) {
  if (!items.length) return h('p.muted.small', 'No updates yet.');
  return scrollBox(h('ul.timeline.feed', items.map((x) => {
    const to = word(x.entity_type, x.to_status);
    const what = VERB[x.transition_code] || (x.transition_code ? x.transition_code.replace(/_/g, ' ') : 'Status changed');
    const about = x.entity_type === 'task'
      ? h('span.feed-tag', { class: Number(x.current_revision_no) > 1 ? 'k-change' : 'k-task' }, `${x.task_no || 'Task'} · ${x.task_title || ''}`)
      : h('span.feed-tag.k-req', 'Project');
    return h('li',
      h('span.tl-dot', { class: TONE[to.badge_color] || '' }),
      h('div.tl-t', about, ' ', x.transition_code === 'edit' ? 'Details changed' : to.label),
      h('div.tl-s', `${what[0].toUpperCase()}${what.slice(1)}${x.actor_name ? ` by ${x.actor_name}` : ''} · ${fmtDateTime(x.occurred_at)}`),
      handOver(x), moved(x),
      x.reason ? h('div.tl-r', x.reason) : null);
  })), items.length);
}

// time between two moments: "45 min", "3 h 20 min", "2 d 4 h"
export function took(msx) {
  if (msx == null || msx < 0) return '—';
  const m = Math.round(msx / 60000);
  if (m < 1) return '< 1 min';
  if (m < 60) return `${m} min`;
  const hh = Math.floor(m / 60); const mm = m % 60;
  if (hh < 24) return mm ? `${hh} h ${mm} min` : `${hh} h`;
  const d = Math.floor(hh / 24); const rh = hh % 24;
  return rh ? `${d} d ${rh} h` : `${d} d`;
}
const tms = (x) => new Date(String(x).replace(' ', 'T') + (/Z$|[+-]\d\d:?\d\d$/.test(String(x)) ? '' : 'Z')).getTime();

// timeline as a table (oldest first): step, who, when, time since the step before, total so far
export function timelineTable(entity, history = []) {
  if (!history.length) return h('p.muted.small', 'No history yet.');
  const rows = [...history].sort((a, b) => tms(a.occurred_at) - tms(b.occurred_at));
  const start = tms(rows[0].occurred_at);
  const body = rows.map((x, i) => {
    const to = word(entity, x.to_status);
    const what = VERB[x.transition_code] || (x.transition_code ? x.transition_code.replace(/_/g, ' ') : 'Status changed');
    const gap = i ? tms(x.occurred_at) - tms(rows[i - 1].occurred_at) : null;
    return h('tr',
      h('td.tt-n', String(i + 1)),
      h('td', h('div.tt-step', `${what[0].toUpperCase()}${what.slice(1)}`), h('div.small.muted', `→ ${to.label}`), x.reason ? h('div.small.tt-r', `“${x.reason}”`) : null),
      h('td', x.actor_name || 'System'),
      h('td.nowrap', fmtDateTime(x.occurred_at)),
      h('td.nowrap.tt-took', i ? took(gap) : 'Start'),
      h('td.nowrap.muted', took(tms(x.occurred_at) - start)));
  });
  const total = tms(rows[rows.length - 1].occurred_at) - start;
  return h('div.stack',
    h('div.small.muted', `${rows.length} steps · ${took(total)} from the first step to the last`),
    h('div.tt-wrap', h('table.tt', h('thead', h('tr', ['#', 'Step', 'By', 'When', 'Time taken', 'Total'].map((c) => h('th', c)))), h('tbody', body))));
}

// "Time taken" button for a Timeline card head
export function timelineTableButton(entity, history, title = 'Time per step') {
  return h('button.btn.btn-ghost.btn-sm', { type: 'button', onclick: () => modal({ title, wide: true, body: timelineTable(entity, history), actions: [{ label: 'Close' }] }) }, 'Time taken');
}
