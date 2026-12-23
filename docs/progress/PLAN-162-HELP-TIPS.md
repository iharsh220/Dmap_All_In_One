# Item 162: help tips per page for people new to D-Map

Built in 0.113.0 (2026-12-23). **Patch needed:** `database/patches/2026-12-23_help_tips.sql` (migration `034_help_seen.sql`), run AFTER `2026-12-23_review_waits.sql`.

User request (2026-12-23, point 4 of the suggestion list): "Illustrative helper pop-ups for new users on every page." Go-ahead given on 2026-12-23 ("ye kardo implement").

## How it works
- The first time a person opens a page, short tips open by themselves: a dark layer, the part of the page highlighted, and a small card with the title, 1–2 sentences, "1 of 4", Back / Next / Got it and "Skip tips". Esc = skip, arrow keys = back / next.
- Once finished or skipped, that page's tips do not open again (saved on the user: every device, every browser).
- **?** button in the top bar: shows the tips of the page you are on again, any time. A page without tips shows the general tour.
- Profile > **Help tips** > "Show all tips again": every page shows its tips once more.
- Not while another window is open (feedback, change confirm, block window …): the tips wait, else they come on the next visit.
- Phone: the card sits at the bottom of the screen; the highlighted part stays visible.
- If a highlighted part is not on the screen (for example a button that this person does not have), the tip shows in the middle.
- Everyone sees the tips once, migrated users too (the new D-Map is new for all). Tenant setting `help.auto_show = false` = only with the ? button.

## Pages and texts (per role)
Texts are in `frontend/components/helpTips.js` (TIPS), in simple English. Roles: requester (PMT), manager (Manager, Creative Lead, Creative Head, admin), creative team (artist).
- Home (general tour): menu, search, bell, what needs you (per role, the 7-working-day rule for the requester), new request (requester + manager), account menu.
- My work, Projects, New request, Project page, Task page, Change page, My Team.

## Logs
- `HELP.TIPS_SEEN` (page, finished / skipped) and action `reset` for "Show all tips again". No bell or email.

## API
- `GET /me/help` -> `{ seen: [page keys], autoShow }`
- `POST /me/help/seen` `{ page, how: finished | skipped }` (400 for an unknown key format)
- `POST /me/help/reset`

## Database
- `users.help_seen` TEXT (JSON list of page keys), setting `help.auto_show`, event `HELP.TIPS_SEEN`.
- Patch CHECK: `column_added = 1, users_with_tips_seen = 0, setting = 1, event = 1, migration = 1`. Tested twice on the old build = new build.

## To review by the user
- The tip texts (TIPS in `frontend/components/helpTips.js`): tell me what to change or which page to add.
