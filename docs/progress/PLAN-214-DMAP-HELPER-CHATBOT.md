# PLAN-214: The D-Map helper (chat bot)

Written for: the D-Map team (developers and the people who test D-Map).

## Request (user, 2026-12-29)
- "Mujhe ek chatbot dalna hai jo help kar sake sab ko. Log kuch bhi puche answer aana chahiye: uske task, uska team, uske projects, konsa best project. Itna smart ki easy ho logo ko use karne ke liye."
- "D-Map ke right side corner par ho, aur jab entry kare to ek mast sa animation ke sath logo ko dikhe ke main hoon aapke paas help karne. Pehle welcome karega user ke name se aur bataye aaj ka kaam ye hai karna, ya overdue."
- "Icon thoda acha banana chatbot ka."
- Decisions:
  - Rule-based only. There is no AI, no cost and no new package, and no data leaves D-Map.
  - Shown to everyone signed in.
  - The greeting with animation appears on the first sign-in of the day.
  - "Best project" = all 4 parts, 25% each: on time, few changes, most work, fast requester approval.

## Update (user 2026-12-29, same version)
- "Creative user ko uske hisab se, creative lead / manager ko unke hisab se, PMT ko unke hisab se": a welcome card, numbers and quick buttons per role.
  - **Creative team:** Overdue, Due today, To start, Sent back to fix. Buttons: Today's work, To start, Sent back to fix, Overdue, Due soon, My projects, My done work, How do I…, Report an issue.
  - **Manager / Creative Lead / Creative Head / admin:** New requests, To review, Not assigned, Team overdue. Buttons: Requests to accept, Work to review, Not assigned yet, Team overdue, My team, Who is on leave, Best projects, My own tasks, How do I…, Report an issue.
  - **Requester (PMT):** To approve, Open projects, Overdue projects, Need details. Buttons: To approve, My projects, Overdue projects, Need more details, Project status, How do I…, Report an issue.
  - A question meant for another role gets "That is for managers and creative leads" with the person's own buttons, and no data.
- "English me rahega chatbot": every text, example and placeholder is in English. Hinglish words are still understood when typed.
- "Kuch bhi puche to uske hisab se answer": the helper also answers:
  - my manager, my profile / role, who to contact (opens Help required), next holidays, notifications, pinned, what's new, my done work this month
  - "status of <name>" (search)
  - small typing mistakes ("ovredue" → overdue, shown as "I think you mean …")
- "Permission based bot chahiye": the person's permissions are read like `/auth/me` (with Creative Lead cover and "a task to do" added).
  - Each button, number, how-to topic and question type shows only with its permission:
    - requests: work_request.accept / task.create
    - not assigned, team, leave, best: task.assign
    - to start: task.start
    - sent back: task.submit
    - need details: work_request.create
    - approve: review.*_decide
    - new request steps: work_request.create / accept
    - hold: task.hold
    - reports: dashboard.view
    - search: search.global
    - Away: manager of a vertical
  - Otherwise the answer is "You do not have access to that in D-Map" or "… is not part of your access", with the buttons the person may use.

## What the person sees
- **Bottom right corner, on every page:** a round purple button with a drawn bot face. The eyes blink, the antenna light glows and the button floats gently, with a soft pulse ring. A red number shows overdue + due today.
  - On a phone, the button sits above the bottom menu (and above the "+" button).
  - With "reduce motion" switched on in the device settings, there is no animation.
- **First sign-in of the day:**
  - The bot waves and a bubble appears: "Good morning, Harsh! 👋 I'm here to help you. Today: 3 items are waiting for you (1 overdue, 2 due today). Tap me for more help."
  - It waits until first-time pop-ups (help tips, What's new) are closed.
  - It hides after 15 seconds, and it shows once a day per person per browser.
- **Panel ("D-Map Helper"):**
  - Welcome by name, today's line, and 4 numbers you can tap: Overdue, Due today, Next 2 days, Waiting.
  - The top 4 items waiting for you, each opening the task.
  - Quick buttons: Today's work, Overdue, Due soon, My projects, Best projects, Waiting for my approval (managers / requesters), My team, Who is on leave, How do I…, Report an issue.
- **Type any question:** in simple English or Hinglish. Examples:
  - "aaj ka kaam", "overdue", "kal kya due hai", "meri team", "kaun chutti par hai", "mere projects", "best projects"
  - "WR-2026-000123 kahan hai", "TSK-LEG-4029"
  - "how to submit", "dmap nahi chal raha"
- **Answers:** a short text, cards (task / project / person; tap to open the page), and a "Take me there" button. "Report an issue" opens the report window.
- **Phone:** the panel opens full screen. On a computer, it is a 400 px window above the button. Esc closes it.

## What it understands (server, `backend/src/services/assistant.service.js`)
| Intent | Words (examples) | Answer from |
|---|---|---|
| today | today, aaj, kaam, work, task, abhi | the Home "Waiting for you" list (`/tasks?turn=mine`), overdue first, then due today, then the soonest deadline; + new requests waiting (managers) |
| overdue | overdue, late, delay, der ho | my overdue tasks; managers / requesters also every overdue task they can see |
| soon | due soon, kal, tomorrow, this week, upcoming | my tasks due in the next 7 days |
| approvals | approve, review, pending | work in Manager / Requester review waiting for me + requests to accept |
| team | team, free, busy, workload, kaun | My Team numbers per division; who is overloaded / free (no email, no phone) |
| leave | leave, chutti, holiday, wfh, away | people of my team away or on WFH / short hours today, with the backup |
| projects | project(s), request(s) | open projects I am in (requester, task, project manager) |
| best | best, top projects | see below |
| code | WR-…, TSK-…, CR-… | where that project / task is, with its open tasks; "could not find" when the person cannot open it |
| how | how, kaise, steps | fixed answers with the real button names (Start work, Send work to the manager, Choose person and deadline, Ask for changes, Put on hold / Start again, Away, Change password …) |
| issue | issue, bug, error, problem, nahi chal raha | "Report an issue" button |
| search | anything else | task / project name search; else "Sorry, I did not get that" + quick buttons |

## Best projects
Candidates are projects the person can see that have tasks completed in the last 90 days. Each project gets 4 parts, each from 0 to 1, compared with the other candidates:
1. **On time:** completed tasks with a deadline that were completed on or before it (the same rule as the Dashboard "on time %").
2. **Few changes:** the average number of change rounds per completed task. Lower is better.
3. **Most work:** the sum of the work count (quantity) of the completed tasks. Higher is better.
4. **Fast approval by the requester:** the average time from the manager approval to the requester approval of the same submission. Lower is better.

The score is 25 × (sum of the 4 parts), so it runs from 0 to 100.
- A project with no data for a part gets 0.5 for that part.
- The top 5 are shown, each with the reasons (for example "92% on time · No changes · Work count 40 · Requester approved in 1 day").

## Safety and logs
- **Read only:** nothing is created or changed. A test checks that no task or project row changes.
- **Same visibility as the lists:**
  - Artists see only their tasks.
  - A requester never sees artist names. The test checks every requester answer.
  - Another division's project = "could not find".
- **Logged:** every hello and every question is logged as `DATA.REPORT_VIEWED`, resource `assistant`, with the intent and the question (first 200 characters).
- **Abuse:** the normal API rate limit applies. Questions are 1-300 characters.
- **No database change:** no new table, no new event code, so no patch is needed. The migration data is not touched.

## Files
- **New:**
  - `backend/src/services/assistant.service.js`
  - `backend/src/routes/assistant.routes.js` (mounted in `routes/index.js`)
  - `frontend/components/assistant.js`
- **Changed:**
  - `frontend/components/shell.js` (mounts the helper)
  - `frontend/assets/css/app.css` (`bot-*` styles; toasts and the upload panel move up so they do not cover the button)
- **Tests:** `tests/integration/api.test.js`, the item 214 block.
- **Docs:** API.md, RBAC.md, AUDIT_LOGGING.md, CHANGELOG, STATUS, What's new 0.150.0.

## Not in this version
- The helper is in D-Map only, not on the Dashboard (`/admin`) pages.
- It does not remember the chat after a page reload. Nothing is stored apart from the "hello shown today" mark in the browser.
- It does not do actions (approve, assign …). It opens the page where the person presses the button.
