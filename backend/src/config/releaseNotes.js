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
    version: '0.156.0', date: '2026-12-31', title: 'Delete or change a wrong file',
    items: [
      { for: ALL, title: 'Uploaded the wrong file? Delete it or change it', text: 'Each file you uploaded now has a Change button (put the right file in its place) and a Delete button. Both ask for a short reason, and the people working on it are told. Managers can do this for the files of their team\'s artists too.' },
    ],
  },
  {
    version: '0.155.0', date: '2026-12-31', title: 'What\'s new, once a day',
    items: [
      { for: ALL, title: 'What\'s new, once a day', text: 'This window now comes at most once a day (when you open D-Map, or at 9 in the morning), and only when there is something new for you.' },
    ],
  },

  {
    version: '0.154.2', date: '2026-12-31', title: 'Requests: the pending count matches the list',
    items: [
      { for: MGR, title: 'Acceptance pending count', text: 'On Requests, the number on the "Acceptance pending" tab and on Requests in the side menu now count only the requests shown in that tab. An accepted project that still needs its tasks is in the Accepted tab and is not counted there.', link: '/requests' },
    ],
  },
  {
    version: '0.154.1', date: '2026-12-31', title: 'See the work of your project team',
    items: [
      { for: ['artist', 'manager'], title: 'Files of the whole project', text: 'On a project you work on, the Output now shows the files and links of every task, also the work of other artists and sister verticals, with the name of who added it. You can view and download them; the other tasks stay closed for you.' },
    ],
  },
  {
    version: '0.154.0', date: '2026-12-30', title: 'Project names: only open projects count',
    items: [
      { for: ['pmt', 'manager', 'admin'], title: 'Reuse the name of a finished project', text: 'A project name now has to be different only from projects that are still open. Once a project is completed or cancelled, its name can be used again.' },
    ],
  },
  {
    version: '0.153.1', date: '2026-12-30', title: 'One form, not two',
    items: [
      { for: MGR, title: 'One set of QC questions when you did the work yourself', text: 'If you are the manager and also did the work, the short questions after approval now come as one form: your manager questions and your work questions together, with one Send.' },
    ],
  },
  {
    version: '0.153.0', date: '2026-12-30', title: 'Cancel just the change',
    items: [
      { for: ['pmt'], title: 'Cancel only your change', text: 'Asked a change on finished work and changed your mind? Use "Cancel this change" on the work card of the project, before the team starts it. The work stays approved as before, and you can ask a new change later.' },
      { for: ALL, title: 'No reminders for cancelled projects', text: 'Work of a cancelled project no longer shows as your turn on Home and no longer sends reminder mails.' },
    ],
  },
  {
    version: '0.151.0', date: '2026-12-30', title: 'Clear names and clear dates',
    items: [
      { for: ['pmt', 'manager', 'admin'], title: 'Every project has its own name', text: 'Two projects can no longer have the same name. If a name is already used, the form tells you which project has it and offers free names you can pick with one tap, for example "Diwali campaign – Dec 2026".' },
      { for: ALL, title: 'The deadline date is always shown', text: 'Lists now show the deadline date first and the reminder under it, like "Due tomorrow" (orange) or "2d late" (red).' },
    ],
  },
  {
    version: '0.150.0', date: '2026-12-29', title: 'Meet your D-Map helper',
    items: [
      { for: ['artist'], title: 'A helper in the bottom right corner', text: 'Tap the little purple bot at the bottom right. It says hello and shows your day: overdue, due today, tasks to start and work sent back to fix. Ask it anything, like "my overdue tasks", "what is due this week" or "TK-2026-000045". Tap an answer to open the task.' },
      { for: MGR, title: 'A helper in the bottom right corner', text: 'Tap the little purple bot at the bottom right. It shows new requests to accept, work to review, tasks not assigned and your team\'s overdue work. Ask "who is free in my team", "who is on leave" or "best projects" (top 5 of the last 90 days).' },
      { for: ['pmt'], title: 'A helper in the bottom right corner', text: 'Tap the little purple bot at the bottom right. It shows work to approve, your open and overdue projects and requests that need more details. Ask "status of WR-2026-000123" or "my overdue projects".' },
    ],
  },
  {
    version: '0.149.0', date: '2026-12-29', title: 'Report an issue',
    items: [
      { for: ALL, title: 'Report an issue with screenshots', text: 'Something not working? Side menu > Support > Report an issue: write what goes wrong, paste or add up to 3 screenshots and send. You get a ticket number, and the support team replies to you here and by email. See your issues under Support > My issues.', link: '/support' },
    ],
  },
  {
    version: '0.148.0', date: '2026-12-29', title: 'You start your task',
    items: [
      { for: ALL, title: 'No automatic start', text: 'A task no longer starts by itself on its start date. When you are ready, open the task and press "Start work". Until then it shows as accepted.' },
    ],
  },
  {
    version: '0.147.0', date: '2026-12-29', title: 'Click a number, see the work',
    items: [
      { for: ALL, title: 'Numbers you can click', text: 'In My Team, click a number (Tasks, Changes, In review, Overdue …) to see exactly that work of the person. On a person\'s page the numbers filter the list below.', link: '/team' },
    ],
  },
  {
    version: '0.146.1', date: '2026-12-29', title: 'A teammate\'s work',
    items: [
      { for: ['artist'], title: 'See a teammate\'s work', text: 'In My Team, open a teammate to see all their projects, tasks and changes. Projects open view only; tasks show who has them but do not open.', link: '/team' },
    ],
  },
  {
    version: '0.146.0', date: '2026-12-29', title: 'See your team\'s projects',
    items: [
      { for: ['artist'], title: 'Your team\'s projects', text: 'In My Team, open any project of your team to see who works on what, the assets, the output names, the comments and the updates. It is view only.', link: '/team' },
    ],
  },
  {
    version: '0.145.0', date: '2026-12-29', title: 'All the work of a team member',
    items: [
      { for: ALL, title: 'Everything of a team member', text: 'In My Team, open a person to see all their projects, tasks and changes, with search and filters, like the Projects page. Email and phone have a copy button.', link: '/team' },
    ],
  },
  {
    version: '0.144.1', date: '2026-12-29', title: 'Old projects: your task, your rights',
    items: [
      { for: MGR, title: 'Old tasks given to you', text: 'An old D-Map task that you have (given to your team, or one you do yourself) can now be assigned, checked and approved by you, as in new projects.', link: '/tasks' },
    ],
  },
  {
    version: '0.144.0', date: '2026-12-29', title: 'All assets everywhere, fewer clicks',
    items: [
      { for: ALL, title: 'Every asset on every page', text: 'The project, task and change pages show all the project\'s assets: the change files first (newest on top), then the project files. Each one is tagged Project or Change.' },
      { for: ALL, title: 'Search by requester name', text: 'In Projects (Projects, Tasks, Changes, Pinned) you can now search by the requester\'s name or the project number.', link: '/projects' },
      { for: MGR, title: 'Filter by creative user', text: 'In Projects, pick a person of your team to see only the projects, tasks and changes they work or worked on.', link: '/projects' },
      { for: MGR, title: 'The right card on top', text: 'When work waits for your check, Output is on top. Otherwise Assets is on top. Home also opens on the tab you used last.' },
    ],
  },
  {
    version: '0.143.0', date: '2026-12-28', title: 'Old tasks: the right manager',
    items: [
      { for: MGR, title: 'Manage old tasks done by your team', text: 'An old D-Map task done by your team in another team\'s project can now be managed and approved by you, as its task manager.', link: '/tasks' },
    ],
  },
  {
    version: '0.142.0', date: '2026-12-28', title: 'Your team\'s work in other teams',
    items: [
      { for: MGR, title: 'See your team\'s work everywhere', text: 'When someone of your team works on a task of another team\'s project, you can now open that task and its project (view and comment). My Team lists those projects and tasks too.', link: '/team' },
    ],
  },
  {
    version: '0.141.0', date: '2026-12-28', title: 'Assets everywhere, output by version, project details on tasks',
    items: [
      { for: ALL, title: 'Assets on every page', text: 'The project\'s assets now show on the project, task and change pages, tagged Project or Change. Anyone working on the project can add assets at any time.', link: '/projects' },
      { for: ['manager', 'artist', 'admin'], title: 'Project details on the task', text: 'A task page now shows the project details: brand, type of work, go live date, what it is about and the requester\'s contact.' },
      { for: ALL, title: 'Output by version', text: 'The Output card shows each task\'s latest version first, with the date, who sent it and where it stands. Earlier versions open with one click.' },
    ],
  },
  {
    version: '0.140.1', date: '2026-12-28', title: 'Task name filled in',
    items: [
      { for: MGR, title: 'Task name filled in', text: 'When you add a task (for your team or a sister vertical), the task name starts as the project name. Change it if you want.', link: '/projects' },
    ],
  },
  {
    version: '0.140.0', date: '2026-12-28', title: 'Assets and Output',
    items: [
      { for: ALL, title: 'Assets and Output', text: 'Files are now named by who gave them: Assets are the requester\'s files (brief, references, files sent with a change); Output is what the creative team made. Project, task and change pages show them in two cards.', link: '/projects' },
      { for: ALL, title: 'Requester contact', text: 'The requester\'s name, team, email and phone now sit together at the top of the project details, with copy buttons.' },
    ],
  },
  {
    version: '0.139.0', date: '2026-12-28', title: 'Requester contact on the project',
    items: [
      { for: ALL, title: 'Email and phone of the requester', text: 'Project details now show the requester\'s email and phone under "Requested by". Press the copy button next to it to copy, or tap it to write a mail or call.', link: '/projects' },
    ],
  },
  {
    version: '0.138.1', date: '2026-12-28', title: 'Help tips only once',
    items: [
      { for: ALL, title: 'Help tips show once', text: 'The help tips of a page open only the first time, even if you close the page in the middle. Press ? at the top to see them again.' },
    ],
  },
  {
    version: '0.138.0', date: '2026-12-28', title: 'A simpler project page for requesters',
    items: [
      { for: ['pmt'], title: 'See the output, approve or ask for changes', text: 'Open a project and you land on its output: one card per piece of work with the latest version. Approve it or ask for changes right on the card. Earlier versions are folded under the card.', link: '/projects' },
      { for: ['pmt'], title: 'Home shows projects waiting for you', text: 'Home now lists the projects that have work ready for your check. Press "See output" to open it.', link: '/' },
    ],
  },
  {
    version: '0.137.1', date: '2026-12-28', title: 'Your work from other teams',
    items: [
      { for: MGR, title: 'Tasks you do for another team', text: 'If you were given a task of another team\'s project (also from the old D-Map), you now see that task and its project, and can accept, start and send the work.', link: '/projects' },
    ],
  },
  {
    version: '0.137.0', date: '2026-12-28', title: 'Your files in your place',
    items: [
      { for: ['pmt'], title: 'Where you add files', text: 'Add your files on the project page, or with a change you ask for (also later, in "Reference files for this change"). Files on a task are added by the creative team. On a change, its deliveries come first.' },
      { for: ['manager', 'artist'], title: 'Where you add files', text: 'Add your work files on the task or change. The project files belong to the requester. On a change, you first see the reference files the requester sent.' },
    ],
  },
  {
    version: '0.136.1', date: '2026-12-28', title: 'Change files, clearly apart',
    items: [
      { for: ALL, title: 'Reference files of a change', text: 'On a change, the files sent when the change was asked now have their own card, "Reference files for this change", right under its deliveries.' },
    ],
  },
  {
    version: '0.136.0', date: '2026-12-28', title: 'Downloads you can see',
    items: [
      { for: ALL, title: 'See your download', text: 'When you download a file, a small window shows how much has arrived, with Cancel. On a slow connection it keeps trying and goes on from where it stopped.' },
      { for: ALL, title: 'Big files upload safely', text: 'Files over 5 MB go up in small parts. If the connection drops, only the missing part is sent again. Choose the same file again within a day and it goes on from where it stopped.' },
    ],
  },
  {
    version: '0.135.0', date: '2026-12-28', title: 'Output first',
    items: [
      { for: ['pmt', 'manager'], title: 'Open a project, see the output', text: 'On a project, Output is now the first tab and opens straight away when work has been delivered. Tasks, Changes and Updates are next to it.' },
    ],
  },
  {
    version: '0.134.2', date: '2026-12-28', title: 'New name: Request status',
    items: [
      { for: ['pmt'], title: 'Request status', text: '"My requests" is now called "Request status": see if a manager has taken on your request. Same page, same tabs.', link: '/work-requests' },
    ],
  },
  {
    version: '0.134.1', date: '2026-12-28', title: 'Upload old files again',
    items: [
      { for: ['artist'], title: 'Upload again', text: 'An old file from the old D-Map shows "File not available"? If you have it, press "Upload again" next to it. It goes back in the same place for everyone.' },
    ],
  },
  {
    version: '0.134.0', date: '2026-12-28', title: 'Your own projects first',
    items: [
      { for: ['pmt'], title: 'Only my projects', text: 'Request status and Projects (also the Tasks and Changes tabs) now show only the projects you asked for. Choose "Everyone\'s projects" in the list bar to see your whole division.', link: '/work-requests' },
    ],
  },
  {
    version: '0.133.0', date: '2026-12-24', title: 'Turnaround times',
    items: [
      { for: ['pmt', 'manager'], title: 'See how long work takes', text: 'On a new request, after you choose the type of project, open "Typical turnaround times" to see how many days the team needs for each complexity.', link: '/work-requests/new' },
    ],
  },
  {
    version: '0.132.0', date: '2026-12-24', title: 'Just pick your go live date',
    items: [
      { for: ['pmt', 'manager'], title: 'Urgency is set for you', text: 'On a new request you only choose when you want to go live (from tomorrow; weekends and holidays are not counted). D-Map shows the urgency that fits that date.', link: '/work-requests/new' },
    ],
  },
  {
    version: '0.131.0', date: '2026-12-24', title: 'User details from the old D-Map',
    items: [
      { for: ['admin'], title: 'User details complete after the move', text: 'When the old D-Map data is moved again, every user gets their department, job role, designation, location, phone and active status from the old D-Map, also users who were already here.' },
    ],
  },
  {
    version: '0.130.4', date: '2026-12-24', title: 'Email preview with pictures',
    items: [
      { for: ['admin'], title: 'Emails show their pictures', text: 'In Dashboard > Emails, an opened email now shows the logo and the banner, just like in the mailbox.' },
    ],
  },
  {
    version: '0.130.3', date: '2026-12-24', title: 'No reminders on days off',
    items: [
      { for: ['pmt'], title: 'No reminders on weekends and holidays', text: 'The "You have not approved" reminder is no longer sent on Saturdays, Sundays or company holidays.' },
    ],
  },
  {
    version: '0.130.2', date: '2026-12-24', title: 'Clearer web project types',
    items: [
      { for: ['pmt'], title: 'Web project types explained', text: 'When you choose Web & Digital Solutions on a new request, each type of project now shows a short line about what it is.', link: '/work-requests/new' },
    ],
  },
  {
    version: '0.130.0', date: '2026-12-24', title: 'Team calendar',
    items: [
      { for: MGR, title: 'Your team on a calendar', text: 'My Team > Team calendar shows the whole month: who has work due, what is overdue, what was done and who is on leave, day by day. Move to any month, pick a person, and click a day for its list.', link: '/team?view=plan' },
    ],
  },
  {
    version: '0.129.0', date: '2026-12-24', title: 'Monthly summary',
    items: [
      { for: MGR, title: 'A summary of last month on the 1st', text: 'On the 1st of every month you get an email with last month: projects asked and completed, work done, how much was on time, the top brands and the client feedback. Managers get their own team, the Super Admin the whole company.' },
    ],
  },
  {
    version: '0.128.0', date: '2026-12-24', title: 'Plan the next 2 weeks',
    items: [
      { for: MGR, title: 'Next 2 weeks on My Team', text: 'My Team > Next 2 weeks shows, for each person, the work due on each of the next 14 days, what is overdue, and their leaves. Weekends and holidays are grey. Red means work is due while the person is away.', link: '/team?view=plan' },
    ],
  },
  {
    version: '0.127.0', date: '2026-12-24', title: 'Why changes are asked',
    items: [
      { for: MGR, title: 'Change reasons report', text: 'Dashboard > Reports > Change reasons: the done changes by change type, brand, artist and division, and who asked them (requester review, after completion, manager). Filter by completed date and download it as Excel.' },
    ],
  },
  {
    version: '0.126.0', date: '2026-12-24', title: 'Brand report',
    items: [
      { for: MGR, title: 'See every brand at a glance', text: 'Dashboard > Reports > Brand report: for each brand, the projects, tasks and changes done, how many were on time or late, and how many changes were asked per task. Filter by completed date and download it as Excel.' },
    ],
  },
  {
    version: '0.125.0', date: '2026-12-24', title: 'Your brands on the request form',
    items: [
      { for: ['pmt'], title: 'Pick a brand you used before', text: 'Click "Which brand is this for?" to see your most used brands and your recent brands. Pick one, or type a new brand.', link: '/work-requests/new' },
    ],
  },
  {
    version: '0.124.1', date: '2026-12-24', title: 'Cleaner request form',
    items: [
      { for: ['pmt'], title: 'Simpler word count', text: 'Under "Tell us about your project" you now see only how many words are written and how many are still needed, without the coloured bar.' },
    ],
  },
  {
    version: '0.124.0', date: '2026-12-24', title: 'Type of work in a clear order',
    items: [
      { for: ['pmt'], title: 'Type of work in a fixed order', text: 'On the request form, "What type of work do you need?" now lists Design, Video, Web, Shoot, Content, then Consulting.' },
    ],
  },
  {
    version: '0.123.0', date: '2026-12-24', title: 'Task types on the form, full user list',
    items: [
      { for: ['pmt'], title: 'See what each type of project includes', text: 'On the request form, under each type of project you now see its task types, so you can pick the right one.' },
      { for: ['admin'], title: 'Users: full list, edit and delete', text: 'Dashboard > Users and roles shows phone, department, designation and job role, and downloads as Excel. Edit changes all of them; Delete removes a user with a reason (their work stays).' },
    ],
  },
  {
    version: '0.122.0', date: '2026-12-24', title: 'Content or the final output?',
    items: [
      { for: ['pmt'], title: 'Ask for the final output', text: 'When you choose Content Writing as the type of work, D-Map asks if content is really what you need at the end. If you need a video, a design or a web link, choose that type of work: the Digilabs team arranges the content part itself.' },
    ],
  },
  {
    version: '0.121.0', date: '2026-12-24', title: 'Working days only, and see who is on leave',
    items: [
      { for: ALL, title: 'Weekends and holidays are greyed out', text: 'Every work date in D-Map (deadline, go live date, start date, the date you want work from a sister vertical) can only be a working day. Saturdays, Sundays and company holidays are grey in the calendar.' },
      { for: ALL, title: 'See who is on leave', text: 'Next to a name you now see "On leave (Full day)", "On leave (Half day)", "On leave (Optional)", "WFH" or "Short hours" for today: in the lists, on project and task pages and in My Team.' },
      { for: MGR, title: 'Leave in the assign list', text: 'When you give work to someone, the list shows who is on leave before the deadline and which kind of leave it is.' },
    ],
  },
  {
    version: '0.120.0', date: '2026-12-24', title: 'Stay signed in on your phone and PC',
    items: [
      { for: ALL, title: 'Remember me', text: '"Remember me" on the sign-in page is ticked for you: D-Map stays open until you sign out, or until you do not open it for 90 days. Untick it on a shared computer.' },
      { for: ALL, title: 'See your kept devices', text: 'Profile > My devices shows which devices are kept signed in. Sign out a device there if you lost it; changing your password also signs out your other devices.', link: '/profile' },
    ],
  },
  {
    version: '0.119.0', date: '2026-12-24', title: 'Leaves: backup, holidays and optional leaves',
    items: [
      { for: ['manager', 'artist', 'admin'], title: 'Choose a backup', text: 'When you add a leave (not for Short Hours or WFH), pick who in your team covers your work. Your managers see the name in the leave mail, and your backup is told by bell and email.' },
      { for: ['manager', 'artist', 'admin'], title: 'Holidays and weekends are greyed out', text: 'In the leave calendar you cannot pick a Saturday, a Sunday or a company holiday, and they are not counted in your leave days.' },
      { for: ['manager', 'artist', 'admin'], title: 'Optional leaves: any 3 a year', text: 'For an Optional Leave the calendar shows only the optional holidays of the year, and how many of your 3 you have used.' },
      { for: ['admin'], title: 'Upload the holiday list once a year', text: 'Setup > Holidays > Upload Excel: one file with a Regional and an Optional sheet. You see the changes before you save. Download Excel format gives the right layout.' },
    ],
  },
  {
    version: '0.118.0', date: '2026-12-23', title: 'Finished old projects come over as completed',
    items: [
      { for: ['admin'], title: 'Old projects with all work done are completed', text: 'When the old D-Map data is brought over, a project whose every task and change was completed there is now Completed here too, even if a review was still pending. The completion date is the date of its last task.' },
    ],
  },
  {
    version: '0.117.0', date: '2026-12-23', title: 'Help is one click away',
    items: [
      { for: ALL, title: 'Help required', text: 'Stuck with something in D-Map? Open Help required in the side menu (on the phone: your account menu) to see who to contact, with email, phone and WhatsApp.' },
      { for: ['admin'], title: 'Pick who people should contact', text: 'In Help required, use Pick people to choose Digilabs users from a list. Their designation, email and phone come from their profile.' },
    ],
  },
  {
    version: '0.116.0', date: '2026-12-23', title: 'Old D-Map data from this financial year',
    items: [
      { for: ['admin'], title: 'Only this year\'s old projects come over', text: 'The move from the old D-Map brings projects with work in this financial year (from 1 April) or still open. Last year\'s closed projects and old requests without tasks stay out.' },
    ],
  },
  {
    version: '0.115.0', date: '2026-12-23', title: 'Old D-Map work shown correctly',
    items: [
      { for: ALL, title: '"Closed in old D-Map"', text: 'Projects, tasks and changes that were finished in the old D-Map without being sent to the requester now show "Closed in old D-Map". They no longer wait for the requester.' },
      { for: MGR, title: 'Send old work to the requester when needed', text: 'Old work approved but never shared is now done internally. If the requester needs it after all, untick "Internal work" in Edit task to send it.' },
    ],
  },
  {
    version: '0.114.3', date: '2026-12-23', title: 'Clearer bell',
    items: [
      { for: ALL, title: 'See the work at a glance in the bell', text: 'Each bell item shows the task name first, then the project with the IDs, what happened, the due date, the priority and who did it. Phone and computer alerts look the same.' },
    ],
  },
  {
    version: '0.114.2', date: '2026-12-23', title: 'Clearer alerts',
    items: [
      { for: ALL, title: 'See what work came in the alert', text: 'Phone and computer alerts now show the task or project name first, then what happened, the IDs, the due date, the priority and who did it.' },
    ],
  },
  {
    version: '0.114.0', date: '2026-12-23', title: 'D-Map as an app, with alerts on your phone and computer',
    items: [
      { for: ALL, title: 'Alerts even when D-Map is closed', text: 'Turn on alerts with the blue line at the top, or in Profile > Alerts & app. Everything that comes in your bell then also pops up on that phone or computer. A tap opens the right page.', link: '/profile#alerts' },
      { for: ALL, title: 'Install D-Map like an app', text: 'Chrome / Edge: browser menu > Install D-Map. iPhone: Safari > Share > Add to Home Screen (alerts on iPhone work from the installed app).', link: '/profile#alerts' },
    ],
  },
  {
    version: '0.113.0', date: '2026-12-23', title: 'Help tips on every page',
    items: [
      { for: ALL, title: 'Short tips on each page', text: 'The first time you open a page, a few short tips show its main parts. The ? button at the top shows them again any time. Profile > Help tips shows all of them again.' },
    ],
  },
  {
    version: '0.112.2', date: '2026-12-23', title: 'Cancel the right thing',
    items: [
      { for: MGR, title: 'Cancel a change or the whole task', text: 'Pressed "Cancel task" but only want to drop the change? The window has "Cancel only Change N". The change window says it cancels only the change, with a way to the whole-task cancel.' },
    ],
  },
  {
    version: '0.112.1', date: '2026-12-23', title: 'Clearer "Cancel task"',
    items: [
      { for: MGR, title: 'Know what "Cancel task" does', text: 'The Cancel task window now shows clearly that the whole task and its open change are cancelled. To drop only a change, use "Cancel this change".' },
    ],
  },
  {
    version: '0.112.0', date: '2026-12-23', title: 'Answer shared work in 7 working days',
    items: [
      { for: ['pmt'], title: 'Please answer within 7 working days', text: 'Work shared with you shows how many working days are left to approve it, ask for changes or put it on hold. After 7 working days D-Map is paused for you until you answer.' },
      { for: MGR, title: 'See and extend the requester\'s time', text: 'On a task waiting for the requester you see how many working days they have left. Use "Give extra days" (with a reason) when they need more time, for example during leave.' },
    ],
  },
  {
    version: '0.111.0', date: '2026-12-23', title: 'Changes raised by the manager',
    items: [
      { for: MGR, title: 'Raise a change yourself', text: 'On work that went to the requester, use "Raise a change". A new version opens and your team can start. The requester is asked to confirm it; if they say it is not needed after the work started, you decide to continue or cancel.' },
      { for: ['pmt'], title: 'Confirm changes the manager asks', text: 'When the creative manager asks for a change on your work, D-Map asks you whether it is really needed. Answer Yes or No (with a reason).' },
    ],
  },
  {
    version: '0.110.0', date: '2026-12-23', title: 'Difficulty for every change',
    items: [
      { for: MGR, title: 'Pick a difficulty when you assign', text: 'A task needs a difficulty before it can be given to someone. Each change now has its own difficulty too: pick it when you accept or assign the change. You can change it later with Edit change.' },
      { for: ['artist'], title: 'Difficulty of each change', text: 'The change page shows how difficult that change is.' },
    ],
  },
  {
    version: '0.109.0', date: '2026-12-23', title: 'Email log',
    items: [
      { for: ['admin'], title: 'See every email', text: 'Dashboard > Manage > Emails shows each email: to whom, about which project, task or change, and whether it went out. Filter, sort, download to Excel, open one to read it, or send a failed one again.' },
    ],
  },
  {
    version: '0.108.1', date: '2026-12-23', title: 'Everything open on the page',
    items: [
      { for: ALL, title: 'Sections open', text: 'Project, task and change pages now show every section open: details, files, comments, timeline. Close one with its arrow if you need more room.' },
    ],
  },
  {
    version: '0.108.0', date: '2026-12-22', title: 'Edit a task, internal work at approval',
    items: [
      { for: MGR, title: 'Edit task', text: 'Gave a wrong name, type or count, or is it internal work? Open the task and press "Edit task". Write why you change it. The artist gets a message. Unticking "Internal work" on a task done internally sends it to the requester.', link: '/my-work' },
      { for: MGR, title: 'Edit change', text: 'Open a change and press "Edit change" to correct what it asks.' },
      { for: MGR, title: 'Internal work at approval', text: 'When you press "Approve & send to requester", tick "Internal work" at the top if the requester does not need to check it. It is done at once: the requester sees it as "Done internally" and has nothing to check.' },
      { for: ['pmt'], title: '"Done internally"', text: 'Some tasks are finished inside the creative team, for example the backend of a website. They show "Done internally": there is nothing for you to check.' },
    ],
  },
  {
    version: '0.107.0', date: '2026-12-22', title: 'Managers correct project details',
    items: [
      { for: MGR, title: 'Edit details of a project', text: 'Did the requester give a wrong brand, type or date? Open the project and press "Edit details". Write why you change it: the requester gets a message with each change and your reason.', link: '/projects' },
      { for: ['pmt'], title: 'You are told when details change', text: 'If a manager corrects the details of your request, you get a message with what changed and why. It is also in the project Updates.' },
    ],
  },
  {
    version: '0.106.0', date: '2026-12-22', title: 'Internal work',
    items: [
      { for: ['pmt'], title: 'Easier type of work and project', text: 'On the request form each type now shows a short description under its name. You can also type to search. The description field tells you live how many words are still needed.', link: '/work-requests/new' },
      { for: MGR, title: 'Internal work', text: 'Tick "Internal work" when you add a task the requester does not need to check, for example the backend of a website. At review choose "Approve only (internal)" and the task is done. The requester gets the final work from the other task.', link: '/projects' },
      { for: MGR, title: 'Send it to the requester later', text: 'Changed your mind? Open the internal task and press "Send to requester". Their normal review starts.' },
    ],
  },
  {
    version: '0.105.0', date: '2026-12-22', title: 'Your pins on every list',
    items: [
      { for: ALL, title: 'Pinned tab', text: 'My work and Projects have a Pinned tab next to the others, with the number of your pins. Tap the pin on any row to add it or take it off.', link: '/my-work?kind=pinned' },
    ],
  },
  {
    version: '0.104.0', date: '2026-12-22', title: 'One calendar for every date',
    items: [
      { for: ALL, title: 'Pages update after you act', text: 'After pin, unpin or feedback the page shows the change at once, and stays where you were.' },
      { for: ALL, title: 'Same calendar everywhere', text: 'Every date now opens the same easy calendar as the go live date on the request form. Pick the month and year at the top, or tap Today. Clear removes a date that is not required.' },
    ],
  },
  {
    version: '0.103.0', date: '2026-12-22', title: 'Away button and feedback for old work',
    items: [
      { for: ['pmt'], title: 'Tell us why', text: 'If you give 1 or 2 stars, please add a short comment so the team can improve. From 3 stars the comment is optional.', link: '/feedback' },
      { for: ['manager'], title: 'Away for a few hours?', text: 'Tap Away on Home, choose your Creative Lead(s) and until when. They can accept, assign and approve for you, and send work to another vertical. Tap I am back when you return. When you are on leave in D-Map, your Creative Leads cover by themselves.', link: '/' },
      { for: ['manager'], title: 'See what was done for you', text: 'Home shows what your Creative Lead did for you in the last 7 days. Every step says who did it and for whom.', link: '/' },
      { for: MGR, title: 'Ask feedback for old work', text: 'Projects from the old D-Map were never asked for feedback. Open the project and tap Ask for feedback, or ask many at once on the Dashboard > Client feedback.', link: '/admin/feedback' },
      { for: MGR, title: 'More step times for old work', text: 'Old projects now show more step times taken from the old D-Map. Where no time exists, the tables say Not found.', link: '/admin/projectsdetails' },
    ],
  },
  {
    version: '0.102.0', date: '2026-12-21', title: 'Quick feedback on every output',
    items: [
      { for: ['pmt'], title: 'How happy are you with the output?', text: 'After you approve a task or change, give 1 to 5 stars and a comment if you like. When the whole project is complete, D-Map asks about quality, timeline and communication.', link: '/feedback' },
      { for: ['pmt'], title: 'Busy? Choose Later', text: 'You can choose Later 3 times for each feedback, and it comes back the next day. After that you must give the feedback.' },
      { for: ['pmt'], title: 'Home shows only your work', text: 'Tasks and changes to approve on Home are now only from your own projects, and from colleagues you cover.', link: '/' },
      { for: MGR, title: 'Feedback per task and change', text: 'The Client feedback list on the Dashboard now also has the stars for each approved task or change.', link: '/admin/feedback' },
    ],
  },
  {
    version: '0.101.0', date: '2026-12-21', title: 'Clear dates, scheduled requests, brief received',
    items: [
      { for: ['pmt'], title: 'Two simple date questions', text: 'The request form now asks how urgent your request is and when you want to go live. The timeline you see there is tentative. The creative manager decides the final deadline, and you see it on the project page.', link: '/work-requests/new' },
      { for: ['pmt'], title: 'Send a request on a later day', text: 'Choose "On a later day" at the end of the form. D-Map sends the request that morning. Until then only you see it, and you can edit it, cancel it or send it now.', link: '/work-requests?view=scheduled' },
      { for: ['pmt'], title: 'Only my projects', text: 'On the Projects page choose "Only my projects" to see only your own projects, tasks and changes.', link: '/projects?owner=me' },
      { for: ['pmt'], title: 'Add files later', text: 'You do not need every file when you send the request. Add more at any time on the project page.' },
      { for: ['manager', 'artist'], title: 'Did you receive the brief?', text: 'D-Map asks when you accept a project or a task. You can also tick it later on the project, task or change page.', link: '/projects' },
      { for: ['artist'], title: 'Scenes and voice overs', text: 'When you send a video, you can add the number of scenes and voice overs.' },
      { for: ALL, title: 'Final deadline and complexity', text: 'A project shows the latest deadline of its tasks and changes as its final deadline. The details of a task or change now show its complexity.', link: '/projects' },
      { for: MGR, title: 'New columns on the Dashboard', text: 'The tables now have the final deadline, the go live date, brief received, scenes and voice overs.', link: '/admin/projectsdetails' },
    ],
  },
  {
    version: '0.100.0', date: '2026-12-21', title: 'Who asked, who did it, how many pages',
    items: [
      { for: MGR, title: 'Four breakdown tables', text: 'The Dashboard overview now counts projects, tasks, changes and pages by vertical, creative user, requester and client division. Filter and sort all tables together or one at a time.', link: '/admin/overview' },
      { for: MGR, title: 'Download the report', text: 'Each table, or all four, downloads as Excel with your filters and the work behind the numbers.', link: '/admin/overview' },
      { for: MGR, title: 'All feedback in one place', text: 'The new Feedback menu has what clients, managers and creative users said, and you can filter it by vertical.', link: '/admin/feedback' },
      { for: MGR, title: 'Weekly report on one page', text: 'Client work, initiatives, highlight & notes and history are now tabs of one page. Power BI and Main report are gone from the menu.', link: '/admin/reports' },
    ],
  },
  {
    version: '0.99.0', date: '2026-12-21', title: 'The output comes first',
    items: [
      { for: MGR.concat('pmt'), title: 'See the output, then decide', text: 'A task or change now opens with its output at the top: the link, the files and the note. The buttons to approve or ask for changes are right under it.', link: '/projects' },
      { for: ALL, title: 'Links are with the files', text: 'A link given with the work now shows in Files and in the Output tab of the project, next to the files. Long links no longer run out of the screen.', link: '/projects' },
    ],
  },
  {
    version: '0.97.1', date: '2026-12-21', title: 'My Team: clear what you can open',
    items: [
      { for: ALL, title: 'Better on your phone', text: 'My Team shows each person and project as a clean card you can sort. The tabs and filters of Projects and My work now fit on a small screen.', link: '/team' },
      { for: ALL, title: '"With" is short now', text: 'When a project is with many people you see the first name and "+3". Point at it to read all names, or click it for the full list with roles.', link: '/projects' },
      { for: ['artist'], title: 'Team projects without errors', text: 'My Team still shows every project of your team. The ones with no task of yours now say "No task of yours" instead of opening an error page.', link: '/team?view=projects' },
    ],
  },
  {
    version: '0.97.0', date: '2026-12-21', title: 'Counts on every tab',
    items: [
      { for: MGR.concat('artist'), title: 'My work has the same tabs as Projects', text: 'All, Tasks and Changes now show their count on the tab. Switch between Open and Done next to the search.', link: '/my-work' },
      { for: ALL, title: 'Projects: all counts at once', text: 'The Projects, Tasks and Changes tabs show their counts as soon as the page opens, and follow your search and filters.', link: '/projects' },
    ],
  },
  {
    version: '0.96.0', date: '2026-12-21', title: 'Mail switch off = no email',
    items: [
      { for: ['admin'], title: 'Mail off means no email, ever', text: 'While email sending is switched off, the bell still shows every update, but no email is kept waiting. Nothing goes out later when the mail sender starts or email is switched on again.' },
    ],
  },
  {
    version: '0.95.0', date: '2026-12-18', title: 'Tasks of your vertical',
    items: [
      { for: MGR, title: 'Your vertical, cancelled tasks too', text: 'The Dashboard now counts every task of your vertical (by the person who did it), also cancelled ones, in "Status at a glance", the Tasks page and the Excel.' },
    ],
  },
  {
    version: '0.94.0', date: '2026-12-18', title: 'Task manager of the artist',
    items: [
      { for: MGR, title: 'Task manager = the manager of the artist', text: 'In the Dashboard Tasks and Changes pages, "Task manager" now shows the manager of the person who did the work, with their vertical. Where a vertical has several managers, the senior one is shown.' },
    ],
  },
  {
    version: '0.93.0', date: '2026-12-18', title: 'Artist on cancelled work',
    items: [
      { for: MGR, title: 'Artist on cancelled work in the Dashboard', text: 'The Dashboard Tasks and Changes pages now show the artist and their vertical also for cancelled work, and the artist you set with "Correct data".' },
    ],
  },
  {
    version: '0.92.0', date: '2026-12-18', title: 'Artist shown after a correction',
    items: [
      { for: ['admin'], title: 'Corrected artist shows on the page', text: 'When you change the artist with "Correct data", the task and change pages now show that person, also on finished or cancelled work ("(done)" or "(stopped)").' },
    ],
  },
  {
    version: '0.91.0', date: '2026-12-18', title: 'Status at a glance',
    items: [
      { for: MGR, title: 'Tasks and changes counted apart', text: 'In "Status at a glance" the Tasks column now shows only the tasks themselves. A task\'s changes are counted only in the Changes column, the same as the Tasks and Changes pages.' },
    ],
  },
  {
    version: '0.90.0', date: '2026-12-18', title: 'Old work in the Dashboard',
    items: [
      { for: MGR, title: 'Old D-Map steps in the Dashboard', text: 'Old projects, tasks and changes now show when they were accepted, sent, approved and shared, their TATs, start dates, change counts and reminders, taken from the old D-Map history.' },
    ],
  },
  {
    version: '0.89.0', date: '2026-12-18', title: 'Lists load as you scroll',
    items: [
      { for: ALL, title: 'No more Next button', text: 'Lists now load the next items by themselves when you scroll down, on the computer and on the phone. At the end you see "All shown".' },
    ],
  },
  {
    version: '0.88.0', date: '2026-12-18', title: 'Correct everything',
    items: [
      { for: ['admin'], title: 'Correct data: names, types and people', text: '"Correct data" now also fixes names, descriptions, task type, type of work, vertical, requester, project manager, task manager and the artist, also on finished or cancelled work. Every change keeps your name, the reason and the old and new values.' },
    ],
  },
  {
    version: '0.87.0', date: '2026-12-18', title: 'Dashboard address',
    items: [
      { for: ['manager', 'artist', 'admin'], title: 'Cleaner Dashboard address', text: 'The Dashboard pages now open at …/admin/overview, …/admin/taskdetails and so on. Old bookmarks still work and move to the new address.', link: '/admin' },
    ],
  },
  {
    version: '0.86.0', date: '2026-12-18', title: 'Correct data',
    items: [
      { for: ['admin'], title: 'Correct data', text: 'On any project, task or change page, "Correct data" lets you fix the status, dates and work pages, also of finished or old work. Write the reason: your name, the time and the old and new values are kept in the log and on the timeline.' },
    ],
  },
  {
    version: '0.85.0', date: '2026-12-18', title: 'Old and new data',
    items: [
      { for: ALL, title: 'Old D-Map tag', text: 'Projects, tasks and changes brought over from the old D-Map show a grey "Old D-Map" tag. Their older history may be incomplete.' },
      { for: MGR, title: 'Data source in the Dashboard', text: 'Dashboard tables and their Excel have a "Data source" column: Old D-Map or New D-Map. Filter on it to see only one.' },
      { for: ['admin'], title: 'Old data cleaned up', text: 'Old completed projects are fully closed with their dates filled in, and no old task starts after it ends. Each change is listed in the migration report.' },
    ],
  },
  {
    version: '0.84.0', date: '2026-12-17', title: 'Light and dark mode',
    items: [
      { for: ALL, title: 'Light and dark mode', text: 'Pick light or dark with the theme icon. The app and the Dashboard follow the same choice.' },
    ],
  },
  {
    version: '0.83.0', date: '2026-12-17', title: 'Clearer pages',
    items: [
      { for: ALL, title: 'Home, My work, Projects', text: 'Home shows what needs your attention. "Projects" finds any project, task or change, with its status and who has it. The old Tasks page is now the Tasks tab in Projects.', link: '/projects' },
      { for: ['manager', 'artist', 'admin'], title: 'My work', text: 'Only the tasks and changes given to you: Open and Done (last 90 days, search for older).', link: '/my-work' },
      { for: ['manager', 'admin'], title: 'Requests tabs', text: 'Requests now has Acceptance pending, Accepted, All and Pinned. Filters show only on All.', link: '/work-requests' },
      { for: ['pmt'], title: 'My requests', text: 'Your projects, by Acceptance pending, Accepted, All and Pinned.', link: '/work-requests' },
      { for: ALL, title: 'Icons for project, task and change', text: 'A folder is a project, a tick box is a task, arrows are a change. The same everywhere.' },
      { for: ALL, title: 'My team as tables', text: 'Members and team projects are tables you can sort. Click a number at the top to show only those people.', link: '/team' },
    ],
  },
  {
    version: '0.82.0', date: '2026-12-17', title: 'Who has it, versions, on hold',
    items: [
      { for: ALL, title: 'See who has it', text: 'Next to the status you see who has the work now, for example "With: Priya (Manager)". When it is your turn it says "Your turn".' },
      { for: ALL, title: 'Versions of a task', text: 'On the project page each task shows V1, V2 and so on, each with its own status.' },
      { for: ['pmt'], title: 'On hold by you', text: 'Work you put on hold is in the "On hold by you" box on My work. Open it and press "Start again" when it can go on.', link: '/' },
      { for: ALL, title: 'Deadline on hold', text: 'A task on hold shows its last deadline when the current round has none.' },
      { for: MGR, title: 'Filters and faster accept', text: 'Filter requests and tasks by vertical and manager. When a project is moved to your team, the type of work is filled in for you.' },
      { for: ['artist'], title: 'Your Dashboard', text: 'The Dashboard shows your own tasks and changes.' },
      { for: ['admin'], title: 'Data check and status table', text: 'New page "Data check" lists old or broken rows to fix. The Overview status table now has a row each for projects, tasks and changes; Month and FY follow the end date.' },
    ],
  },
  {
    version: '0.81.0', date: '2026-12-17', title: 'Dashboard tables as agreed',
    items: [
      { for: ['admin'], title: 'Projects, tasks and changes tables', text: 'Accepted by, project manager, task manager, creative user and their verticals, real start and end dates, the client\'s response time and video in seconds now follow the agreed table format.' },
    ],
  },
  {
    version: '0.80.0', date: '2026-12-17', title: 'Clean types after a move, status table',
    items: [
      { for: MGR, title: 'Project from another vertical', text: 'When a project is moved to your team, choose its type of work and project type when you accept it. You become its project manager.' },
      { for: MGR, title: 'Status at a glance', text: 'The Dashboard Overview starts with a table: each status, with the number of projects, tasks and changes.' },
    ],
  },
  {
    version: '0.79.1', date: '2026-12-17', title: 'Uploads: 100 MB and Cancel',
    items: [
      { for: ALL, title: 'Files up to 100 MB', text: 'A file over 100 MB is refused as soon as you choose it, with a message.' },
      { for: ALL, title: 'Cancel an upload', text: 'While files load, each one has a "Cancel" button, and "Cancel all" when there are more.' },
      { for: ['manager', 'artist', 'admin'], title: 'No "Say no" on a task', text: 'If a task should go to someone else, the manager uses "Give to someone else". If it is not needed, "Cancel task".' },
    ],
  },
  {
    version: '0.79.0', date: '2026-12-17', title: 'One status everywhere',
    items: [
      { for: ALL, title: 'The same 9 statuses everywhere', text: 'Projects, tasks and changes show: Acceptance pending, More details needed, Accepted, Upcoming, In progress, Under review, Completed, Cancelled or On hold.' },
      { for: ALL, title: 'Your turn and Overdue', text: 'Next to the status: "Your turn" when the next step is yours, and "Overdue" when the deadline has passed. Filter your lists by both.' },
      { for: ALL, title: 'Change status on the task', text: 'The task page shows what happened to its latest change: on hold, cancelled, done and so on. A change on a held task shows "On hold".' },
      { for: ALL, title: 'Uploads: size and Cancel', text: 'Each file can be up to 100 MB. While it loads you see its size and how much is sent, and you can cancel it.' },
      { for: MGR, title: 'Turn a request down', text: 'On a new request, press "Cancel request" and write why. The "Do not accept" button is gone.' },
      { for: ['admin'], title: 'Status, Waiting on and Overdue in the Dashboard', text: 'Every work table and every Excel file has the columns Status, Waiting on, Overdue and Days overdue, ready for pivots.' },
    ],
  },
  {
    version: '0.78.0', date: '2026-12-17', title: 'Clear your bell, save a draft, see every log',
    items: [
      { for: ALL, title: 'Clear your notifications', text: 'Press "Clear all" in the bell to empty it, or the x to remove one.' },
      { for: ALL, title: 'The page keeps itself up to date', text: 'When someone does a step on the project you have open, the page shows it without a reload.' },
      { for: ALL, title: 'Better comments', text: 'Add a file to a comment and correct your own comment.' },
      { for: MGR, title: 'Share a file with the requester', text: 'In the Files box, press "Share with requester". You can also stop sharing it.' },
      { for: MGR, title: 'Someone left?', text: 'When the admin switches a person off, you get one message with their open tasks.' },
      { for: ['admin'], title: 'Users and roles', text: 'Dashboard, Manage: add people, give or remove a role, send a password link.' },
      { for: ['admin'], title: 'Logs', text: 'Dashboard, Manage: who did what and when, sign-ins, refused actions, emails and daily jobs.' },
      { for: ['admin'], title: 'Edit from the Dashboard', text: 'Change the name, text, difficulty and deadline of a task or change, and the details of a request. Upload leaves from a file.' },
    ],
  },
  {
    version: '0.77.0', date: '2026-12-16', title: 'D-Map V03: simpler and clearer',
    items: [
      { for: ['pmt'], title: 'Easier request form', text: 'Simple questions. The calendar shows only the days you can choose: no weekends, no holidays.', link: '/work-requests/new' },
      { for: ['pmt'], title: 'Ask for a change', text: 'You do not give a deadline for a change. Your delivery date moves and D-Map tells you the new one. You can cancel a change until the team starts on it.' },
      { for: ['pmt'], title: 'Your manager can start a project for you', text: 'If you call or write to the creative manager, they can start the project. You see every step and you give the final approval.' },
      { for: ['pmt'], title: 'Raw files on My work', text: 'When the team sends you a raw file, you see it on My work until you press "I have it".', link: '/' },
      { for: MGR, title: 'Person and deadline, always', text: 'When you give a task or a change, choose the person and the deadline in one window. D-Map tells you if the person is on leave or has too much work, and shows a better choice.' },
      { for: MGR, title: 'Start a project for a requester', text: 'Press "New project", search the person, or add them if they are new. The project is accepted at once.', link: '/work-requests/new' },
      { for: MGR, title: 'Change a deadline', text: 'You can move a deadline at any time. Write the reason. The first deadline stays visible.' },
      { for: MGR, title: 'Check the numbers', text: 'Before you approve, check the number of pages. You can correct it: D-Map keeps both numbers.' },
      { for: MGR, title: 'Nobody is doing this task', text: 'When someone says no to a task, you get a red box and a window, so you can give it to someone else.' },
      { for: ['artist'], title: 'Send work with a file or a link', text: 'You need at least one file or one link to send your work. You see the upload while it runs. If the manager corrects a number, D-Map tells you.' },
      { for: ['pmt', 'manager', 'artist'], title: 'Old versions are read only', text: 'The buttons are only on the latest version. On an old version, one click takes you to the latest.' },
      { for: ALL, title: 'The bell tells you everything', text: 'You see every step of your work in the bell. Emails come only for the important steps.' },
      { for: ['admin'], title: 'Dashboard: tasks and changes by status', text: 'New cards for tasks and changes. Click a status to see the list. The Excel download works again.' },
      { for: ['admin'], title: 'New role: Creative Head', text: 'A Creative Head can do the work of a manager in every vertical. Give the role on the user page.' },
    ],
  },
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
