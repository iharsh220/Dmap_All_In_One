# Postman collection

Files (generated, do not edit by hand; run `npm run postman:build` after an API change):
- `docs/postman/DMap_API.postman_collection.json`
- `docs/postman/DMap_Local.postman_environment.json`
- Generator: `scripts/generate-postman.js`. Each request is defined once and reused in the module folders and in the scenarios.

## Setup (once)
1. Postman → **Import** → select both files.
2. Top right: choose environment **DMap Local**.
3. In the environment, fill `password` (type *secret*: it stays on your machine and is never in the files). Check `baseUrl` (`http://localhost:1005/api`) and `email`.
4. Start the API: `npm start`.

## Folder structure
```
DMap All-in-One API
├─ 00 Health
├─ 01 Auth                 Login · Me · Change password · Logout
├─ 02 Work Requests
│  ├─ Read                 List · My · Get
│  ├─ Create               Create · Save draft
│  ├─ Actions - PMT        Submit draft · Resubmit · Cancel
│  └─ Actions - Manager    Accept · Defer · Reject
├─ 03 Tasks
│  ├─ Read                 List · My tasks · Get
│  ├─ Create (manager)     Create + assign · Create unassigned
│  ├─ Actions - Manager    Assign · Reassign · Hold · Resume · Cancel
│  ├─ Actions - Artist     Accept · Decline · Start · Submit (Idempotency-Key) · Submit replay
│  ├─ Review - Manager     Approve · Reject
│  ├─ Review - PMT         Approve · Request changes · Change on completed task
│  └─ Change requests      Accept change · Assign change
├─ 04 Notifications        My notifications · Mark read
├─ 05 Reference            Workflow states + transitions · dropdown lists (/reference/...)
├─ 06 Negative checks      401 · domain · 409 · 422 · 400 · 404
├─ 07 Admin (Admin only)
│  ├─ Users                List · Create · Get · Update · Division add/remove · Reset password · Unlock · Sign out everywhere · Deactivate · Activate · Delete
│  ├─ Roles + grants       Roles · Permissions · Grants history · Grant · Revoke
│  ├─ Master data          List (9 types) · Create department/division · Update · Deactivate · Route request type
│  └─ Handover             List · Draft · Get · Complete · Cancel
├─ 08 Comments + Files
├─ 09 Jobs + Emails       (admin: scheduled jobs, run now, outbox, retry, deliveries)
├─ 10 Logs                (admin / auditor: audit, logins, security, API, errors, export, retention)
├─ 11 Leaves              (record own leave, team view, KPIs, export, delete again)
├─ 12 Work reports        (log work, team view, edit, export, delete again)
├─ 13 Dashboard           (overview numbers)
├─ 14 Field               (HO activities, doctors, field users)
│  ├─ Comments             Request / task comments · Post · Post internal · Edit · History · Hide
│  └─ Files                Request / task files · Upload (pick a file) · Download · Share · Unshare · Delete
├─ 90 Scenarios (run folder)
│  ├─ A. Full lifecycle R1 -> changes -> R2 -> completed
│  ├─ B. Draft -> defer -> resubmit -> reject
│  ├─ C. Hold -> resume -> cancel
│  ├─ D. Negative checks (after A)
│  ├─ E. Admin: user lifecycle, grants, master data
│  ├─ F. Admin: manager handover
│  └─ G. Comments: post, reply, edit, history, hide
└─ 99 Logout
```

- **Module folders (00-06)**: for clicking single requests by hand. Create or Get saves `wrId` / `taskId` and their `rowVersion`; every action updates the `rowVersion`. If you get 409 STALE_VERSION, run **Get** once and retry.
- **90 Scenarios**: right-click → **Run folder**. Every scenario starts with Login and runs in the right order. The admin (TENANT_ADMIN) plays PMT, manager and artist (the task is assigned to yourself).
- Do not use "Run collection" on the whole collection. The module folders are not in flow order.

## Verified
2026-12-07 (log viewer): scenarios A-G (91 / 118) then `09` + `10` + logout (23 / 24), **0 failures**.
2026-12-07 (workers): scenarios A-G (91 requests / 118 assertions) then `09 Jobs + Emails` + logout (10 / 11), **0 failures**.
2026-12-07 (comments + files): `90 Scenarios` A-G + `99 Logout` with newman: **93 requests, 120 assertions, 0 failures**. Uploads are covered by the API tests; in Postman, choose the file by hand (Body → form-data → `file`).
2026-12-07 (admin API): `90 Scenarios` A-F + `99 Logout` with newman: **80 requests, 107 assertions, 0 failures**.
2026-12-07: `90 Scenarios` + `99 Logout` were run with newman against a throwaway database and the real API code: **47 requests, 67 assertions, 0 failures**.

## Notes
- The first Login gives `mustChangePassword: true`. Fill `newPassword` in the environment and run *Change password*; it then copies the new password into `password` for you.
- With a single admin, notifications stay empty: nobody is notified about their own actions. *Mark read* is skipped when there is nothing to mark.
- Default ids in the environment come from the live master data: request type 1 *Design & Graphics* (handled by Graphic, division 1), requester division 6 *Corporate Communication*, task type 1 *Visual Aid*.
- **Admin folder / scenarios E-F create real rows** in the database you point at: test users `postman.<role>.<stamp>@alembic.co.in`, a department and a division named `Postman ... <stamp>`. E and F clean up after themselves: users are soft-deleted, master rows deactivated, and the test request cancelled. The rows stay in the database as history, because nothing is ever hard-deleted.
- Scenario F hands over **your own** open items in `handlingDivisionId` to the new test manager (`revokeSourceAccess: false`, so you keep Admin). On a database with real work, use the `07 Admin / Handover` requests by hand with real user ids instead.
- New environment variable `handlingDivisionId` (default 1 = Graphic). Re-import the environment, or add it by hand.
