# PLAN-99: Manager handover screen for the admin

Status: ✅ DONE v0.71.0 (2026-12-15). No DB change, no patch.

## Built
- Page `frontend/admin/handover.html` (Dashboard > Setup > Handover, Super Admin only); served via legacyAdmin PAGES.
- Backend `services/admin/handover.service.js`: `overview`, `preview`, `run` (+ `movedList` mail text, `tellRequesters` PMT mails); division scope: tasks / changes by the task's team.
- Not built: a prompt when the admin makes someone inactive (there is no Users screen in the Dashboard yet; people are made inactive elsewhere). The "Needs a handover" list shows them instead.
- The new person must already have a D-Map login with that team (any role); a brand-new person is added first.
- Tests: 9 API tests.

## What the user asked
"mera manager change hua aur usko inactive kiya, dusra manager aayega usko project dikhenge? ... han vaisa karte hai, admin karega,
list me add kardo taki admin vo bhi kar sakega."

## Today (v0.67.0)
- Access is per division: a new MANAGER (or CREATIVE_LEAD) grant on the division = sees every project of that team and can do everything.
- But the old manager's name stays on accepted projects (`work_request_managers`) and tasks (`tasks.responsible_manager_id`):
  mails and "waiting for me" keep going to the old (inactive) manager, not the new one.
- Handover exists in the backend only (`services/admin/handover.service.js`, `/admin/handovers` draft / get / complete / cancel,
  docs/ADMIN_API.md). No screen in the Dashboard.

## Plan
1. Dashboard > Users: when the admin makes a manager / Creative Lead inactive and they still have open work, ask
   "Give their work to:" (pick an active manager / lead of the same team). Shows the list first: open projects, tasks, changes.
2. Also a page Dashboard > Setup > **Handover**: pick old person + new person (+ team), see the list, Confirm; past handovers listed.
3. On confirm: every open item moves to the new person (existing handover complete: status_history + logs), optional "remove the old
   person's grant on this team", new person gets one mail with the list, the PMTs of moved projects get a short mail (to confirm).
4. The new person must already have a manager / lead grant on that team (otherwise the page offers to give it first).
5. Admin only (`handover.manage`). Tests, Chrome 1366 + 390, docs.
