# D-Map workflow by role

Version 0.80.0, 17 Dec 2026. One chart per role, followed by its edge cases. The charts show what each person can press and what happens next. The server checks every step again.

**Roles**
| Short | Role | In D-Map |
|---|---|---|
| Requester | Project requester (PMT) | Raises projects, checks the work, asks for changes |
| CM | Creative Manager | Runs a vertical: accepts projects, makes tasks, gives them to people, checks work |
| CL | Creative Lead | Same rights as the CM, in their own vertical |
| CH | Creative Head | Same rights as the CM, in **every** vertical |
| CU | Creative User (artist) | Does the task given to them |
| Admin | Admin | Sees everything, runs the setup; does not act on work |

**The 9 statuses** (the same on every page, in the Dashboard and in Excel)

| Status | Project | Task | Change |
|---|---|---|---|
| Acceptance pending | Sent, waiting for a manager | Given to someone, not accepted yet (or no one chosen) | Asked, the manager has not accepted it |
| More details needed | Sent back to the requester | – | – |
| Accepted | Manager accepted it | The person accepted it | Manager accepted it |
| Upcoming | Every open task starts later | Accepted, start date is in the future | Same as the task |
| In progress | Work going on | Work going on, or being fixed | Same as the task |
| Under review | Every open task is being checked | Manager or requester is checking | Same as the task |
| Completed | Every task approved | Requester approved it | Approved, or an older change |
| Cancelled | Cancelled or not accepted | Cancelled | Cancelled, or its task cancelled |
| On hold | On hold, or every open task is on hold | On hold (by the team or the requester) | Its task is on hold |

**Second status (0.82.0):** "Your turn" is shown to whoever must act next, also to the person who put the work on hold ("Your turn (on hold)": only they can start it again). Everyone else, the Admin included, sees **"With: name (role)"**, for example "With: Ravi (Artist)", "With: Priya (Manager)", "With: Asha (Requester, on hold)". The requester reads "Creative team (Creative)" instead of an artist's name. "Overdue" appears when the deadline has passed (never for completed, cancelled or on-hold work).

**Upcoming:** a task or a change accepted by the artist with a start date after today. A change uses its own start date.
**Versions:** a task shows V1, V2 ... each with its own status (V1 = the first work, V2 = change 1). The Dashboard Tasks page names its column "Task status (V1)".
**Deadline on hold:** when the round on hold has no deadline (for example after a cancelled change), the last deadline that was set is shown as "Last deadline". If none was ever set, nothing is shown.
**Month / FY in the Dashboard and Excel:** tasks by the task end date (V1), changes by the change end date, projects by the project end date. No end date yet: 00.

---

## Pages (0.83.0)
- **Home**: what needs my attention (managers: their whole vertical). **My work**: only what is given to me (Open / Done).
- **Requests** (requester: **My requests**): Acceptance pending · Accepted · All · Pinned. **Projects**: find any project / task / change (tabs), with Status and With.
- Icons: folder = project, tick box = task, arrows = change.

## 1. Requester (PMT)

```mermaid
flowchart TD
  A([New project]) --> B["Fill the form: type of work, project type, brief, files up to 100 MB, due date"]
  B --> C{{"Acceptance pending"}}
  C -->|Manager sends it back| D{{"More details needed"}}
  D -->|Edit and Send again| C
  D -->|Cancel request| X{{Cancelled}}
  C -->|Cancel request| X
  C -->|Manager moves it to a sister vertical| C2["Still Acceptance pending, now with the other team.<br/>You get a bell + email"]
  C2 --> E
  C -->|Manager accepts| E{{Accepted}}
  E --> F{{"In progress<br/>(tasks being done)"}}
  F --> G{{"Under review: your turn"}}
  G -->|Approve| H{{"Completed (task)"}}
  G -->|Ask for changes + reason, files| I{{"Change: Acceptance pending"}}
  G -->|Put on hold| J{{"On hold (your hold)"}}
  J -->|Start again| G
  I -->|Cancel this change, before the artist starts| G
  I -->|Manager accepts and gives it| F
  H -->|Ask for changes after approving| I
  H -->|Put on hold| J2{{"On hold (your hold)"}}
  J2 -->|Start again| H
  H --> K{{"All tasks approved: project Completed"}}
  H -.-> N["Stars for this output<br/>(Later: 3 times)"]
  K --> L["Give project feedback<br/>(Later: 3 times)"]
  J -.-> M["Home: 'On hold by you' box lists it.<br/>Open it, press Start again"]
  J2 -.-> M
```

**Edge cases for the requester**
- Only the person who raised the project, or their leave backup, can edit it, and only until a manager accepts it.
- Drafts are no longer offered. An old draft is visible only to its writer.
- A change can be cancelled only until the artist starts it. After that the message reads: "The artist has started this change. Talk to the creative manager."
- On an old migrated task whose earlier work is not in D-Map, the change cannot be cancelled. The manager cancels the task instead.
- Work the requester put on hold is not in "Waiting for you" (no clutter). It is in the Home box "On hold by you", and shows "Your turn (on hold)" in lists.
- The project page card "Where is my project" shows the status in the same 9 words and who has it now ("With: ...").
- The requester can resume only their own hold. A hold set by the creative team is resumed by the team ("NOT_YOUR_HOLD").
- If the whole project is on hold, the manager has to resume it first.
- The requester never sees artist names or internal notes, only the manager.
- A file over 100 MB is refused as soon as it is chosen. Each upload has a Cancel button.
- If someone else changed the same record, the requester sees "Reload and try again" and nothing is saved twice.

---

## 2. Creative Manager (CM)

### 2a. A new project arrives

```mermaid
flowchart TD
  A{{"Project: Acceptance pending<br/>Your turn"}} --> B{What do you do?}
  B -->|Accept request| C{{Accepted}}
  B -->|Send back for details + reason| D{{"More details needed<br/>(requester's turn)"}}
  B -->|"Send to sister vertical<br/>(wrong team)"| E["Pick a manager of another vertical + note"]
  E --> F{{"Acceptance pending with the new team"}}
  F --> G["New manager presses Accept request:<br/>must choose Type of work + Project type of their team"]
  G --> C2{{"Accepted. The new manager is the project manager"}}
  B -->|Cancel request + reason| X{{Cancelled}}
  C --> H["Add task"]
```

### 2b. Tasks: give, check, approve

```mermaid
flowchart TD
  A["Add task"] --> B{Who does it?}
  B -->|"Self: own team<br/>(task type of own team)"| C["Choose person + deadline, or leave Unassigned"]
  B -->|"Others: sister vertical"| S["Choose their manager + expected deadline"]
  C --> D{{"Task: Acceptance pending<br/>(artist's turn)"}}
  D -->|Artist accepts + start date| E{{"Accepted / Upcoming"}}
  E -->|Start date comes, or artist starts| F{{In progress}}
  F -->|Artist sends work| G{{"Under review: your turn"}}
  G -->|Check and approve, pick outputs to share| H{{"Under review: requester's turn"}}
  G -->|Send back to fix + reason| R{{"In progress (to be fixed)"}}
  R -->|Artist sends again| G
  H -->|Requester approves| K{{Completed}}
  G -->|"Approve only (internal work, item 151)"| K
  K -->|"Send to requester (internal task only)"| H
  H -->|Requester asks for changes| L{{"Change: Acceptance pending<br/>your turn"}}
  L -->|Accept change: person + deadline| D
  D -->|Give to someone else| D
  E -->|Give to someone else| D
  F -->|Give to someone else| D
```

**Internal work (item 151):** tick "Internal work" on Add task (or use "Approve only (internal)" at review) for work the requester does not need to check, for example the backend of a website. The requester never sees it and gets no message, feedback or QC question about it; the final task goes to them as usual. "Approve only" is not offered for a task that already went to the requester.

### 2c. Hold, cancel and deadlines (any open task or project)

```mermaid
flowchart LR
  O{{Any open task}} -->|Put on hold + reason| H{{On hold}}
  H -->|Start again| O
  H -->|"Keep on hold (max 3 times)"| H
  O -->|Cancel task + reason| X{{Cancelled}}
  H -->|Cancel task| X
  O -->|Change deadline + reason| O
  P{{Open project}} -->|Put project on hold| PH{{"Project + every open task On hold"}}
  PH -->|Start project again| P2{{"Project + the tasks it stopped come back"}}
  P -->|Cancel request| PX{{"Project + every open task Cancelled"}}
  C{{Completed project}} -->|Open project again| P
```

### 2d. Sister vertical (the other team's side)

```mermaid
flowchart TD
  A["Task arrives from another vertical"] --> B["Choose its task type + person + real deadline"]
  B --> C{{"Task runs as usual in your team"}}
  C -->|Give back to project team| E["The task returns to the project's manager"]
  C --> F["Your work goes to the project's manager for approval"]
```

**Edge cases for the manager**
- Tasks can be added only after the project is accepted.
- A project can be moved to a sister vertical only while it is new (Acceptance pending). The new manager must choose the type of work and the project type of their own team before accepting. The project manager becomes the new manager, and nobody from the old team stays on it.
- A sister vertical's manager can see the project but cannot hold, resume or delete it. On a task given away, only that team's manager assigns, accepts changes, holds or resumes it.
- "Keep on hold" can be used at most 3 times (setting). After that, resume or cancel.
- A task held by the project hold comes back when the project is resumed. A task held on its own stays held.
- Resuming a task inside a held project is refused: resume the project first.
- Giving a task to the person who already has it is refused. Use "Change deadline" to move the date.
- A cancelled task cannot be changed. Its open change is cancelled with it and shows "Cancelled".
- When a task is on hold, its latest change shows "On hold". The task page shows "Latest change: Change N · status".
- There is no "Do not accept" and no "Say no" any more. Use Cancel request, Give to someone else or Cancel task.
- Approving needs a file or a link. A note alone is not enough.
- A colleague's project is view only (comments allowed) until it is handed over.
- When a person leaves, the admin's Handover moves their open work to someone else.

---

## 3. Creative Lead (CL)

The Creative Lead has the **same rights as the CM**, in their own vertical (user decision 2026-12-14), so every chart in section 2 applies.

```mermaid
flowchart LR
  L["Creative Lead"] --> M["Every CM step in their vertical:<br/>accept, send back, move, add task,<br/>give, check, approve, hold, cancel"]
  L --> W["Can also be given a task:<br/>then follows the CU chart"]
```

**Edge cases**
- A Lead outside the project's vertical is like any sister-vertical manager: they can view it but cannot manage it.
- When a Lead is given a task, the steps for the person doing it (Accept, Start, Send work) appear only on tasks given to them.
- Like the CM, the Lead sees "With: ..." on every row, so stuck work (for example "With: Requester, on hold") is easy to spot.

---

## 4. Creative Head (CH)

```mermaid
flowchart LR
  H["Creative Head"] --> A["Every CM step in EVERY vertical"]
  H --> B["Overview: all teams and all people"]
  H --> C["Can take over or fix stuck work in any vertical"]
  H --> D["Lists: filter by status, vertical and manager"]
```

**Edge cases**
- Because the Head acts everywhere, every step they take is logged with their name and role, as for anyone else.
- The vertical and manager filters show only when there is more than one to choose (a CM with one vertical does not see them).

---

## 5. Creative User / artist (CU)

```mermaid
flowchart TD
  A{{"Task given to you<br/>Acceptance pending · Your turn"}} -->|"Accept + start date (weekdays only)"| B{{"Accepted or Upcoming"}}
  B -->|Start work, or the start date arrives| C{{In progress}}
  C -->|"Send work to the manager: files up to 100 MB, link, count"| D{{"Under review (manager's turn)"}}
  D -->|Manager sends back to fix| E{{"In progress · Your turn"}}
  E -->|Send again| D
  D -->|Manager approves| F{{"Under review (requester's turn)"}}
  F -->|Requester approves| G{{Completed}}
  F -->|Requester asks for changes, manager gives it to you| A
  A -.->|Manager gives it to someone else| Z["Task leaves your list"]
  C -.->|Manager puts it on hold| H{{On hold}}
  H -.->|Manager starts it again| C
  C -.->|Manager cancels it| X{{Cancelled}}
```

**Edge cases for the artist**
- Only the person the task is given to can accept, start or send it. Another artist's task is refused and logged as a security event.
- There is no "Say no". If you cannot do it, ask the manager, who gives it to someone else.
- If the task is given to someone else while you work on it, your submit is refused.
- A change cancelled by the requester before you started: you get a bell, and the task returns to where it was.
- A file over 100 MB is refused when chosen. Each upload can be cancelled.
- A task that waits for another task shows "waiting" until that one is done.
- The Dashboard shows the artist only their own tasks and changes (not the whole team).

---

## 6. Admin

```mermaid
flowchart TD
  A["Admin"] --> B["Dashboard: Overview with the status table (rows: projects, tasks, changes; columns: the 9 statuses),<br/>grids, Excel (Status, With, Overdue, Days overdue)"]
  A --> C["Setup: users, roles, divisions, types, rate card, holidays, settings"]
  A --> D["Handover: move a leaving person's open work"]
  A --> E["Logs: every step, sign-in and security event"]
  A --> F["Delete a project or task (with a reason, logged)"]
  B --> G["Sees 'With: name (role)' instead of 'Your turn'"]
  A --> H["Data check: old or broken rows (no person, no deadline,<br/>no project manager, status not matching the tasks, no role ...).<br/>Open each row and fix it; one-click Fix for the project status"]
```

**Edge cases for the admin**
- The admin does not do creative work, so no "Your turn" appears for them.
- Dashboard imports (Excel, rate card, highlight pictures) are limited to 10 MB.
- Changing the upload setting above 100 MB has no effect: the server never accepts more than 100 MB.
- No screen can change or delete logs.
- Data check changes nothing by itself. Only "Fix" on "Project status does not match its tasks" runs the same system step the app runs after a task changes, and it is logged.

---

## 7. Steps D-Map does by itself

```mermaid
flowchart LR
  A["First task added"] --> B["Project: In progress"]
  C["Every task approved"] --> D["Project: Completed (requester + managers told)"]
  E["Change asked on a completed task"] --> F["Project back to In progress"]
  G["Start date of an accepted task"] --> H["Task starts by itself"]
  I["Daily jobs"] --> J["Deadline alerts, overdue list, review reminders, digest, file expiry"]
```

---

## Quick test list (one line per edge case)
1. Requester edits a project after it was accepted → refused.
2. Manager moves a new project to a sister vertical → the new manager must pick the type of work and project type to accept, and becomes the project manager.
3. Manager tries to move an accepted project → refused.
4. Sister manager tries to hold or delete the project → no button, and the server refuses.
5. Requester cancels a change after the artist started → refused with a message.
6. Requester resumes a hold set by the team → refused.
7. Task resume while the project is on hold → refused.
8. "Keep on hold" a 4th time → refused.
9. Artist acts on another artist's task → refused and logged.
10. Approve with only a note → refused.
11. Same record changed in two tabs → the second gets "Reload and try again".
12. 120 MB file → refused when chosen. 50 MB file → can be cancelled while loading.
13. Task on hold → its latest change shows "On hold". Cancelled change → "Cancelled".
14. Overview status table → each row (projects, tasks, changes) adds up to its total; a number opens the list with that status.
15. Requester holds a task → requester sees "Your turn (on hold)" and the Home box "On hold by you"; others see "With: <requester> (Requester, on hold)".
16. Change accepted by the artist with a future start date → "Upcoming".
17. Task with V1 approved and V2 cancelled → project page shows "V1 Completed · V2 Cancelled".
18. Task held after a cancelled change, no deadline in this round → "Last deadline <date>".
19. Dashboard Tasks: a task with no end date → Month 00, FY 00.
20. Sister vertical accepts a moved project and has one type of work → it is filled and locked; the project type must be chosen.
21. Artist opens the Dashboard → only their own tasks.
22. Admin opens Data check → rows to fix; "Fix" on a project whose tasks are all done → project Completed.
