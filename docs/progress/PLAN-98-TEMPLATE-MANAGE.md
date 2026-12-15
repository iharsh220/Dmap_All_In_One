# PLAN-98: Task templates: own list page (make, edit, delete) + better "From a template" picker

Status: ✅ DONE v0.70.0 (2026-12-15). No DB change, no patch.

## Built
- Page `/task-templates` (`frontend/pages/taskTemplates.js`), shared cards / editor / picker in `frontend/components/templates.js`.
- Nav item "Task templates" (manager + admin menus, shown only with task.create; phone: avatar menu).
- Picker: step 1 cards + search + Manage templates link; step 2 rows + "Give every task to"; one template = step 2 directly.
- Backend in `taskTemplate.service.js`: `listAll`, `getOne`, `typesOf`, `create`, `update`; `save` + `create` + `update` share `write()`.
- Tests: 12 API tests (manager, other team, PMT, artist, search, edit, 409, task types).

## What the user asked (2026-12-14)
"template list alag se dedo, jidhr delete kar sake templates edit bhi kar sake. means manager template bana ke rakh denge
and jab add task karke from a template click kare to template list mil jay and search bhi kar sake udhr template by name
and thoda template ka ui best banana jo list dikhate hai vo. udhr se hi assigned kar denge managers."

## Today (v0.67.0)
- A template is made only with "Save as template" from a project's own tasks.
- It can be removed only in Add task > From a template (only on an Accepted / In progress project). No edit, no own list.
- The picker is a plain dropdown; the user could not find "Remove template".

## Plan
### 1. Own page: Task templates (main app menu, for managers + Creative Leads)
- List of my team's templates (cards or table): name, description, number of tasks, task types, made by, last changed, used N times.
- Search by name, filter by team (when the user has more than one team).
- **New template** without a project: name, description, tasks (title, task type of the team, complexity, quantity, deadline in working days, instructions). Add / remove / reorder tasks.
- **Edit** a template (same form). **Delete** (confirm; soft delete, logged; tasks already made stay).
- Phone layout: cards, form fields one under another.
- Only the team's manager / Creative Lead; PMT and artists do not see it.

### 2. Better "Add task > From a template" picker
- Step 1: list of the team's templates with a **search box** (by name), each a clear card: name, tasks inside (chips), used count, made by. Click = choose.
- Step 2: the chosen template's tasks to fill: title, type, complexity, quantity, deadline (suggested from working days), **Who will do it** (manager assigns right there), untick to leave out. "Back to templates" link.
- Link "Manage templates" to the new page.
- Clean admin-panel look (solid, no glass), 1366 + 390.

### 3. Backend
- `GET /task-templates?q=&divisionId=` (my teams), `GET /task-templates/:id`, `POST /task-templates` (new, no project), `PUT /task-templates/:id` (edit), existing `DELETE /task-templates/:id`.
- Same checks as today: team's task types only, name unique per team (409), 30 tasks max, logged TASK_TEMPLATE.SAVED / REMOVED.
- No DB change expected (tables of migration 021 are enough).

### 4. Tests + checks
- API tests (manager, lead, other team, PMT, artist), Chrome 1366 + 390, docs (CHANGELOG, API.md, STATUS).
