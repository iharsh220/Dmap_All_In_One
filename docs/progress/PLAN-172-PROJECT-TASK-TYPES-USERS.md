# Item 172: task types under each project type; Users page: full list, edit everything, delete

Written for: the D-Map team (developer). Status: BUILT 2026-12-24 (0.123.0), no database change, no patch.

## Request (user, 2026-12-24)
- "what type of project do you need me project type ke name aata uske hisab se uske task type aane chahiye description ke jaghe"
- "admin ko user ka sara list dikhana hai and usko edit karne ka option dena hai add update delete option dena hai"
- Answers: description out, the related task types in; Users: more columns + Excel, more fields in Edit, Delete button;
  "users ka sara update karenge job role designation division everything kar sakte hai admin".

## Built
### Request form
- `GET /reference/project-types` gives `taskTypes` (names) per project type, from Dashboard > Master data > Project types > Task types
  (`project_type_task_types`). The grey line under each project type (list + under the box) now shows these task types; the
  description is not shown any more. A project type without linked task types shows nothing under it.
### Dashboard > Users and roles (admin)
- List columns: Name + email, Phone, Role, Division, Department, Designation, Job role, Status, Last sign-in.
- "Download Excel": `GET /admin/users/export` with the filters on screen (max 5000 rows), logged `DATA.LIST_EXPORTED` (resource user).
- Edit: name, email, phone, department, designation, job role, location (`PATCH /admin/users/:id`, logged `USER.UPDATED` with before / after).
- Division (add / remove / main) and Role (give / remove) were already in the user window. Add user, Deactivate / Activate,
  password link, unlock, sign out everywhere: as before.
- Delete (not for yourself, not the last Super Admin): reason required; soft delete (cannot sign in, gone from the lists, roles + divisions
  ended, sessions closed; projects, tasks and history stay); managers of open tasks are told; logged `USER.DELETED`.
