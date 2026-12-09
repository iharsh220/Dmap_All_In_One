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
  assign_change: 'Change assigned', withdraw_change: 'Change taken back', hold: 'Put on hold', resume: 'Resumed', keep_hold: 'Kept on hold',
  delegate: 'Given to another team', give_back: 'Given back to the project team',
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
      handOver(x),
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

// who got the work, who had it, who did it first (user 2026-12-08): "Changes given to Rahul · first done by Aarti"
function handOver(x) {
  const js = (v) => { if (typeof v === 'string') { try { return JSON.parse(v); } catch (_) { return v; } } return v || null; };
  const to = js(x.given_to); const from = js(x.taken_from); const first = js(x.first_by);
  const dl = js(x.delegated_to); const back = js(x.back_to); const fromDiv = js(x.from_division);
  if (dl && dl.name) return h('div.tl-h', [`To ${dl.name}`, dl.division ? `${dl.division} team` : null, fromDiv ? `from ${fromDiv}` : null].filter(Boolean).join(' · '));
  if (x.transition_code === 'give_back') return h('div.tl-h', [fromDiv ? `From the ${fromDiv} team` : null, back && back.name ? `back to ${back.name}` : 'back to the project team'].filter(Boolean).join(' · '));
  if (!to || !to.name) return null;
  const what = x.transition_code === 'assign_change' ? 'Changes given to' : x.transition_code === 'reassign' ? 'Moved to' : 'Given to';
  const parts = [`${what} ${to.name}`];
  if (from && from.name && from.name !== to.name) parts.push(`from ${from.name}`);
  if (first && first.name && first.name !== to.name && (!from || first.name !== from.name)) parts.push(`first done by ${first.name}`);
  return h('div.tl-h', parts.join(' · '));
}

// item 32 (user 2026-12-08): every update of a project in one list (newest first), each line says what it is about
export function activityFeed(items = []) {
  if (!items.length) return h('p.muted.small', 'No updates yet.');
  return h('ul.timeline.feed', items.map((x) => {
    const to = stateOf(x.entity_type, x.to_status);
    const what = VERB[x.transition_code] || (x.transition_code ? x.transition_code.replace(/_/g, ' ') : 'Status changed');
    const about = x.entity_type === 'task'
      ? h('span.feed-tag', { class: Number(x.current_revision_no) > 1 ? 'k-change' : 'k-task' }, `${x.task_no || 'Task'} · ${x.task_title || ''}`)
      : h('span.feed-tag.k-req', 'Project');
    return h('li',
      h('span.tl-dot', { class: TONE[to.badge_color] || '' }),
      h('div.tl-t', about, ' ', to.label),
      h('div.tl-s', `${what[0].toUpperCase()}${what.slice(1)}${x.actor_name ? ` by ${x.actor_name}` : ''} · ${fmtDateTime(x.occurred_at)}`),
      handOver(x),
      x.reason ? h('div.tl-r', x.reason) : null);
  }));
}
