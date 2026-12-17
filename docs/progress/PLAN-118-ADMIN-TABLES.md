# Item 118: admin tables as per "DMap Admin Table Format - 18th June 2026" (2026-12-17)

Source: `docs/DMap Admin Table Format - 18th June 2026 (1).xlsx` (4 tables: client requests, projects, tasks, changes) and the user's message of 2026-12-17.
No database change. Old and migrated data use the same rules; where an old row has no step history, the saved date is used.

## What changed

### All four tables
| Column | Rule now |
|---|---|
| Status | One of the 9 statuses (item 107). A project whose open tasks are all on hold = On hold (item 117) |
| Video Duration | In **seconds**: minutes × 60 + seconds (was minutes) |
| No. of Concept Created | The **number** of concepts (was Yes/No). The extra "No. of Concepts" column is hidden (still filterable) |
| Month / Financial Year | When the **project** closed (completed or cancelled). Open project = 00 |

### Client requests
| Column | Rule now |
|---|---|
| Request Accepted By | The manager who pressed Accept (was: every manager on the project) |
| Status Description | Cancelled + reason · Insufficient details / Incorrect work type / Other + message (sent back) · "Incorrect work type: moved to another vertical" · "Sent back earlier: …". Was: the project brief (wrong) |
| Request Timestamp | The first time it was sent (a "Send again" no longer moves it) |
| Response Timestamp | The manager's first answer: accept, send back, move to another vertical, cancel (was: accept only) |
| Request to Response TAT | Between the two above |
| Month / FY | When it closed: sent back, completed or cancelled |
| Deferral Count | Hidden (not in the format), still filterable |

### Projects
| Column | Rule now |
|---|---|
| Request Accepted By | The manager who accepted it |
| Project Start Date | The day the first task (or change) was **really started** (Start or automatic start) |
| Project End Date | The day the client approved the last task. **Blank while any task or change is open.** No approval recorded = the day it was marked completed |
| Project Marked Completed Timestamp / by | Only for completed projects; else blank / N/A |
| Project Completion Timestamp | Hidden (not in the format; same as "Marked Completed"), still filterable |
| Project Internal TAT | First task started → last output shared with the client (renamed from "Internal Project TAT") |
| Project TAT | First task started → last task approved by the client (or marked completed) |

### Tasks (the task row = version 1)
| Column | Rule now |
|---|---|
| Project Manager / Project Manager Vertical | The project's manager now (the one who accepted it, or the new one after a handover) and the vertical they run the project for. Was: every manager on the project, incl. sister verticals |
| Task Manager / Task Manager Vertical | The task's manager (sister vertical manager when the task was given away) and the **task's** vertical |
| Assigned Creative User / CU Vertical | The person who has or finished V1 (the last one it was given to), and their vertical. Was: everyone it passed through |
| Task Start Date | The day the person really started V1 |
| Task End Date / Deadline | Unchanged (V1 submit day / V1 deadline) |
| Task Output Response by Client Timestamp | The client's **first reaction** after the output was shared: approve, ask for changes, hold, cancel a change, or ask after approving. Was often blank because "ask for changes" opens the next version at the same moment |
| Change Version | Always N/A (the versions are on the Changes table) |

### Changes
| Column | Rule now |
|---|---|
| Project Manager, Task Manager, CU (+ verticals) | Same rules as the task table, for this change |
| Change Start Date | The day the person really started this change |
| Change Output Response by Client Timestamp | Same rule as the task table, for this change |
| Client / CM Change Requested Counter | N/A (counted on the task and project tables) |
| Change Version | V2, V3 … of this change |

## Still 0 (no data in D-Map yet)
CM output reminders, change reminders, project closure reminders: these reminder mails are not sent yet, so the counters stay 0.

## Choices made (please confirm)
1. "Project Internal TAT" and "Project TAT" had the same description in the sheet. Internal = up to the last output shared with the client; Project TAT = up to the client's last approval.
2. Task and change "Month / FY": the sheet says "when the project is closed", so the task and change rows use the project's closing month.
3. Columns not in the sheet but asked for in chat (Project Manager, Project Manager Vertical, Task Manager Vertical) and the item 107 columns (Waiting on, Overdue, Days overdue) are kept.
