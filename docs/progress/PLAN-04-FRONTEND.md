# Phase 4: Frontend (plan + progress)

## RESUME HERE (stopped 2026-12-07 evening, user's session limit)
Step A (backend additions) is **done and tested**: 450/450 API tests and 52/52 DB tests.
The user has **not yet** run the live patch `database/patches/2026-12-07_session_limit_pins.sql`. Tell them to run it in phpMyAdmin and restart `npm start`.
**Next: Step B.** First write the D-030..D-034 entries in docs/DECISIONS.md (text below), then update API.md + the Postman generator, then start the frontend shell.

## The user's brief (2026-12-07)
"frontend mujhe thoda awesome chahiye, responsive; PC me table view, mobile par card view; jo new request aaya upar rahega, review upar rahega, kaam jo aaya vo upar rahega; jo kaam ka rahega always top; jo kaam kar rahe vo pin kar sakte ho; login session 5 allowed; best UI, same color, easy to use, easy to request, easy to respond."
The user's answers:
- **6th login:** block it. Show "already signed in on 5 devices" and let the user sign out one device, then log in.
- **Admin panel:** first answer was "redesign it too", but the user **changed it the same evening**: the admin panel must be **exactly the same as the legacy admin panel** (screens, layout, menus). Reason: that UI is already in use and everyone knows it. So the master prompt's "exact admin layout" rule stays. The new design (table/cards, pins, waiting-for-me) is for the non-admin screens.
- **PMT admin panel:** PMT has no admin panel today. The user will decide later whether to add one (LATER L9). Do not build it and do not ask.

## Decisions to write into DECISIONS.md
- **D-030 Max 5 devices:**
  - Setting `auth.max_sessions` (default 5).
  - The login after that returns 409 `SESSION_LIMIT` with the device list (only after a correct password).
  - The user picks one device; the login is repeated with `logoutSessionId`.
  - Idle or expired sessions do not count.
  - Count + insert run under a row lock on the user.
  - `GET /auth/sessions` and `DELETE /auth/sessions/:id|others`.
  - Events: AUTH.SESSION_LIMIT_REACHED (auth_events, failure_reason `other` + metadata.reason `session_limit`) and AUTH.SESSION_REVOKED.
- **D-031 Personal pins:**
  - Stored in the `user_pins` table (migration 013).
  - Max 50 per user.
  - You can only pin what you can see.
  - API: `PUT` / `DELETE /pins/:type/:id` (type `work-requests` | `tasks`) and `GET /pins`.
  - Events: USER.PIN_ADDED / USER.PIN_REMOVED.
- **D-032 "Waiting for me" first:**
  - Default list order: pinned → my turn → open → latest activity (updated_at).
  - `?sort=newest` gives the old order.
  - Filters: `turn=mine`, `pinned=true`.
  - Lists now also return `total`, `pinned`, `my_turn`, `status_label` and `waiting_on`.
  - My turn is computed by `backend/src/services/myTurn.service.js`. Admin grants are ignored.
  - `GET /me/summary` gives the menu badges: myTurn counts, pins and unread notifications.
- **D-033 Admin panel = exact legacy copy:** same screens, layout and menus as the legacy admin panel (the user's final word, 2026-12-07). Only the data comes from the new API. No PMT admin panel until the user decides (LATER L9).
- **D-034 Lists: table on PC, cards on mobile:**
  - Breakpoint about 768px.
  - One list component renders both views.

## Step A: backend additions ✅ (2026-12-07)

**New files:**
- `database/migrations/013_user_pins.sql`
- `database/patches/2026-12-07_session_limit_pins.sql` (tested: runs twice OK)
- `backend/src/services/myTurn.service.js`
- `backend/src/services/pin.service.js`
- `backend/src/routes/me.routes.js`

**Changed files:**
- `auth.service.js`: limit, deviceLabel, listSessions, revokeSessions
- `auth.routes.js`
- `rbac.service.js`: `ignoreRoles` option in scopeFilter
- `workRequest.service.js` and `task.service.js`: the list functions
- `routes/index.js`
- seeders 001 (setting) and 003 (events)
- `tests/integration/api.test.js`: 2 new sections, 37 tests
- build file rebuilt

## Step B: frontend (todo)
1. **Docs:**
   - Add D-030..D-034 to DECISIONS.md.
   - Update `docs/API.md` (sessions, pins, me/summary, list params).
   - Update `scripts/generate-postman.js`: add new requests, don't ask the user to import.
   - Add a CHANGELOG entry.
2. **Shell** (`frontend/`, vanilla ES modules, no build step):
   - Mounted at `/digilabs/dmap`, API at `/api`.
   - Theme: purple `#491acb` / `#613eea` / `#37129b`, Instrument Sans, restrained glass effects.
   - Layout: sidebar 250/70px and topbar 60px on PC, bottom nav on mobile.
   - Router, api client (token, 401 → login), toast, modal.
   - Loading, empty, error and success states; keyboard navigation; reduced motion.
3. **Login:**
   - Login form.
   - "5 devices" dialog: pick a device → re-login with `logoutSessionId`.
   - Set-password page (D-029) and must-change-password page.
   - "My devices" page.
4. **Lists:**
   - One component: table on PC, cards on mobile.
   - Pin star on each row.
   - "Waiting for me" badge and tab, filters.
5. **Role home screens:**
   - PMT: raise a request easily, things to review.
   - Manager: new requests, reviews, assign.
   - Artist: my tasks, submit.
   - Admin: **exact copy of the legacy admin panel** (read `Dmap_Frontend` admin pages and copy layout/menus 1:1, see docs/UI_PARITY.md).
6. **Detail screens:**
   - Work request and task detail with a timeline.
   - Action buttons only for allowed transitions.
   - Comments, files.
   - Then leaves, work reports, dashboard, field.
7. **Testing:** test at 360, 390, 768, 1024 and 1440px.
