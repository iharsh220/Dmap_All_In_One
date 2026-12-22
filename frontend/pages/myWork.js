// Item 120 (user 2026-12-17): "My work" = only the tasks and changes given to ME. Open = given to me now (to accept, doing,
// sent back to fix, on hold, waiting for review); Done = I finished it, last 90 days (a search looks further back).
// Home stays the place for "what needs my attention" (for managers: their whole vertical).
import { get } from '../assets/js/core/api.js';
import { query, setQuery } from '../assets/js/core/router.js';
import { debounce } from '../assets/js/core/ui.js';
import { itemList } from '../components/list.js';
import { h, icon } from '../assets/js/core/dom.js';
import { taskColumns, taskCard, kindClass, typedTabs } from './tasks.js';
import { pinnedSection } from '../components/pinned.js';

const taskLink = (t) => (Number(t.current_revision_no) > 1 && t.change_public_id ? `/tasks/${t.public_id}/v${t.current_revision_no}/changes/${t.change_public_id}` : `/tasks/${t.public_id || t.id}`);

export default async function myWork({ el, title }) {
  title('My work');
  const q = query();
  const state = { tab: q.get('tab') === 'done' ? 'done' : 'open', kind: ['task', 'change'].includes(q.get('kind')) ? q.get('kind') : '', q: q.get('q') || '' };
  // item 134 (user 2026-12-21): tabs with counts like the Projects page; Open / Done is the small switch below
  const tabs = typedTabs([{ id: '', label: 'All' }, { id: 'task', label: 'Tasks', mark: 'task' }, { id: 'change', label: 'Changes', mark: 'change' }],
    state.kind, (id) => { state.kind = id; reload(); }, 'All, tasks or changes');
  const chip = (id, label) => {
    const b = h('button.type-chip', { type: 'button', 'aria-pressed': String(state.tab === id) }, label);
    b.addEventListener('click', () => { if (state.tab === id) return; state.tab = id; chips.forEach((c) => c.setAttribute('aria-pressed', String(c === b))); reload(); });
    return b;
  };
  const chips = [chip('open', 'Open'), chip('done', 'Done')];
  const input = h('input.input', { type: 'search', value: state.q, placeholder: 'Search task, task no., project…', 'aria-label': 'Search my work' });
  input.addEventListener('input', debounce(() => { state.q = input.value.trim(); reload(); }, 350));
  const note = h('p.small.muted', { style: { margin: '4px 0 8px' } });

  const list = itemList({
    pinType: 'tasks', columns: taskColumns(), card: taskCard, link: taskLink, rowClass: kindClass,
    onLoad: (res) => { const k = res.kinds || {}; tabs.setCount('', (k.task || 0) + (k.change || 0)); tabs.setCount('task', k.task || 0); tabs.setCount('change', k.change || 0); },
    load: (p) => get('/tasks', { ...p, assigned: state.tab, kind: state.kind || undefined, q: state.q || undefined, sort: state.tab === 'done' ? 'newest' : undefined }),
    empty: () => ({ icon: state.tab === 'done' ? 'checkCircle' : 'briefcase', title: state.tab === 'done' ? 'Nothing finished here' : 'Nothing given to you right now',
      text: state.tab === 'done' ? (state.q ? 'Nothing matches this search.' : 'Work you finished in the last 90 days shows here. Search to look further back.') : 'New tasks and changes given to you show here.' }),
  });
  // item 149: my pinned tasks / changes on top (the kind of the open tab)
  const pins = pinnedSection({ kinds: ['task', 'change'] });
  function reload() {
    pins.show(state.kind ? [state.kind] : ['task', 'change']);
    setQuery({ tab: state.tab, kind: state.kind, q: state.q });
    note.textContent = state.tab === 'done' ? (state.q ? 'Searching all your finished work.' : 'Finished in the last 90 days. Search to find older work.') : 'Everything given to you now: to accept, to do, to fix, on hold or waiting for review.';
    list.reload();
  }

  el.append(
    h('div.page-head', h('div.grow', h('h1', 'My work'), h('p', 'Only the tasks and changes given to you.'))),
    pins.el,
    tabs.el,
    h('div.toolbar', h('div.type-chips', chips), h('div.input-icon.search', icon('search'), input)),
    note, list.el);
  reload();
}
