// Item 120 (user 2026-12-17): "Projects" = find anything. Tabs Projects / Tasks / Changes, then search + filters for that tab,
// then the list with its status and "With" (who has it now). Replaces the old Tasks page (/tasks opens the Tasks tab here).
import { h } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { query, setQuery } from '../assets/js/core/router.js';
import { itemList } from '../components/list.js';
import { filterParams } from '../assets/js/core/phase.js';
import { requestColumns, requestCard, repeatAction } from './requests.js';
import { taskColumns, taskCard, kindClass, toolbar, typedTabs } from './tasks.js';
import { pinnedSection } from '../components/pinned.js';

const TABS = [
  { id: 'project', label: 'Projects', mark: 'project' },
  { id: 'task', label: 'Tasks', mark: 'task', sub: 'The first work (V1)' },
  { id: 'change', label: 'Changes', mark: 'change', sub: 'Work sent back (V2, V3 …)' },
];
// a task in a change round opens that change's own page (item 96)
const taskLink = (t) => (Number(t.current_revision_no) > 1 && t.change_public_id ? `/tasks/${t.public_id}/v${t.current_revision_no}/changes/${t.change_public_id}` : `/tasks/${t.public_id || t.id}`);

export default async function projects({ el, title }) {
  title('Projects');
  const q = query();
  const state = { tab: TABS.some((t) => t.id === q.get('tab')) ? q.get('tab') : 'project', phase: q.get('phase') || '', second: q.get('second') || '',
    q: q.get('q') || '', divisionId: q.get('divisionId') || '', managerId: q.get('managerId') || '', owner: q.get('owner') === 'me' ? 'me' : '' };
  const tabs = typedTabs(TABS, state.tab, (id) => { state.tab = id; paint(); }, 'Projects, tasks or changes');
  const { setCount } = tabs;

  const bar = h('div'); const box = h('div'); const hint = h('p.small.muted', { style: { margin: '4px 0 0' } });
  const params = () => ({ ...filterParams(state), q: state.q || undefined, turn: state.second === 'turn' ? 'mine' : undefined });
  // item 134: the open list brings only its own count; the other tab(s) get theirs here, with the same search + filters
  let seq = 0;
  function otherCounts() {
    const my = ++seq;
    const ask = (path, use) => get(path, { limit: 1, ...params() }).then((r) => { if (my === seq) use(r); }).catch(() => { if (my === seq) use({}); });
    if (state.tab === 'project') ask('/tasks', (r) => { setCount('task', r.kinds && r.kinds.task); setCount('change', r.kinds && r.kinds.change); });
    else ask('/work-requests', (r) => setCount('project', r.total));
  }
  // item 149: my pinned projects / tasks / changes of the open tab, on top
  const pins = pinnedSection();
  function paint() {
    pins.show([state.tab]);
    setQuery({ tab: state.tab, phase: state.phase, second: state.second, q: state.q, divisionId: state.divisionId, managerId: state.managerId, owner: state.owner });
    const tab = TABS.find((t) => t.id === state.tab);
    hint.textContent = tab.sub || '';
    bar.replaceChildren(toolbar({ entity: state.tab === 'project' ? 'work_request' : 'task', state, search: true, onChange: () => { setQuery({ ...state }); list.reload(); otherCounts(); },
      placeholder: state.tab === 'project' ? 'Search project, brand, description…' : 'Search task, task no., project no. or name…' }));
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
    h('div.page-head', h('div.grow', h('h1', 'Projects'), h('p', 'Find any project, task or change. "With" shows who has it now.'))),
    pins.el,
    tabs.el,
    hint, bar, box);
  paint();
}
