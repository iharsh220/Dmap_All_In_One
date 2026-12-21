// Item 139 (user 2026-12-21): the output first. The latest delivery of the round (its link, files and note) sits at the top of
// the task / change page, right above Approve / Ask for changes; everything else comes after it.
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { kind } from '../assets/js/core/session.js';
import { fmtDateTime } from '../assets/js/core/ui.js';
import { fileRow, linkRow } from './files.js';

// what the box says: title, one line of help, tone (now = this person decides, ok = approved, calm = only to read)
function words(status, { canAct, old, sentBack }) {
  const pmt = kind() === 'pmt'; const manager = ['manager', 'admin'].includes(kind());
  if (old) return ['Output of this version', '', 'calm'];
  if (status === 'COMPLETED') return ['Final output', 'This work is approved.', 'ok'];
  if (status === 'PMT_REVIEW') {
    return pmt ? ['Your output is ready', canAct ? 'Look at it, then approve it or ask for changes.' : 'Waiting for approval.', canAct ? 'now' : 'calm']
      : ['Output', 'It is with the requester for approval.', 'calm'];
  }
  if (status === 'MANAGER_REVIEW') return ['Output to check', manager && canAct ? 'Look at it, then approve it or send it back.' : 'The manager is checking it.', manager && canAct ? 'now' : 'calm'];
  return [sentBack ? 'Last output (sent back)' : 'Last output', '', 'calm'];
}

/*
 * outputBox({ taskId, status, submissions, decisions, revisionId, canAct, old })
 *   submissions = what the server lets this person see (the requester only gets forwarded work)
 *   revisionId  = the round shown on the page; null when nothing was delivered in it yet
 */
export function outputBox({ taskId, status, submissions, decisions = [], revisionId, canAct = false, old = false }) {
  const mine = (submissions || []).filter((s) => Number(s.revision_id) === Number(revisionId));
  const s = mine[mine.length - 1];
  if (!s) return null;
  const last = decisions.filter((d) => Number(d.submission_id) === Number(s.id)).pop();
  const back = last && last.decision !== 'approved' ? last : null;
  const [title, help, tone] = words(status, { canAct, old, sentBack: Boolean(back) });
  const list = h('div.files');
  if (s.link) list.append(linkRow(s, { big: true }));
  const wait = h('div.center', h('div.spinner'));
  list.append(wait);
  get(`/tasks/${taskId}/attachments`).then(({ items, canReupload }) => {
    const files = items.filter((f) => f.purpose === 'submission' && Number(f.submission_id) === Number(s.id));
    wait.remove();
    list.append(...files.map((f) => fileRow(f, { canReupload, big: true })));
    if (!files.length && !s.link) list.append(h('p.small.muted', { style: { margin: '0' } }, 'No file or link in this delivery.'));
  }).catch(() => { wait.remove(); list.append(h('p.small.muted', { style: { margin: '0' } }, 'The files could not be loaded. Please open the page again.')); });
  const nums = [s.quantity != null ? h('span.met', h('b', String(s.quantity)), ' pages / items') : null,
    ...(s.metrics || []).filter((m) => m.type !== 'boolean' || m.value).map((m) => h('span.met', m.type === 'boolean' ? `✓ ${m.label}` : [h('b', String(m.value)), ` ${m.label}`]))].filter(Boolean);
  return h(`section.out-box.ob-${tone}`, { id: 'output', 'aria-label': 'Output' },
    h('div.ob-head', h('span.ob-ico', icon(tone === 'ok' ? 'checkCircle' : 'eye')),
      h('div.ob-t', h('h2', title), help ? h('div.small', help) : null),
      h('div.ob-by.small.muted', `Delivery ${s.submission_no || ''}`.trim(), s.submitted_by_name ? ` · ${s.submitted_by_name}` : '', h('br'), fmtDateTime(s.submitted_at))),
    list,
    s.comments ? h('div.ob-note', h('span.label', 'Note'), h('div.prose', s.comments)) : null,
    nums.length ? h('div.met-chips', nums) : null,
    back && back.reason ? h('div.ob-back', h('b', back.stage === 'pmt' ? 'The requester asked: ' : 'Sent back: '), back.reason) : null);
}
