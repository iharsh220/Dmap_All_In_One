# Item 73: Linked work (one team waits for other teams)

Asked by the user on 2026-12-11 (in Hinglish): "linked project bhi ho sakta hai ... video frammer aaya to phele graphic team se frame milegi and video team se video milega, fir web team ke pass aayega vo 2no ko use karke video frammer banayega ... jab tak ye 2no ka kaam nai hota aaghe ka nai kar sakte ... jaise hi task aprove hoga dusre ko mail jayega and dmap par aayega ke linked project aproved ho gaya hai ab you can start working on it".

**State: ✅ DONE v0.60.0 (2026-12-14).** Defaults used (user: "baki jo list diye complete karo"): links set by the manager (Add task / task page), done = manager approval (or cancelled), assign + accept allowed but not Start, the team (manager + artist) is told when the last link is approved, no automatic file sharing (later if wanted).

## Example (the user's)
A "Video framer" project:
1. **Graphic** team makes the frames.
2. **Video** team makes the video.
3. **Web** team uses both to build the video framer.

So the Web task is **linked** to (waits for) the Graphic task and the Video task.

## What it should do
- A task can be **linked** to one or more other tasks ("waits for"). In the example the Web task waits for the Graphic task and the Video task.
- While anything it waits for is not approved, the waiting task is **blocked**: its team cannot start it. It shows "Waiting for: Graphic – Frames, Video – Video", with the status of each.
- When the **last** linked task is **approved**, the waiting team (its manager, and its artist if one is assigned) gets an **email + D-Map notification**: "The linked work is approved. You can start working on it now." The task is then free to start.
- Each linked task's approval can also be shown as it happens ("1 of 2 done").

## Check first / questions for Monday
- The DB already has `task_dependencies` (task_id waits for depends_on_task_id; one row per link; a task cannot wait for itself). It is not used by the app yet. Check whether that is enough or a "linked project" (project to project) link is also needed.
- Who sets the link: the project manager when adding the tasks (Add task → "waits for")? Can it be changed later?
- "Approved" = manager approval or PMT approval? (Suggestion: manager approval, since that is when the output can be used.)
- Can the waiting team already be **assigned** (artist picked) but not **started**? Or only accepted after the links are done?
- Should the files of the linked tasks be shared automatically with the waiting team (e.g. the Web team sees the Graphic frames and the Video)?
- What if a linked task gets cancelled, or comes back with changes after it was approved?
- Dates: should the waiting task's planned start move to the day the links are done?

## Must have (house rules)
- Every link / unlock is logged (new event codes, e.g. TASK.LINKED, TASK.UNBLOCKED).
- Notification + email to the waiting team.
- DB change (if any) as a phpMyAdmin patch: fully qualified names, safe to run twice, check query at the end.
- Tests + Chrome check (1366 + 390), docs.
