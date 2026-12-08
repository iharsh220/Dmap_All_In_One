// Status history as a vertical timeline (newest first).
import { h } from '../assets/js/core/dom.js';
import { stateOf } from '../assets/js/core/session.js';
import { fmtDateTime } from '../assets/js/core/ui.js';

const VERB = {
  create: 'Raised', save_draft: 'Saved as draft', submit_draft: 'Sent', accept: 'Accepted', defer: 'Sent back for details', resubmit: 'Sent again',
  reject: 'Rejected', start: 'Started', complete: 'Completed', reopen: 'Reopened', cancel: 'Cancelled',
  create_unassigned: 'Created', create_assign: 'Created and assigned', assign: 'Assigned', reassign: 'Artist changed', artist_accept: 'Accepted',
  artist_decline: 'Declined', auto_start: 'Started automatically', submit: 'Submitted', manager_approve: 'Approved', manager_reject: 'Sent back for rework',
  pmt_approve: 'Approved (final)', pmt_request_changes: 'Changes asked', post_completion_change: 'Change requested', accept_change: 'Change accepted',
  assign_change: 'Change assigned', withdraw_change: 'Change taken back', hold: 'Put on hold', resume: 'Resumed',
};
const TONE = { green: 'green', red: 'red', orange: 'orange', amber: 'orange', gray: 'gray' };

export function timeline(entity, history = []) {
  if (!history.length) return h('p.muted.small', 'No history yet.');
  const rows = [...history].reverse();
  return h('ul.timeline', rows.map((x) => {
    const to = stateOf(entity, x.to_status);
    const what = VERB[x.transition_code] || (x.transition_code ? x.transition_code.replace(/_/g, ' ') : 'Status changed');
    return h('li',
      h('span.tl-dot', { class: TONE[to.badge_color] || '' }),
      h('div.tl-t', to.label),
      h('div.tl-s', `${what[0].toUpperCase()}${what.slice(1)}${x.actor_name ? ` by ${x.actor_name}` : ''}${forWhom(x.on_behalf_of)} · ${fmtDateTime(x.occurred_at)}`),
      x.reason ? h('div.tl-r', x.reason) : null);
  }));
}

// leave cover (D-038): "Approved by Ravi for Priya (leave backup)"
function forWhom(v) {
  let o = v;
  if (typeof o === 'string') { try { o = JSON.parse(o); } catch (_) { o = null; } }
  if (!o) return '';
  if (o.type === 'pmt_backup') return ` for ${o.name || 'a colleague'} (leave backup)`;
  if (o.type === 'manager_leave') return ' for the manager (on leave)';
  return '';
}
