// Item 213: Support. /support = my issues (everyone) + all issues (support team: Help required people + admins).
// /support/:id = one issue: what was reported, screenshots, the details D-Map added (support team only), replies + status steps.
// The support team replies and sets In progress / Resolved; the person adds details and may reopen within 7 days.
import { h, icon } from '../assets/js/core/dom.js';
import { get, post, fetchBlob } from '../assets/js/core/api.js';
import { go, href, query, setQuery } from '../assets/js/core/router.js';
import { errorBox, skeletonRows, empty, fmtDateTime, ago, toast, modal, debounce } from '../assets/js/core/ui.js';
import { openReportIssue } from '../components/reportIssue.js';

const STATUS = { OPEN: ['Open', 'b-amber'], IN_PROGRESS: ['In progress', 'b-blue'], RESOLVED: ['Resolved', 'b-green'] };
const badge = (s) => h('span.badge', { class: (STATUS[s] || [])[1] || 'b-gray' }, (STATUS[s] || [s])[0]);
const urgent = (u) => (u === 'blocked' ? h('span.overdue-pill', 'Work stopped') : null);

export default async function support({ el, params, title }) {
  if (params.id) return detail(el, params.id, title);
  return list(el, title);
}

async function list(el, title) {
  title('Support');
  const q = query();
  let me;
  try { me = await get('/support/me'); } catch (e) { el.append(errorBox(e)); return; }
  const state = { scope: me.isSupport && q.get('scope') === 'all' ? 'all' : 'mine', status: q.get('status') || '', q: q.get('q') || '' };
  const head = h('div.page-head', h('div.grow', h('h1', 'Support'),
    h('p', me.isSupport ? 'Issues people reported. Reply, then mark them In progress or Resolved.' : 'The issues you reported and the replies of the support team.')),
  h('button.btn.btn-primary', { type: 'button', onclick: () => openReportIssue() }, icon('plus'), ' Report an issue'));
  const tabs = h('div.tabs', { role: 'tablist' });
  const mkTab = (id, label) => h('button.tab', { type: 'button', role: 'tab', 'aria-selected': String(state.scope === id), onclick: () => { state.scope = id; sync(); load(); } }, label);
  if (me.isSupport) tabs.append(mkTab('all', 'All issues'), mkTab('mine', 'My issues'));
  const status = h('select.select', { 'aria-label': 'Status' }, h('option', { value: '' }, 'Every status'), h('option', { value: 'not_resolved' }, 'Not resolved'),
    ...Object.entries(STATUS).map(([k, [l]]) => h('option', { value: k }, l)));
  status.value = state.status;
  const search = h('input.input.search', { type: 'search', placeholder: me.isSupport ? 'Search number, text, person, page' : 'Search number or text', value: state.q });
  const box = h('div', skeletonRows(4));
  el.append(head, me.isSupport ? tabs : null, h('div.toolbar', search, status), box);
  const sync = () => {
    [...tabs.children].forEach((t, i) => t.setAttribute('aria-selected', String((i === 0 ? 'all' : 'mine') === state.scope)));
    setQuery({ scope: state.scope === 'all' ? 'all' : null, status: state.status || null, q: state.q || null });
  };
  status.addEventListener('change', () => { state.status = status.value; sync(); load(); });
  search.addEventListener('input', debounce(() => { state.q = search.value.trim(); sync(); load(); }, 300));

  async function load() {
    box.replaceChildren(skeletonRows(4));
    let d;
    try { d = await get('/support/tickets', { scope: state.scope, status: state.status, q: state.q, limit: 100 }); } catch (e) { box.replaceChildren(errorBox(e, load)); return; }
    if (!d.items.length) {
      box.replaceChildren(empty({ icon: 'lifebuoy', title: state.q || state.status ? 'No issue found' : state.scope === 'all' ? 'No issue reported yet' : 'You have not reported an issue',
        text: state.scope === 'all' ? 'New issues show here, and the support team gets a mail.' : 'Something not working? Use "Report an issue".' }));
      return;
    }
    const all = state.scope === 'all';
    box.replaceChildren(h('div.card.sp-list',
      h('div.sp-counts.small.muted', `${d.total} issue${d.total === 1 ? '' : 's'} · Open ${d.counts.OPEN} · In progress ${d.counts.IN_PROGRESS} · Resolved ${d.counts.RESOLVED}`),
      d.items.map((r) => h('a.sp-row', { href: href(`/support/${r.publicId}`), onclick: (e) => { e.preventDefault(); go(`/support/${r.publicId}`); } },
        h('div.sp-row-main',
          h('div.sp-row-top', h('b', r.ticketNo), badge(r.status), urgent(r.urgency), r.files ? h('span.small.muted', icon('paperclip'), ` ${r.files}`) : null,
            r.replies ? h('span.small.muted', icon('message'), ` ${r.replies}`) : null),
          h('div.sp-row-title', r.title),
          h('div.small.muted', all ? `${r.reporter.name} · ` : '', r.pageTitle || r.pagePath || '', ` · ${ago(r.lastReplyAt || r.createdAt)}`)),
        icon('chevronRight')))));
  }
  load();
}

async function detail(el, id, title) {
  title('Issue');
  const box = h('div', skeletonRows(5));
  el.append(box);
  let d;
  try { d = await get(`/support/tickets/${id}`); } catch (e) { box.replaceChildren(errorBox(e)); return; }
  title(`Issue ${d.ticketNo}`);
  const reload = () => { el.replaceChildren(); detail(el, id, title); };

  const shots = h('div.sp-shots', d.screenshots.map((s) => {
    const img = h('img', { alt: s.name, loading: 'lazy' });
    const fig = h('button.sp-shot', { type: 'button', title: `Open ${s.name}`, onclick: () => viewShot(img.src, s.name) }, img, h('span.small', s.name));
    fetchBlob(`${s.downloadPath}?inline=1`).then((b) => { img.src = URL.createObjectURL(b); }).catch(() => { fig.replaceChildren(h('span.small.muted', `${s.name} (could not load)`)); });
    return fig;
  }));

  const ctxRows = d.context ? Object.entries({
    'Page': `${d.pageTitle || '-'} (${d.pagePath || '-'})`, 'Link': d.context.url, 'App version': d.context.appVersion, 'Roles': (d.context.roles || []).join(', '),
    'Browser': d.context.userAgent || d.context.browser, 'Screen / window': [d.context.screen, d.context.viewport].filter(Boolean).join(' / '),
    'Installed app': d.context.standalone ? 'Yes' : 'No', 'Online': d.context.online === false ? 'No' : 'Yes', 'Time zone': d.context.timeZone,
    'Last error': d.context.lastErrorCode ? `${d.context.lastErrorStatus || ''} ${d.context.lastErrorCode} on ${d.context.lastErrorPath || '-'}: ${d.context.lastErrorMessage || ''}` : null,
    'Last error id': d.context.lastErrorId, 'Correlation id': d.context.lastErrorCorrelationId, 'Error time': d.context.lastErrorAt,
  }).filter(([, v]) => v) : [];

  const thread = h('div.sp-thread', h('div.sp-msg.first', h('div.sp-msg-head', h('b', d.reporter.name), h('span.small.muted', fmtDateTime(d.createdAt))), h('div.sp-msg-body', d.description)),
    d.replies.map((r) => (r.statusTo
      ? h('div.sp-step', icon(r.statusTo === 'RESOLVED' ? 'checkCircle' : r.statusTo === 'OPEN' ? 'refresh' : 'clock'),
        h('span', h('b', r.by), r.statusFrom === 'RESOLVED' && r.statusTo === 'OPEN' ? ' opened it again' : ` set it to ${r.statusLabel}`, r.body ? `: ${r.body}` : ''),
        h('span.small.muted', fmtDateTime(r.at)))
      : h('div.sp-msg', { class: r.fromSupport ? 'support' : '' }, h('div.sp-msg-head', h('b', r.by), r.fromSupport ? h('span.badge.b-indigo.plain', 'Support') : null, h('span.small.muted', fmtDateTime(r.at))),
        h('div.sp-msg-body', r.body)))));

  const replyBox = d.can.reply ? h('div.sp-reply') : null;
  if (replyBox) {
    const ta = h('textarea.textarea', { rows: 3, maxlength: 3000, placeholder: d.mine && !d.isSupport ? 'Add more details for the support team' : 'Write a reply to the person' });
    const send = h('button.btn.btn-primary', { type: 'button', onclick: async () => {
      if (!ta.value.trim()) { toast('Write a reply first', 'err'); return; }
      send.disabled = true;
      try { await post(`/support/tickets/${d.publicId}/replies`, { body: ta.value.trim() }); toast('Reply sent'); reload(); } catch (e) { toast(e.message, 'err'); send.disabled = false; }
    } }, icon('send'), ' Send reply');
    replyBox.append(ta, h('div.sp-reply-bar', send));
  }

  const statusBtns = [];
  if (d.can.setStatus) {
    if (d.status !== 'IN_PROGRESS' && d.status !== 'RESOLVED') statusBtns.push(h('button.btn.btn-secondary', { type: 'button', onclick: () => setStatus(d, 'IN_PROGRESS', reload) }, icon('clock'), ' Mark in progress'));
    if (d.status !== 'RESOLVED') statusBtns.push(h('button.btn.btn-primary', { type: 'button', onclick: () => setStatus(d, 'RESOLVED', reload) }, icon('checkCircle'), ' Mark resolved'));
    else statusBtns.push(h('button.btn.btn-secondary', { type: 'button', onclick: () => setStatus(d, 'OPEN', reload) }, icon('refresh'), ' Open again'));
  } else if (d.can.reopen) {
    statusBtns.push(h('button.btn.btn-secondary', { type: 'button', onclick: () => setStatus(d, 'OPEN', reload) }, icon('refresh'), ' Still not working? Open again'));
  }

  box.replaceChildren(
    h('div.page-head', h('div.grow',
      h('a.small', { href: href('/support'), onclick: (e) => { e.preventDefault(); go('/support'); } }, '← Support'),
      h('h1', `Issue ${d.ticketNo}`),
      h('div.sp-head-pills', badge(d.status), urgent(d.urgency), h('span.small.muted', `Reported ${fmtDateTime(d.createdAt)}${d.isSupport && !d.mine ? ` by ${d.reporter.name} (${d.reporter.email})` : ''}`))),
    statusBtns.length ? h('div.sp-actions', statusBtns) : null),
    h('div.sp-grid',
      h('div.sp-main',
        h('div.card', h('div.card-body', h('h3', 'Conversation'), thread, replyBox,
          d.status === 'RESOLVED' && d.mine && !d.can.reopen ? h('p.small.muted', 'This issue is closed. If it happens again, please report a new issue.') : null))),
      h('div.sp-side',
        h('div.card', h('div.card-body', h('h3', `Screenshots (${d.screenshots.length})`), d.screenshots.length ? shots : h('p.small.muted', 'No screenshot added.'))),
        ctxRows.length ? h('div.card', h('div.card-body', h('h3', 'Details D-Map added'), h('dl.sp-ctx', ctxRows.map(([k, v]) => [h('dt', k), h('dd', String(v))])))) : null,
        !d.isSupport ? h('div.card', h('div.card-body', h('p.small.muted', 'D-Map also sent the page, your browser and screen size, the app version and the last error id, so the support team can find the problem. Never your password.'))) : null)));
}

function viewShot(src, name) {
  if (!src) return;
  modal({ title: name, wide: true, body: h('div.sp-view', h('img', { src, alt: name })), actions: [{ label: 'Close', kind: 'primary' }] });
}

function setStatus(d, to, reload) {
  const reopen = to === 'OPEN';
  const needNote = to === 'RESOLVED' || (reopen && !d.isSupport);
  const ta = h('textarea.textarea', { rows: 3, maxlength: 1000, placeholder: to === 'RESOLVED' ? 'How was it solved? The person reads this.' : reopen ? 'What is still wrong?' : 'Note for the person (optional)' });
  modal({ title: to === 'RESOLVED' ? `Resolve ${d.ticketNo}` : reopen ? `Open ${d.ticketNo} again` : `${d.ticketNo}: in progress`,
    body: h('div', h('label.ri-label', needNote ? 'Note (required)' : 'Note (optional)'), ta),
    actions: [{ label: 'Cancel' }, { label: to === 'RESOLVED' ? 'Mark resolved' : reopen ? 'Open again' : 'Mark in progress', kind: 'primary', onClick: async () => {
      if (needNote && !ta.value.trim()) { toast('Please write a note', 'err'); return false; }
      await post(`/support/tickets/${d.publicId}/status`, { status: to, note: ta.value.trim() || undefined });
      toast('Status saved'); reload(); return true;
    } }] });
}
