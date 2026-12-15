# PLAN-101: "What's new" on screen after an update, per role

Status: ✅ DONE v0.72.0 (2026-12-15). Patch `2026-12-15_whats_new.sql` TO RUN by the user (before the restart).

## Built
- Notes: `backend/src/config/releaseNotes.js` (per release, per role: pmt / manager / artist / admin). ADD A BLOCK FOR EVERY RELEASE.
- Service `whatsNew.service.js` (`GET /me/whats-new`, `POST /me/whats-new/seen`), column users.whats_new_seen (migration 022).
- Window `frontend/components/whatsNew.js` (after the app frame first shows; waits for other windows), page `/whats-new`, avatar menu link.
- Back-fill: last 3 releases with something for the person (user did not pick; default from this plan).
- Not changed: the Dashboard's own "What's new" page (legacy copy, reads CHANGELOG).

## What the user asked
"whats new bhi aana chahiye, jab new update aaye tab dikhega screen par. PMT ko unke hisab se new feature, manager ko unke hisab se
and user ko unke hisab se. not API ke taraf se, new feature ke taraf se kya new hai."

## Plan
1. After an update, on the first sign-in / page load, a "What's new" window shows the new features **for that person's role**:
   PMT, manager + Creative Lead, artist (user), admin. Plain words, no API / technical text (e.g. "You can now reopen a completed
   project", not "transition manager_reopen").
2. Each entry: short title, 1-2 lines what it does + where to find it, optional "Show me" link to the page, date / version.
3. Shown once per person per release ("Got it" = seen, kept per user in the DB so it follows the person on every device).
   Also always reachable later: Profile menu > "What's new" (full list, newest first).
4. Content: a release notes list kept in the app (per version, per role), written in simple English from the CHANGELOG items that
   matter to users. Admin can turn the popup off (setting) if needed.
5. Logged: WHATS_NEW.SEEN. Mobile friendly. Tests, Chrome 1366 + 390, docs. Small DB change (seen marker per user) = patch.

## To decide when we start
- Back-fill: show the last few releases' highlights on the first run, or start from the next release only? (suggested: last 3 releases)
