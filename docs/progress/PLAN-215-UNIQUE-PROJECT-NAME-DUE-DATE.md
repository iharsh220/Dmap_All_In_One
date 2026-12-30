# PLAN-215: One name per project, and the deadline date always shown

Written for: the D-Map team (developers and the product owner).

Version 0.151.0, 2026-12-30. No database change, no patch.

## Why
- PMTs keep giving new projects the same name, so nobody can tell which project is which.
- Artists said that Home showed only "Due tomorrow", without the deadline date.

## 1. One name per project

### Rule (decided by the user, 2026-12-30)
- **Scope:** the whole company (tenant).
- **Projects compared (changed in 0.154.0, item 220, manager answer 2026-12-30):** only **open** projects: draft, requested, sent back for details, accepted, in progress, on hold (migrated ones too). Completed, cancelled, rejected and deleted projects do not count, so a closed project may share its name. (0.151.0 counted every project.)
- **Matching:** capital/small letters and extra spaces are ignored ("diwali  Campaign" = "Diwali campaign").
- **Block, not warn:** a used name cannot be saved. The message says which open project has it, that two open projects with the same name cause confusion in search, and offers free names; the person picks one or writes their own unique name.

### Where the rule applies
| Step | Result with a used name |
|---|---|
| New request (PMT), also a scheduled request or a draft | 409 `NAME_TAKEN` |
| Manager starts a project for a requester | 409 `NAME_TAKEN` |
| Rename: requester edit, manager "correct details", Super Admin | 409 `NAME_TAKEN` (only when the name really changes; a project may change the capitals of its own name) |
| "Repeat" an old project | the copied name is checked at once in the form |

- Older projects that already share a name stay as they are. They are checked only when their name is changed.
- A double click (the same request again within 15 seconds) still returns the request that was already saved, as before (B-18).

### Form (request form, "Start a project", edit request)
- The name is checked while it is typed (`GET /work-requests/name-check`), 0.4 seconds after the last key.
- If the name is used, a red box under the field says: "This name is already used by WR-… Please give this project a different name."
- Up to 3 free names to pick with one click:
  1. "&lt;name&gt; – &lt;brand&gt;" (when a brand is filled in and not already in the name);
  2. "&lt;name&gt; – Dec 2026" (this month, India time);
  3. "&lt;name&gt; 2", "&lt;name&gt; 3" …
- The send button stays off ("Still needed: a different project name") until the name is free.
- If two people save the same name at nearly the same moment, the second save gets the 409 from the server and the same red box.

### Server
- `workRequest.service`: `nameTaken`, `nameIdeas`, `nameError`, `nameCheck`.
- The compare uses `LOWER(REGEXP_REPLACE(TRIM(title), '[[:space:]]+', ' '))`, which works on MariaDB (live) and MySQL (tests).
- Logging: every name check and every refused save is in the API request log (`api_request_logs`, with the error code `NAME_TAKEN`).

## 2. Deadline date always shown
- `dueInfo` (frontend `ui.js`) now also gives the date and a short reminder. The new `dueView` shows the **date on top** and the reminder under it as a small pill:
  - late: "2d late" (red);
  - today: "Due today" (red, as before);
  - tomorrow: "Due tomorrow" (**amber**; red stays for late and today).
- Used in the lists and cards of Home, Projects (Projects / Tasks / Changes), Requests and My Team.
- Task and project pages show one line: "30 Dec 2026 · Due tomorrow".

## Migration data
- No table or column changes, so no migration and no patch.
- The migrated data may already contain many projects with the same name. They keep their names. Read-only query to see them on the live database:

```sql
SELECT LOWER(REGEXP_REPLACE(TRIM(title), '[[:space:]]+', ' ')) AS name, COUNT(*) AS projects,
       GROUP_CONCAT(request_no ORDER BY id SEPARATOR ', ') AS numbers
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests
 WHERE deleted_at IS NULL AND status NOT IN ('COMPLETED','CANCELLED','REJECTED')  -- item 220: only open projects count
 GROUP BY name HAVING COUNT(*) > 1
 ORDER BY projects DESC
 LIMIT 100;
```

## Tests
- API: 9 tests in the item 215 block (name check, other capitals and spaces, other PMT, free name, artist refused, save refused with nothing saved, suggested name saves, rename refused, own capitals allowed, edit leaves itself out).
- Older test blocks reuse one project name many times. The test helper now retries such a save as "&lt;name&gt; #n"; the item 215 block turns this off (`raw: true`).
