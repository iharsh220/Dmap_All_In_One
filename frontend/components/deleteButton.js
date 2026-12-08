// Delete button (user 2026-12-08): soft delete only, reason required. Shown only to people with the right
// (project / task manager, admin). The item disappears from lists but stays in the database and the logs.
import { h, icon } from '../assets/js/core/dom.js';
import { del } from '../assets/js/core/api.js';
import { go } from '../assets/js/core/router.js';
import { can } from '../assets/js/core/session.js';
import { modal, toast } from '../assets/js/core/ui.js';

// what = 'project' | 'task'; path = '/work-requests/5' | '/tasks/9'; after = where to go next
export function deleteButton({ what, path, label, after }) {
  if (!can(what === 'project' ? 'work_request.delete' : 'task.delete')) return null;
  return h('button.btn.btn-sm.btn-ghost.danger-text', { type: 'button', onclick: () => ask({ what, path, label, after }) }, icon('trash'), `Delete ${what}`);
}

function ask({ what, path, label, after }) {
  const reason = h('textarea.input', { rows: 3, maxlength: 500, placeholder: 'Why is it deleted? (required)', 'aria-label': 'Reason' });
  const err = h('div.small', { style: { color: 'var(--error)' }, hidden: true }, 'Please write a reason.');
  modal({
    title: `Delete this ${what}?`,
    body: h('div.stack', h('p', `“${label}” will disappear from every list. It is not erased: it stays in the records and the logs.`,
      what === 'project' ? ' Its tasks are deleted with it.' : ''), reason, err),
    actions: [{ label: 'Keep it' }, { label: `Delete ${what}`, kind: 'danger', onClick: async () => {
      const r = reason.value.trim();
      if (!r) { err.hidden = false; reason.focus(); return false; }
      await del(path, { body: { reason: r } });
      toast(`${what === 'project' ? 'Project' : 'Task'} deleted`);
      go(after);
      return true;
    } }],
  });
}
