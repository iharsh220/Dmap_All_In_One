# Items 84 + 87: pins on images + Brand library

**State: ✅ DONE v0.74.0 (2026-12-15).** User: "start kardo chalo 84 and 87 wala task..!!"
**Patch to run (user):** `database/patches/2026-12-15_annotations_brand_assets.sql` in phpMyAdmin BEFORE the server restart.
Check result: `tables_added = 2, events = 7, migration = 1`. Safe to run twice (tested twice on MySQL 8.4).

## Item 84: comments pinned on an image
- Where: the preview of an image file (PNG, JPG, GIF, WEBP) on a project / task / change page. Image on the left with numbered
  pins, the list beside it (under it on a phone).
- "Add a pin" -> click the spot -> write -> Save pin. "Mark done" / "Open again". "Remove" = the author (or comment moderator).
- Creative side can tick "Only the creative team sees it" (internal). The PMT never sees internal pins; an artist shows as "Creative team".
- File rows show "2 open pins" / "3 pins done" (click opens the image).
- Bell only (ANNOTATION.CREATED in BELL_ONLY_EVENTS): uploader, earlier pin authors, other parties of the task;
  the PMT side only when the file is visible to them and the pin is not internal.
- Table `file_annotations` (x / y in % of the image). Logs: ANNOTATION.CREATED / RESOLVED / REOPENED / DELETED.
- Code: `backend/src/services/annotation.service.js`, `frontend/components/annotate.js`, `components/preview.js`.

## Item 87: Brand library
- Side menu (phone: avatar menu) > Brand library (`/brands`): brands of my projects + brands with files, search.
- `/brands/<name>`: files grouped Logos / Fonts / Guidelines / Templates / Images / Other, thumbnails, preview, download.
- Add: PMT + managers / leads. Change / remove: uploader, manager / lead, admin. Artists view + download.
- Same upload checks as project files. Stored under `t{tenant}/brands/`. Not touched by file expiry (item 60).
- Project page: "Brand library" link next to the brand.
- Table `brand_assets`. Logs: BRAND_ASSET.UPLOADED / UPDATED / REMOVED; downloads in data_access_logs.
- Code: `backend/src/services/brandAsset.service.js`, `frontend/pages/brands.js`.

## Checks
- API tests: 1072/1072 (18 new for items 84 + 87). DB tests 52/52.
- Chrome 1366 + 390: see the result in CHANGELOG 0.74.0.
