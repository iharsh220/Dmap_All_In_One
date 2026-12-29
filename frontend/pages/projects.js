// Item 120 (user 2026-12-17): "Projects" = find anything. Tabs Projects / Tasks / Changes, then search + filters for that tab,
// then the list with its status and "With" (who has it now). Replaces the old Tasks page (/tasks opens the Tasks tab here).
import { h } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { query, setQuery } from '../assets/js/core/router.js';
import { itemList } from '../components/list.js';
import { kind } from '../assets/js/core/session.js';
import { PMT_SIMPLE } from '../assets/js/core/features.js';
import { filterParams } from '../assets/js/core/phase.js';
import { requestColumns, requestCard, repeatAction } from './requests.js';
import { taskColumns, taskCard, kindClass, toolbar, typedTabs } from './tasks.js';

const TABS = [
  { id: 'project', label: 'Projects', mark: 'project' },
  { id: 'task', label: 'Tasks', mark: 'task', sub: 'The first work (V1)' },
  { id: 'change', label: 'Changes', mark: 'change', sub: 'Work sent back (V2, V3 …)' },
  { id: 'pinned', label: 'Pinned', mark: 'pin', sub: 'Projects, tasks and changes you pinned. Tap the pin again to take one off.' }, // item 149
];
// a task in a change round opens that change's own page (item 96)
const taskLink = (t) => (Number(t.current_revision_no) > 1 && t.change_public_id ? `/tasks/${t.public_id}/v${t.current_revision_no}/changes/${t.change_public_id}` : `/tasks/${t.public_id || t.id}`);

export default async function projects({ el, title }) {
  title('Projects');
  const q = query();
  // item 195: the requester works with projects and their output; tasks and changes stay inside the project
  const simple = PMT_SIMPLE && kind() === 'pmt';
  const tabList = simple ? TABS.filter((t) => t.id === 'project' || t.id === 'pinned') : TABS;
  const state = { tab: tabList.some((t) => t.id === q.get('tab')) ? q.get('tab') : 'project', phase: q.get('phase') || '', second: q.get('second') || '',
    q: q.get('q') || '', divisionId: q.get('divisionId') || '', managerId: q.get('managerId') || '', memberId: q.get('memberId') || '',
    // item 187: a requester sees only their own projects at first (?owner=all = everyone's)
    owner: q.get('owner') === 'all' ? 'all' : q.get('owner') === 'me' || kind() === 'pmt' ? 'me' : '' };
  const tabs = typedTabs(tabList, state.tab, (id) => { state.tab = id; paint(); }, 'Projects, tasks or changes');
  const { setCount } = tabs;

  const bar = h('div'); const box = h('div'); const hint = h('p.small.muted', { style: { margin: '4px 0 0' } });
  const params = () => ({ ...filterParams(state), q: state.q || undefined, turn: state.second === 'turn' ? 'mine' : undefined });
  const pinParams = () => ({ ...params(), owner: undefined }); // item 187: Pinned = every pin, whoever's project
  // item 134: the open list brings only its own count; the other tab(s) get theirs here, with the same search + filters
  let seq = 0;
  function otherCounts() {
    const my = ++seq;
    const ask = (path, use, extra) => get(path, { limit: 1, ...params(), ...extra }).then((r) => { if (my === seq) use(r); }).catch(() => { if (my === seq) use({}); });
    if (state.tab !== 'project') ask('/work-requests', (r) => setCount('project', r.total));
    if (!simple && (state.tab === 'project' || state.tab === 'pinned')) ask('/tasks', (r) => { setCount('task', r.kinds && r.kinds.task); setCount('change', r.kinds && r.kinds.change); });
    if (state.tab !== 'pinned') { // item 149: pinned projects + pinned tasks / changes
      let n = 0; let left = 2;
      const add = (r) => { n += Number(r.total) || 0; left -= 1; if (!left) setCount('pinned', n); };
      ask('/work-requests', add, { pinned: 'true', owner: undefined }); ask('/tasks', add, { pinned: 'true', owner: undefined });
    }
  }
  // item 149 (user 2026-12-22): the Pinned tab = my pinned projects, then my pinned tasks and changes
  function pinnedLists() {
    const got = {}; const sum = () => { if ('p' in got && 't' in got) setCount('pinned', got.p + got.t); };
    const head = (text) => h('div.section-title.pin-title', h('h2', text));
    const pHead = head('Projects'); const tHead = head('Tasks and changes');
    const pl = itemList({ pinType: 'work-requests', rowAction: repeatAction, columns: requestColumns({ withCol: true }), card: requestCard,
      link: (r) => `/work-requests/${r.public_id || r.id}`, onLoad: (res) => { got.p = Number(res.total) || 0; pHead.firstChild.textContent = `Projects (${got.p})`; sum(); },
      load: (p) => get('/work-requests', { ...p, ...pinParams(), pinned: 'true' }),
      empty: { icon: 'folder', title: 'No pinned project', text: 'Tap the pin on a project to keep it here.' } });
    const tl = itemList({ pinType: 'tasks', columns: taskColumns({ withCol: true }), card: taskCard, link: taskLink, rowClass: kindClass,
      onLoad: (res) => { got.t = Number(res.total) || 0; tHead.firstChild.textContent = `Tasks and changes (${got.t})`; sum(); },
      load: (p) => get('/tasks', { ...p, ...pinParams(), pinned: 'true' }),
      empty: { icon: 'tasks', title: 'No pinned task or change', text: 'Tap the pin on a task or change to keep it here.' } });
    return h('div.stack', pHead, pl.el, tHead, tl.el);
  }
  function paint() {
    setQuery({ tab: state.tab, phase: state.phase, second: state.second, q: state.q, divisionId: state.divisionId, managerId: state.managerId, memberId: state.memberId, owner: state.owner });
    const tab = TABS.find((t) => t.id === state.tab);
    state.noOwner = state.tab === 'pinned';
    hint.textContent = tab.sub || '';
    bar.replaceChildren(toolbar({ entity: state.tab === 'project' ? 'work_request' : 'task', state, search: true, onChange: () => { setQuery({ tab: state.tab, phase: state.phase, second: state.second, q: state.q, divisionId: state.divisionId, managerId: state.managerId, memberId: state.memberId, owner: state.owner }); if (state.tab === 'pinned') box.replaceChildren(pinnedLists()); else list.reload(); otherCounts(); },
      placeholder: state.tab === 'project' ? 'Search project, project no., brand or PMT name…' : 'Search task, task no., project, project no. or PMT name…' })); // item 204
    if (state.tab === 'pinned') { box.replaceChildren(pinnedLists()); otherCounts(); return; }
    const list = state.tab === 'project'
      ? itemList({ pinType: 'work-requests', rowAction: repeatAction, columns: requestColumns({ withCol: true }), card: requestCard,
        link: (r) => `/work-requests/${r.public_id || r.id}`, onLoad: (res) => setCount('project', res.total),
        load: (p) => get('/work-requests', { ...p, ...params() }),
        empty: { icon: 'folder', title: 'Nothing here', text: 'Try another word or remove the filters.' } })
      : itemList({ pinType: 'tasks', columns: taskColumns({ withCol: true }), card: taskCard, link: taskLink, rowClass: kindClass,
        onLoad: (res) => { if (res.kinds) { setCount('task', res.kinds.task); setCount('change', res.kinds.change); } },
        load: (p) => get('/tasks', { ...p, kind: state.tab, ...params() }),
        empty: { icon: 'tasks', title: 'Nothing here', text: 'Try another word or remove the filters.' } });
    box.replaceChildren(list.el);
    otherCounts();
  }

  el.append(
    h('div.page-head', h('div.grow', h('h1', 'Projects'), h('p', simple ? 'Your projects. Open one to see its output, approve it or ask for changes.' : 'Find any project, task or change. "With" shows who has it now.'))),
    tabs.el,
    hint, bar, box);
  paint();
}
