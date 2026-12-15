# PLAN-100: Open / close arrows on the sections of the project, task and change pages

Status: ✅ DONE v0.68.0 (2026-12-15). Component `frontend/components/section.js`; project / task / change pages; comments peek. No patch.

## What the user asked
"jo projects hai tasks hai changes hai udhr hamne sections banaye hai usko arrow do side me open close karne ke liye.
manager ko chahiye hota hai task assign karna and approve karke aage bhejna, baki details open karke dekh sakta hai and close bhi
kar sakta taki space zyada na le and fast scroll kar sake. same PMT ka bhi. sare close rakhna, sirf open rahega tasks, changes,
output and updates wala."

## Plan
1. Every section card (card-head) on these pages gets an arrow on the right side of its head; click the head or the arrow = open / close
   (smooth, keyboard: Enter / Space, aria-expanded).
   - Project page: Where is my project (tracker), Details, progress, Files, Feedback, Timeline, Comments, ...
   - Task page and change page: details, dates, deliveries, files, comments, steps / timeline, chain list ...
2. **Default: all closed**, except the work area: the tabs **Tasks, Changes, Output, Updates** stay open. The action bar
   (accept / assign / approve buttons) is never hidden.
3. A closed card still shows its head with a short hint (e.g. "Files · 4", "Comments · 2 new") so nothing is missed; a red dot when
   something new / needs action is inside.
4. Remember each person's choice per section (browser storage), so a manager who opens Files keeps it open next time.
   "Open all / Close all" link at the top.
5. Same for managers, Creative Leads and PMT (and artists). Works at 1366 and 390 (phone: one tap on the head).
6. Frontend only, no DB change. Chrome check 1366 + 390 for PMT, manager, artist; docs.

## Decided by the user (2026-12-14)
- Tracker ("Where is my project"): **open for the PMT, closed for managers / leads / artists**.
- Main goal: "easy to use for everyone, zyada scroll na karna pade kisi ko bhi". So, while building:
  - the tracker for the PMT in its compact form (one thin row of 5 steps, details only on open);
  - the work area (Tasks / Changes / Output / Updates) as high on the page as possible, right under the action bar;
  - closed cards = one thin line each (title + hint + arrow), two per row on wide screens where it fits;
  - on phones the work area comes first, then the closed cards;
  - check the page height before / after (PMT, manager, artist at 1366 + 390) and aim for no scroll to reach the work.
