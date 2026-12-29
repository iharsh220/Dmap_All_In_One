// Item 107 (user, 2026-12-17): one status for a project, a task and a change, and a second status.
// Same rules as backend/src/utils/phase.js (the server sends phase + phase_label; this file names and colours them).
import { kind } from './session.js';

export const PHASES = [
  { key: 'acceptance_pending', label: 'Acceptance pending', color: 'blue' },
  { key: 'details_needed', label: 'More details needed', color: 'amber' },
  { key: 'accepted', label: 'Accepted', color: 'indigo' },
  { key: 'upcoming', label: 'Upcoming', color: 'gray' },
  { key: 'in_progress', label: 'In progress', color: 'violet' },
  { key: 'under_review', label: 'Under review', color: 'amber' },
  { key: 'completed', label: 'Completed', color: 'green' },
  { key: 'cancelled', label: 'Cancelled', color: 'gray' },
  { key: 'on_hold', label: 'On hold', color: 'orange' },
];
const BY = Object.fromEntries([...PHASES, { key: 'draft', label: 'Draft', color: 'gray' }, { key: 'scheduled', label: 'Scheduled', color: 'indigo' }].map((p) => [p.key, p]));
export const phaseOf = (key) => BY[key] || null;

// the same mapping as the server, for screens that only know the step (older versions, links)
const TASK = { UNASSIGNED: 'acceptance_pending', ASSIGNED: 'acceptance_pending', CHANGES_REQUESTED: 'acceptance_pending', CHANGE_ACCEPTED: 'accepted',
  ARTIST_ACCEPTED: 'accepted', IN_PROGRESS: 'in_progress', MANAGER_REWORK: 'in_progress', MANAGER_REVIEW: 'under_review', PMT_REVIEW: 'under_review',
  COMPLETED: 'completed', CANCELLED: 'cancelled', ON_HOLD: 'on_hold' };
const WR = { DRAFT: 'draft', REQUESTED: 'acceptance_pending', DEFERRED: 'details_needed', MANAGER_ACCEPTED: 'accepted', IN_PROGRESS: 'in_progress',
  ON_HOLD: 'on_hold', COMPLETED: 'completed', REJECTED: 'cancelled', CANCELLED: 'cancelled' };
const CHANGE = { OPEN: 'acceptance_pending', ACCEPTED: 'accepted', IN_PROGRESS: 'in_progress', RESOLVED: 'completed', REJECTED: 'cancelled', CANCELLED: 'cancelled' };
export const phaseFromStep = (entity, code) => (entity === 'work_request' ? WR : entity === 'change_request' ? CHANGE : TASK)[code] || null;

// second status: "Your turn" for whoever must act; the admin does not act on work and sees who it waits for
const WAIT = { pmt: 'Requester', manager: 'Manager', artist: 'Artist' };
export const filterParams = (state) => ({
  phase: state.phase || undefined,
  overdue: state.second === 'overdue' ? 'true' : undefined,
  waiting: /^wait_/.test(state.second || '') ? state.second.slice(5) : undefined,
  owner: state.owner === 'me' ? 'me' : undefined, // item 144: "Only mine"; item 187: 'all' = everyone's (the requester's default is 'me')
  divisionId: state.divisionId || undefined, managerId: state.managerId || undefined, // item 119 (D3)
  memberId: state.memberId || undefined, // item 204: a creative user of my team
});
export const secondOptions = () => (kind() === 'admin'
  ? [{ value: 'overdue', label: 'Overdue' }, ...Object.entries(WAIT).map(([k, v]) => ({ value: `wait_${k}`, label: `Waiting on: ${v}` }))]
  : [{ value: 'turn', label: 'Your turn' }, { value: 'overdue', label: 'Overdue' }]);
export const waitingLabel = (w) => WAIT[w] || null;
