# Item 152: request form: types with their description, live word count; manager corrects project details

Part A built in 0.106.1 (no patch). Part B built in 0.107.0 (2026-12-22): **patch `database/patches/2026-12-22_project_details_corrected.sql`**.

User request (2026-12-22): "What type of project do you need? ke niche comma separated task list chahiye taki PMT ko samjhe", then with two screenshots: "jo dropdown hai aisa kuch chahiye, easy to understand, UI me dropdown ek ke niche ek, aur jo 10 word required hai realtime change hona chahiye kitna baki hai, kitne likhe."

## A. Built
- **What type of work do you need?** and **What type of project do you need?** are lists with a search box, one below the other, full width.
- Each choice shows its name in bold and a grey line below:
  - type of work: its description from Dashboard > Master data > Request types (for example "VA, LBL, Standees, SNS post, Magazine, etc.");
  - type of project: its description from Dashboard > Master data > Project types (for example "Tool to generate framed or templated videos"). User 2026-12-22: "description dikhao" (a first build showed the linked task types; removed).
- Typing searches the names and the grey lines. Arrow keys + Enter work. The project list opens only after the type of work is chosen ("Not needed for this work" when the work has no project types).
- The chosen type keeps its grey line under the field.
- Description of the project: the count changes while typing: "7 more words needed" -> "Looks good · 85 words left" -> "3 words too many", with a small bar and "12 words written".

## B. Built in 0.107.0: the manager corrects wrong project details
User 2026-12-22: "manager edit karke project details change kar sakta hai, kyonki PMT wrong information de sakti hai; manager ko kyon kar raha vo likhna padega. Yaad rakhna sara logs me jayega hi."
- Project page > **Edit details** (next to Pin). Who: everyone who may accept the project = the project's vertical's Manager, Creative Head, admin, a Creative Lead while covering (item 146). Not the requester (they keep their own "Edit" before acceptance).
- When: any time after the request is sent, also when completed. Not for drafts, cancelled or rejected projects.
- Fields: name, description, brand, urgency, type of work (only kinds of work this vertical does; else "Send to sister vertical"), type of project, go live date, where it is used, who it is for.
- **Reason required** (max 500), written for the requester.
- Tracked: audit log `WORK_REQUEST.DETAILS_CORRECTED` (before / after of every changed field, reason, who, role); project timeline step `details_corrected` ("Project details corrected by the manager": reason + "Brand: old -> new" per field), visible to the requester too.
- The requester (and their leave backup) gets a bell + email "Project details corrected by <manager>": why + each change. In the email list of the requester (`PMT_EMAIL_EVENTS`). No email while `MAIL_DELIVERY_ENABLED=false`.
- Only what changed is saved; an old open page cannot overwrite a newer change (409).
- API: `PUT /work-requests/:id/details` `{ title?, description?, brand?, priority?, requestTypeId?, projectTypeId?, executionDate?, brief?, reason, rowVersion }`. Project detail: `can_manage.edit_details`.
- Patch: `database/patches/2026-12-22_project_details_corrected.sql` (1 log event, no table change).

Also in 0.107.0:
- Item 151 follow-up: the requester's project Updates no longer list steps of internal tasks.
- "Send to requester" says it also undoes an "Approve only (internal)" pressed by mistake.

## Files
`frontend/components/workForm.js` (searchSelect: description line, changing list, disabled), `frontend/pages/requestNew.js`, `frontend/assets/css/app.css`; B: `frontend/components/editDetails.js` (new), `frontend/pages/requestDetail.js`, `frontend/components/timeline.js`, `frontend/components/actions.js`, `backend/src/services/workRequest.service.js`, `backend/src/routes/workflow.routes.js`, `backend/src/worker/notifications.js`, seeder 003, patch.

## Tests
Lint clean. API tests: see `docs/CHANGELOG.md` (0.107.0). Not opened in a browser (user tests). Not opened in a browser (user tests).
