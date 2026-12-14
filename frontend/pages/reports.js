// Reports: TAT (time per step) for managers, leads and admins (user 2026-12-08 "sab ka time nikalna hai").
//   filters: dates (task created), complexity · tiles: average time per step · tabs: by artist / manager / PMT / tasks
//   Excel: CSV download (logged)
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get, download } from '../assets/js/core/api.js';
import { query, setQuery, href } from '../assets/js/core/router.js';
import { errorBox, skeletonRows, empty, toastError, fmtDate } from '../assets/js/core/ui.js';
import { tabsBar } from './tasks.js';
import { took } from '../components/timeline.js';
import { complexityBadge, LEVELS } from '../components/complexity.js';
import { statusBadge } from '../components/list.js';

const hrs = (x) => (x == null ? '—' : took(x * 36e5));
const stars = (x) => (x == null ? '—' : `${x} ★`);
const ymd = (d) => d.toISOString().slice(0, 10);

export default async function reports({ el, title }) {
  title('Reports');
  const qp = query();
  const to = h('input.input', { type: 'date', value: qp.get('to') || ymd(new Date()), 'aria-label': 'To' });
  const from = h('input.input', { type: 'date', value: qp.get('from') || ymd(new Date(Date.now() - 89 * 864e5)), 'aria-label': 'From' });
  const cx = h('select.select', { 'aria-label': 'Complexity' }, h('option', { value: '' }, 'All complexity'), LEVELS.map((l) => h('option', { value: l.code, selected: qp.get('complexity') === l.code }, l.label)));
  const xl = h('button.btn.btn-secondary', { type: 'button' }, icon('download'), ' Excel');
  const params = () => ({ from: from.value, to: to.value, ...(cx.value ? { complexity: cx.value } : {}) });
  const box = h('div.stack');
  el.append(h('div.page-head', h('div.grow', h('h1', 'TAT report'), h('p', 'How long every step takes, per artist, manager and requester. Time on hold is left out.'))),
    h('div.rp-filters', h('label.rp-f', h('span.small.muted', 'From'), from), h('label.rp-f', h('span.small.muted', 'To'), to), h('label.rp-f', h('span.small.muted', 'Complexity'), cx), h('div.grow'), xl),
    box);
  let view = qp.get('view') || 'artist';

  const tile = (label, v, sub) => h('div.rp-tile', h('div.rp-v', v), h('div.rp-l', label), sub ? h('div.small.muted', sub) : null);
  const table = (cols, rows) => h('div.card.rp-tcard', h('div.tt-wrap', h('table.tt.rp-table', h('thead', h('tr', cols.map((c) => h('th', c[0])))),
    h('tbody', rows.map((r) => h('tr', cols.map((c) => h('td', { class: c[2] || '' }, c[1](r)))))))));

  async function load() {
    setQuery({ from: from.value, to: to.value, complexity: cx.value || undefined, view: view === 'artist' ? undefined : view });
    clear(box).append(skeletonRows(4));
    let r;
    try { r = await get('/reports/tat', params()); } catch (e) { clear(box).append(errorBox(e, load)); return; }
    clear(box);
    const s = r.summary;
    if (!s) { box.append(empty({ icon: 'history', title: 'No tasks in this window', text: 'Pick other dates or complexity.' })); return; }
    box.append(h('div.rp-tiles',
      tile('Tasks', String(s.tasks), `${s.completed} completed · ${s.changes} changes`),
      tile('Request → accepted', hrs(s.request_to_accept_h)),
      tile('Assigned → artist accepts', hrs(s.assign_to_accept_h)),
      tile('Accepted → first delivery', hrs(s.accept_to_first_delivery_h)),
      tile('Manager review', hrs(s.manager_review_avg_h), 'each delivery'),
      tile('Requester review', hrs(s.pmt_review_avg_h), 'each forward'),
      tile('Total per task', hrs(s.total_h), 'created → approved'),
      tile('Client (QC)', stars(s.qc_client_stars), s.qc_ease != null ? `ease ${s.qc_ease} ★` : 'no answers yet')),
    h('div.rp-cx', s.by_complexity.filter((c) => c.tasks).map((c) => h('span.rp-cxi', complexityBadge(c.complexity), ` ${c.tasks} task${c.tasks === 1 ? '' : 's'} · ${hrs(c.total_h)}`))),
    ...(r.truncated ? [h('p.small.muted', 'Very many tasks: narrow the dates to see all of them.')] : [])); // native append() would print "null"
    const body = h('div');
    const tabs = tabsBar([{ id: 'artist', label: `Artists (${r.byArtist.length})` }, { id: 'manager', label: `Managers (${r.byManager.length})` },
      { id: 'pmt', label: `Requesters (${r.byPmt.length})` }, { id: 'tasks', label: `Tasks (${r.totalTasks})` }], view, (id) => { view = id; setQuery({ ...params(), view: id === 'artist' ? undefined : id }); show(); });
    const n = (k) => (g) => String(g[k]);
    const show = () => {
      if (view === 'artist') body.replaceChildren(table([['Artist', (g) => g.name], ['Tasks', n('tasks'), 'num'], ['Done', n('completed'), 'num'], ['Changes', n('changes'), 'num'],
        ['Accepts in', (g) => hrs(g.assign_to_accept_h), 'nowrap'], ['First delivery in', (g) => hrs(g.accept_to_first_delivery_h), 'nowrap'], ['Total per task', (g) => hrs(g.total_h), 'nowrap'], ['Client (QC)', (g) => stars(g.qc_client_stars), 'nowrap']], r.byArtist));
      else if (view === 'manager') body.replaceChildren(table([['Manager', (g) => g.name], ['Tasks', n('tasks'), 'num'], ['Done', n('completed'), 'num'],
        ['Reviews in', (g) => hrs(g.manager_review_avg_h), 'nowrap'], ['Total per task', (g) => hrs(g.total_h), 'nowrap'], ['Client ease (QC)', (g) => stars(g.qc_ease), 'nowrap']], r.byManager));
      else if (view === 'pmt') body.replaceChildren(table([['Requester', (g) => g.name], ['Tasks', n('tasks'), 'num'], ['Changes', n('changes'), 'num'],
        ['Accepted in', (g) => hrs(g.request_to_accept_h), 'nowrap'], ['Reviews in', (g) => hrs(g.pmt_review_avg_h), 'nowrap'], ['Total per task', (g) => hrs(g.total_h), 'nowrap'],
        ['Brief / inputs (QC)', (g) => stars(g.qc_client_stars), 'nowrap'], ['Ease (QC)', (g) => stars(g.qc_ease), 'nowrap']], r.byPmt));
      else body.replaceChildren(table([['Task', (t) => h('a', { href: href(`/tasks/${t.task_public_id || t.public_id || t.task_id}`) }, h('b', t.task_no), ` ${t.title}`)], ['Status', (t) => statusBadge('task', t.status)],
        ['Complexity', (t) => complexityBadge(t.complexity) || '—'], ['Artist', (t) => t.artist || '—'], ['Manager', (t) => t.manager || '—'],
        ['Accepts in', (t) => hrs(t.assign_to_accept_h), 'nowrap'], ['First delivery', (t) => hrs(t.accept_to_first_delivery_h), 'nowrap'],
        ['Reviews (mgr / req)', (t) => `${hrs(t.manager_review_avg_h)} / ${hrs(t.pmt_review_avg_h)}`, 'nowrap'], ['Rework / changes', (t) => `${t.rework_rounds} / ${t.changes}`, 'num'],
        ['Total', (t) => hrs(t.total_h), 'nowrap'], ['Created', (t) => fmtDate(t.created_at), 'nowrap']], r.tasks));
    };
    box.append(tabs, body); show();
  }
  xl.addEventListener('click', async () => {
    xl.disabled = true;
    try { await download(`/reports/tat?${new URLSearchParams({ ...params(), format: 'csv' })}`, `tat-report-${from.value}-to-${to.value}.csv`); } catch (e) { toastError(e); }
    xl.disabled = false;
  });
  [from, to, cx].forEach((x) => x.addEventListener('change', load));
  load();
}
