'use strict';
/*
 * Item 101 (user 2026-12-15): "What's new" in feature words, per role ("not API ke taraf se, new feature ke taraf se").
 * Newest release first. Each item says what a person can now DO and where to find it; `for` = who sees it:
 *   pmt     = PMT (requester side)
 *   manager = Manager + Creative Lead
 *   artist  = creative team member
 *   admin   = Super Admin
 * `link` (optional) = an app path for the "Show me" button. Keep it short and plain; no API / database words.
 * HOW TO ADD A RELEASE: put a new block at the top with the package.json version; the popup shows it once to each
 * person whose role has at least one item in it.
 */
const ALL = ['pmt', 'manager', 'artist', 'admin'];
const MGR = ['manager', 'admin'];

module.exports = [
  {
    version: '0.76.0', date: '2026-12-16', title: 'Better on the phone, exact numbers',
    items: [
      { for: ALL, title: 'Easier on the phone', text: 'Pages fit the phone screen better, with bigger buttons. On the Dashboard, tables show as cards you can read without scrolling sideways, with a "Sort by" box at the top.' },
      { for: MGR, title: 'Dashboard numbers match', text: 'Task pages and change pages on the Overview now match the Tasks, Changes and Main report pages. Months and dates count by the India date.' },
    ],
  },
  {
    version: '0.75.0', date: '2026-12-15', title: 'Your projects',
    items: [
      { for: ['artist'], title: 'See the whole project', text: 'Requests now shows the projects you have a task in. Open one to see all its tasks and changes and who is on them. Your own tasks open as before; other people\'s tasks show "Not your task".', link: '/work-requests' },
    ],
  },
  {
    version: '0.74.1', date: '2026-12-15', title: 'Old projects are here',
    items: [
      { for: ['pmt', 'manager', 'admin'], title: 'Your old projects from the old D-Map', text: 'Old projects, tasks and changes are now in D-Map. Some old files were not brought over: they show "File not available". If you have the file, press "Upload again" next to it.' },
      { for: ['artist'], title: 'Your old tasks from the old D-Map', text: 'Old tasks are now in D-Map. An old file that shows "File not available" can be put back by the manager or the PMT.' },
    ],
  },
  {
    version: '0.74.0', date: '2026-12-15', title: 'Comments on the image + Brand library',
    items: [
      { for: ['pmt'], title: 'Point at the exact spot', text: 'Open an image (eye button on a file) and press "Add a pin". Click where the change is needed and write it, e.g. "make the logo bigger". The team sees the number on the image.' },
      { for: ['manager', 'admin'], title: 'Pins on images', text: 'In an image preview: "Add a pin", click on the spot, write the comment. Tick "Only the creative team sees it" for internal notes. Mark pins done when fixed. Files show how many pins are open.' },
      { for: ['artist'], title: 'See exactly what to change', text: 'Numbered pins on an image show what to change and where. Open the image, read the pins, and mark them done when fixed.' },
      { for: ['pmt', 'manager', 'admin'], title: 'Brand library', text: 'Keep the logos, fonts and guidelines of each brand in one place, never deleted. Side menu > Brand library, or "Brand library" next to the brand on a project.', link: '/brands' },
      { for: ['artist'], title: 'Brand library', text: 'Find the logos, fonts and guidelines of a brand in one place: side menu > Brand library.', link: '/brands' },
    ],
  },
  {
    version: '0.73.0', date: '2026-12-15', title: 'Compare versions',
    items: [
      { for: ['pmt'], title: 'Before and after, side by side', text: 'When a task comes back after your changes, open it and press "Compare versions" (Deliveries). See the old and new work next to each other, or drag the slider over two images.' },
      { for: ['manager', 'admin'], title: 'Compare versions', text: 'Task page > Deliveries > "Compare versions": any two versions side by side, or a slider over two images. On a change page: "Compare with earlier".' },
      { for: ['artist'], title: 'Compare your versions', text: 'On a task with changes, "Compare versions" (Deliveries) shows your earlier and latest work side by side.' },
    ],
  },
  {
    version: '0.72.0', date: '2026-12-15', title: 'What\'s new, for you',
    items: [
      { for: ALL, title: 'This window', text: 'After every D-Map update you see here what is new for you. Find it again any time: your name (top right) > What\'s new.', link: '/whats-new' },
    ],
  },
  {
    version: '0.71.0', date: '2026-12-15', title: 'Hand over a person\'s work',
    items: [
      { for: ['admin'], title: 'Handover page', text: 'When a manager or lead leaves or moves, give all their open projects, tasks and changes to someone else in one step. Dashboard > Setup > Handover. People who left but still hold work are listed at the top.' },
      { for: ['pmt'], title: 'Told when your manager changes', text: 'If your project gets a new manager, you get a mail with their name.' },
    ],
  },
  {
    version: '0.70.0', date: '2026-12-15', title: 'Task templates made easy',
    items: [
      { for: MGR, title: 'Task templates page', text: 'Keep ready sets of tasks for your team: make, edit, delete and search them. Menu > Task templates.', link: '/task-templates' },
      { for: MGR, title: 'Pick a template, assign, done', text: 'Add task > From a template shows your templates as cards with search. Untick what you do not need and pick who does each task, right there.' },
    ],
  },
  {
    version: '0.69.0', date: '2026-12-15', title: 'More work on a completed project',
    items: [
      { for: MGR, title: 'Reopen a completed project', text: 'On a completed project use "Reopen project" (with a reason) or simply "Add task". The project is In progress again and completes by itself when the new work is approved.' },
      { for: ['pmt'], title: 'Reopened by the team', text: 'If the creative team reopens your completed project for more work, you get a mail. Feedback is asked only once per project.' },
    ],
  },
  {
    version: '0.68.0', date: '2026-12-15', title: 'Less scrolling',
    items: [
      { for: ALL, title: 'Open and close sections', text: 'On project, task and change pages, tap a card\'s title (or its arrow) to close or open it. Closed cards show a short summary, e.g. "Comments · 3 · 1 new". Your choice is remembered; "Open all / Close all" is at the top.' },
    ],
  },
  {
    version: '0.67.0', date: '2026-12-14', title: 'Creative Lead = Manager',
    items: [
      { for: MGR, title: 'Creative Leads have the manager\'s rights', text: 'A Creative Lead can now do everything a manager can: accept, reject, cancel, hand over, templates and reports.' },
    ],
  },
  {
    version: '0.66.0', date: '2026-12-14', title: 'Where is my project',
    items: [
      { for: ['pmt'], title: 'Project tracker', text: 'At the top of every project: Request > Accepted > In work > Review > Delivered, with real dates, the expected delivery and a warning when it is late.' },
      { for: ['manager', 'artist', 'admin'], title: 'Project tracker', text: 'Each project page shows its steps with dates and the expected delivery. Tap "Where is my project" to open it.' },
    ],
  },
];
