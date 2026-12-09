// Item 48: "how to proceed" note for an item that is waiting on me (my_turn), shown on My work + lists.
import { h, icon } from '../assets/js/core/dom.js';
import { kind } from '../assets/js/core/session.js';

const TASK = {
  UNASSIGNED: () => 'Pick an artist for this task',
  ASSIGNED: (t, k) => (k === 'artist' ? 'Accept the task and choose your start date' : 'Waiting for the artist to accept'),
  ARTIST_ACCEPTED: () => 'Start the work when you begin',
  IN_PROGRESS: () => 'Finish the work and submit it for review',
  MANAGER_REVIEW: () => 'Review the work: approve and send to the PMT, or send it back',
  MANAGER_REWORK: () => 'Fix what the manager asked and submit again',
  PMT_REVIEW: () => 'Check the work: approve it or ask for changes',
  CHANGES_REQUESTED: () => 'Read the changes the PMT asked for and accept them',
  CHANGE_ACCEPTED: (t, k) => (k === 'artist' ? 'Make the changes and submit again'
    : t.assignee_name ? 'Waiting for the artist to make the changes' : 'Give the changes to an artist'),
  ON_HOLD: () => 'On hold: resume it, cancel it or keep it on hold (reason)',
};
const REQUEST = {
  REQUESTED: () => 'Read the request: accept it or ask for more details',
  DEFERRED: () => 'Add the details the team asked for and send it again',
  MANAGER_ACCEPTED: () => 'Add the tasks and give them to artists',
  IN_PROGRESS: () => 'Add or follow up the tasks of this project',
  ON_HOLD: () => 'On hold: resume it, cancel it or keep it on hold (reason)',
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
