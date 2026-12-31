# PLAN-223: What's new once a day (Showcase built, then removed)

Written for: the D-Map team (developers and the admin).

## Request (user, 2026-12-31)
- Showcase: "public dmap par login karti hai ... news deni hai about hamara project uska link ... admin apne side se upload kare".
- What's new: "whats new ek aisi cheez hai jo bar bar aayega to koi bhi irritate hoga better hai jab aaya tab ek hi baar dikhao login par
  or morning 9 baje dikh jay..!! uske baad na dikhe jab tak new update na aaye..!!"
- Same day, after trying it: "showcase nai acha lag raha nikal do bekar lag raha hai ye feature.. database se bhi nikaldena abhi".
  Decision: remove Showcase completely; keep the What's new rule.

## What's new (kept)
- The window (switched off in item 200) is back, at most **once a day** (India day):
  - when D-Map is opened, or at 09:00 when D-Map is already open (the menu numbers, every 30 seconds, say `whatsNewDue`);
  - only when there is a release the person has not seen; once seen ("Got it" or close) it comes again only with a new release.
- Kept on the server: `users.whats_new_shown_on` (a restart or another device does not show it again). Logged `WHATS_NEW.SHOWN`.
- API: `POST /me/whats-new/shown`; `GET /me/whats-new` has `shownToday`; `/me/summary` has `whatsNewDue`.

## Showcase (removed)
- Built (team news page, popup at 11:00 / 16:00, admin + manager posts) and removed the same day. No code and no tables remain.
- Live: the user had run the showcase patch and made a test post. Patch `2026-12-31_whats_new_daily.sql` drops the 5 Showcase tables,
  removes the SHOWCASE.* event codes and the `043_showcase` migration line, and clears the Showcase bells. Audit log lines stay
  (the log can never be deleted). The test picture under `storage/uploads/t1/showcase/` was deleted.

## Database
- Migration `043_whats_new_daily.sql` (one nullable column); seeder 003: `WHATS_NEW.SHOWN`.
- Live: `database/patches/2026-12-31_whats_new_daily.sql` before the new version starts (rerunnable; tested twice, with and without the
  earlier showcase patch = same as the new build).
- Migration data: not touched. A fresh legacy migration keeps working.
