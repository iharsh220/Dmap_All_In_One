// Item 197 / 201: the requester block (name, division, email + phone with copy) and the project's details, shown on the
// project page and on every task page ("those details are required to do the task", user 2026-12-28).
import { h, icon } from '../assets/js/core/dom.js';
import { href } from '../assets/js/core/router.js';
import { fmtDate, toast, PRIO_LABEL } from '../assets/js/core/ui.js';
import { nameWithLeave } from './onLeave.js';

// item 197: the requester's email / phone with a copy button (also works where the browser has no clipboard access)
async function copyValue(text, what) {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch (_) {
    const ta = h('textarea', { readonly: '', style: { position: 'fixed', top: '-1000px', opacity: '0' } }); ta.value = text;
    document.body.append(ta); ta.select();
    try { ok = document.execCommand('copy'); } catch (__) { ok = false; }
    ta.remove();
  }
  toast(ok ? `${what} copied` : `The ${what.toLowerCase()} could not be copied`, ok ? undefined : 'err');
}
export function contactLine(ic, value, what) { // item 206: also on the My Team member page
  const v = String(value || '').trim();
  if (!v) return null;
  return h('div.req-pill', icon(ic),
    h('a.req-val', { href: ic === 'phone' ? `tel:${v.replace(/[^\d+]/g, '')}` : `mailto:${v}`, title: v }, v),
    h('button.req-copy', { type: 'button', title: `Copy ${what.toLowerCase()}`, 'aria-label': `Copy ${what.toLowerCase()} ${v}`, onclick: () => copyValue(v, what) }, icon('copy')));
}
// item 197 (user 2026-12-28 "ui thoda thik karna"): the requester as one full-width row of the details: initials, name + division,
// then the email and phone as pills with a copy button
export function requesterBox(wr) {
  if (!wr.requester_name) return null;
  const ini = String(wr.requester_name).trim().split(/\s+/).slice(0, 2).map((x) => x[0] || '').join('').toUpperCase();
  const links = [contactLine('mail', wr.requester_email, 'Email'), contactLine('phone', wr.requester_phone, 'Phone')].filter(Boolean);
  return h('div.kv-wide', h('dt', 'Requested by'), h('dd', h('div.req-box',
    h('span.req-ini', { 'aria-hidden': 'true' }, ini),
    h('div.req-main', h('div.req-name', nameWithLeave(wr.requester_name, wr.requester_user_id)),
      wr.requester_division ? h('div.small.muted.req-div', wr.requester_division) : null),
    links.length ? h('div.req-links', links) : h('div.small.muted', 'No email or phone saved')))); 
}


const kv = (k, v) => (v ? [h('div', h('dt', k), h('dd', v instanceof Node ? v : String(v)))] : null);
const chips = (label, list) => (list && list.length
  ? h('div', h('div.label', { style: { marginBottom: '6px' } }, label), h('div.row', { style: { gap: '6px', flexWrap: 'wrap' } }, list.map((x) => h('span.badge.plain.b-indigo', x))))
  : null);

// item 201: the project's details on a task page (the project as GET /work-requests/:id returns it)
export function projectInfoCard(wr) {
  return h('div.card', { id: 'project-details' }, h('div.card-head', h('h2', 'Project details')), h('div.card-body.stack',
    h('dl.kv',
      h('div.kv-wide', h('dt', 'Project'), h('dd', h('a', { href: href(`/work-requests/${wr.public_id || wr.id}`) }, wr.title), h('span.small.light', ` ${wr.request_no || ''}`))),
      requesterBox(wr),
      kv('Type of work', wr.request_type), kv('Project type', wr.project_type), kv('Brand', wr.brand), kv('Creative team', wr.handling_division),
      kv('Urgency', PRIO_LABEL[wr.priority] ? `${PRIO_LABEL[wr.priority]} request` : null),
      kv('Go live date', wr.execution_date ? fmtDate(wr.execution_date) : null),
      wr.final_deadline ? kv('Final deadline', fmtDate(wr.final_deadline)) : kv('Tentative date', wr.due_date ? fmtDate(wr.due_date) : null),
      kv('Raised on', fmtDate(wr.requested_at || wr.created_at))),
    h('div', h('div.label', { style: { marginBottom: '6px' } }, 'About the project'), h('div.prose', wr.description || '—')),
    chips('Where it will be used', wr.brief && wr.brief.output_devices),
    chips('Who it is for', wr.brief && wr.brief.target_audience),
    wr.remarks ? h('div', h('div.label', { style: { marginBottom: '6px' } }, 'Remarks'), h('div.prose', wr.remarks)) : null));
}
