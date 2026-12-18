# Item 131: Dashboard "Task manager" = the creative user's manager (version 0.94.0)

**Asked (2026-12-18):** "Task Manager aur Task Manager Vertical: jo creative user kaam kar raha, uska manager hoga aur uska vertical dikhna chahiye. Multiple managers hain to jo top manager hai uska naam. Migration ke time bhi ye proper hona chahiye."

## Rule
For each task (V1) and change on the Dashboard Tasks and Changes pages (and so in their Excel):
1. **Creative user** = the person who has or did the work ("Assigned creative user").
2. **Their vertical** = the task's vertical if they are a member of it, else their first vertical. This is the same as "CU vertical".
3. **Task manager** = the **top** Manager (role MANAGER) of that vertical. This can be the creative user themself, when the top manager did the work. **Task manager vertical** = that vertical, always the same as "CU vertical".
4. **Several managers: the top one.** They are compared in this order:
   1. a current manager (active user, role still valid) comes first;
   2. then the most senior designation: CHRO > EVP > SVP > VP > AVP > GM > DGM > AGM > Marketing / Group Product Manager > Senior Manager > Senior Product Manager > Manager > Product Manager > Deputy Manager > Assistant Manager > Executives > Trainees;
   3. then the one who became manager of the vertical first;
   4. then the name.
5. No creative user yet, or no manager at all in that vertical: the task's own manager, as before.

**Fix (same day):** the first version left the creative user out of the list. A vertical's only manager doing the work (for example a Graphic manager) then showed the task's manager from another vertical ("Web Application"). Now the vertical's top manager is shown, so the two verticals always match.

Code: `backend/src/services/legacyAdmin/model.js` (`cuManager`, `SENIORITY`) and `work.service.js` (Tasks, Changes).

## Migration
Nothing is stored. The rule reads the users, verticals (`division_members`), designations and Manager roles (`user_role_scopes`), which the migration (part 01) already loads. Checked on the 2 Dec dump after `--apply`:
- Tasks: 2750 of 2750 have a task manager, with the manager vertical = the CU vertical.
- Changes: 1809 of 1809 with a creative user have the same vertical.
- Verticals with several managers pick the active, most senior one (for example Video: the Manager, not the Executive).

No database change, no patch.

## Test
New API test: on the Dashboard Tasks page, every task manager is a Manager of the creative user's vertical, with that vertical.
