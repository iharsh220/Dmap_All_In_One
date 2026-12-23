// Item 160 (user 2026-12-23): a change the manager raised on work that went to the requester.
// - The requester must say whether it is genuine: a window that cannot be closed opens on every page until they answer.
//   On the page of that change the window stays away and the page shows the same question (checkBox).
// - "Not genuine" needs a reason. Not started yet: the change is cancelled at once. Started: the manager decides (disputeBox).
import { h, icon } from '../assets/js/core/dom.js';
import { get, post } from '../assets/js/core/api.js';
import { appPath, go } from '../assets/js/core/router.js';
import { refreshSummary } from '../assets/js/core/session.js';
import { modal, toast, field, fmtDateTime, refreshPage } from '../assets/js/core/ui.js';

let openNow = false;

const onItsPage = (x) => { const p = appPath(); return p.endsWith(x.path) || p === `/tasks/${x.task_public_id}`; };

function about(x) {
  return h('div.stack',
    h('p.fb-about', h('b', `${x.task_no} ${x.task_title}`), h('span.small.muted', `Change ${x.number} (${x.change_no}) · ${x.request_no} ${x.request_title}`)),
    h('div.info-box', icon('info'), h('div',
      h('b', `${x.raised_by_name || 'The creative manager'} asked for this change${x.raised_at ? ` on ${fmtDateTime(x.raised_at)}` : ''}`),
      h('div', x.reason),
      x.description ? h('div.small', x.description) : null,
      (x.types || []).length ? h('div.small.muted', `Kind of change: ${x.types.join(', ')}`) : null)),
    h('p.small.muted', 'Is this change really needed for your work? The team may already be working on it. If you say No, a change that was not started yet is cancelled; otherwise the manager decides.'));
}

// the same Yes / No for the window and the page; resolves true when answered
async function send(x, ans, why) {
  const r = await post(`/changes/${x.id}/requester-check`, { answer: ans, reason: why || undefined });
  toast(ans === 'genuine' ? 'Thank you. The manager is told.' : r.cancelled ? 'The change is cancelled.' : 'The manager is told and will decide.');
  refreshSummary();
  return r;
}

function noDialog(x, onDone) {
  const r = h('textarea.textarea', { rows: '3', placeholder: 'For example: the work was fine as it was' });
  return modal({ title: 'Change not needed', locked: true,
    body: h('div.stack', h('p', `Why is change ${x.change_no} not needed?`), field('Reason', r, { required: true })),
    actions: [{ label: 'Back', onClick: async () => { await onDone(false); return true; } }, { label: 'Send', kind: 'danger', onClick: async () => {
      if (!r.value.trim()) { r.setAttribute('aria-invalid', 'true'); r.focus(); return false; }
      await send(x, 'not_genuine', r.value.trim());
      await onDone(true);
      return true;
    } }] });
}

// app-wide: the first waiting change opens in a window that cannot be closed; after the answer the next one comes
export async function promptChangeChecks() {
  if (openNow) return;
  const items = await get('/me/change-checks').then((r) => r.items || []).catch(() => []);
  const x = items.find((i) => !onItsPage(i));
  if (!x || openNow) return;
  openNow = true;
  const next = async (answered) => { openNow = false; if (answered) await refreshPage(); promptChangeChecks(); };
  modal({ title: 'Please confirm a change', locked: true, wide: true, body: about(x),
    actions: [
      { label: 'Open the work', onClick: async () => { openNow = false; go(x.path); return true; } },
      { label: 'No, not needed', kind: 'danger', onClick: async () => { noDialog(x, next); return true; } },
      { label: 'Yes, it is needed', kind: 'success', onClick: async () => { await send(x, 'genuine'); await next(true); return true; } },
    ] });
}

// on the change page: the requester's question (waiting) or what happened (answered / decided)
export function checkBox(c, d, onDone) {
  if (!c.requester_check) return null;
  const x = { id: c.id, change_no: c.change_no };
  if (d.can_answer_check) {
    return h('div.warn-box', { role: 'note' }, icon('alert'), h('div.grow',
      h('b', 'The manager asked for this change. Is it really needed?'),
      h('div.small', 'Please answer. Until you do, D-Map asks you on every page.'),
      h('div.row', { style: { gap: '8px', marginTop: '8px' } },
        h('button.btn.btn-danger', { type: 'button', onclick: () => noDialog(x, async (ok) => { if (ok) await onDone(); }) }, 'No, not needed'),
        h('button.btn.btn-success', { type: 'button', onclick: async (e) => { e.currentTarget.disabled = true; try { await send(x, 'genuine'); await onDone(); } catch (err) { e.currentTarget.disabled = false; toast(err.message, 'err'); } } }, 'Yes, it is needed'))));
  }
  const lines = [];
  if (c.requester_check === 'waiting') lines.push('Waiting for the requester to confirm this change.');
  if (c.requester_check === 'genuine') lines.push(`The requester confirmed this change${c.requester_check_at ? ` on ${fmtDateTime(c.requester_check_at)}` : ''}.`);
  if (c.requester_check === 'not_genuine') lines.push(`The requester says this change is not genuine${c.requester_check_at ? ` (${fmtDateTime(c.requester_check_at)})` : ''}: ${c.requester_check_note || ''}`);
  if (c.dispute_decision) lines.push(`The manager decided to ${c.dispute_decision === 'continue' ? 'continue' : 'cancel'} it${c.dispute_decided_at ? ` on ${fmtDateTime(c.dispute_decided_at)}` : ''}: ${c.dispute_note || ''}`);
  const tone = c.requester_check === 'not_genuine' && !c.dispute_decision ? 'div.warn-box' : 'div.info-box';
  return h(tone, { role: 'note' }, icon(c.requester_check === 'genuine' ? 'checkCircle' : 'info'), h('div.grow',
    h('b', 'Change asked by the manager'), ...lines.map((l) => h('div.small', l)),
    d.can_decide_dispute ? h('div.row', { style: { gap: '8px', marginTop: '8px' } },
      h('button.btn.btn-secondary', { type: 'button', onclick: () => decideDialog(c, 'continue', onDone) }, 'Continue the change'),
      h('button.btn.btn-danger', { type: 'button', onclick: () => decideDialog(c, 'cancel', onDone) }, 'Cancel the change')) : null));
}

function decideDialog(c, decision, onDone) {
  const r = h('textarea.textarea', { rows: '3', placeholder: decision === 'continue' ? 'Why is the change needed? The requester reads this.' : 'Why do you cancel it?' });
  const cancel = decision === 'cancel';
  modal({ title: cancel ? 'Cancel this change?' : 'Continue this change?',
    body: h('div.stack', h('p.muted', cancel ? 'The team stops working on it, also if the work started. The task goes back to how it was before the change.'
      : 'The change goes on. The requester is told with your reason.'), field('Reason', r, { required: true })),
    actions: [{ label: 'Back' }, { label: cancel ? 'Yes, cancel the change' : 'Continue the change', kind: cancel ? 'danger' : 'primary', onClick: async () => {
      if (!r.value.trim()) { r.setAttribute('aria-invalid', 'true'); r.focus(); return false; }
      await post(`/changes/${c.id}/dispute-decision`, { decision, reason: r.value.trim() });
      toast(cancel ? 'The change is cancelled' : 'The change goes on. The requester is told.');
      refreshSummary();
      await onDone();
      return true;
    } }] });
}
