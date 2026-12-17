// Item 48: "how to proceed" note for an item that is waiting on me (my_turn), shown on My work + lists.
import { h, icon } from '../assets/js/core/dom.js';
import { kind } from '../assets/js/core/session.js';

// item 105 (A2): what to do now, in simple words
const TASK = {
  UNASSIGNED: (t) => (t.declined ? `${t.declined.name} said no. Give it to someone else` : 'Choose who does this and the deadline'),
  ASSIGNED: (t, k) => (k === 'artist' ? 'Accept this task and say when you start' : 'Waiting for the artist to accept'),
  ARTIST_ACCEPTED: () => 'Press “Start work” when you begin',
  IN_PROGRESS: () => 'Finish the work and send it to the manager',
  MANAGER_REVIEW: () => 'Check the work: approve it or send it back',
  MANAGER_REWORK: () => 'Fix what the manager asked and send it again',
  PMT_REVIEW: () => 'Check the work: approve it or ask for changes',
  CHANGES_REQUESTED: () => 'Read the change, then choose who does it and the deadline',
  CHANGE_ACCEPTED: (t, k) => (k === 'artist' ? 'Make the change and send it again'
    : t.assignee_name ? 'Waiting for the artist to make the change' : 'Choose who does the change and the deadline'),
  ON_HOLD: () => 'On hold: start it again, cancel it or keep it on hold',
};
const REQUEST = {
  REQUESTED: () => 'Read the request: accept it or ask for details',
  DEFERRED: () => 'Add the missing details and send it again',
  MANAGER_ACCEPTED: () => 'Add the tasks and give them to people',
  IN_PROGRESS: () => 'Add tasks or check how they are going',
  ON_HOLD: () => 'On hold: start it again, cancel it or keep it on hold',
};

// text or null
export function nextStepText(entity, row) {
  if (!row || !row.my_turn) return null;
  const f = (entity === 'task' ? TASK : REQUEST)[row.status];
  return f ? f(row, kind()) : null;
}

export function nextStep(entity, row) {
  const t = nextStepText(entity, row);
  return t ? h('span.next-step', icon('chevronRight', 'small-ico'), t) : null;
}
