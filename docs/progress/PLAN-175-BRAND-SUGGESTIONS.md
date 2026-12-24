# Item 175: brand suggestions on the request form

Written for: the D-Map team (developer). Status: BUILT 2026-12-24 (0.125.0), no database change, no patch.

## Request (user, 2026-12-24)
A PMT raises the same kind of request again and again: under "Which brand is this for?" show the brands they used
before (last requests) and the brands they use most; if the brand is different they can still type it.
Decisions (user, 2026-12-24): 5 most used + 10 recent; only the person's OWN brands.

## Built
- `GET /work-requests/my-brands` (`workRequest.service.myBrands`): from `work_requests` where the person is the requester
  or raised it for someone (`created_by`), not deleted, not a draft, brand not empty.
  - `top` = 5 most used (same count: the one used last first)
  - `recent` = the last 10 other brands (a brand is shown once, so a "most used" brand is not repeated in "recent")
  - "Pfizer" and "pfizer " count as one brand (TRIM + case-insensitive collation).
  Read only: no log row (like the other lists of the form).
- `frontend/pages/requestNew.js` `brandSuggest()`: clicking / focusing the brand box opens a list under it with two headings
  "Most used by you" and "Your recent brands", each brand with its number of requests. Typing filters the list; arrow keys +
  Enter pick; Esc closes. Any new brand can still be typed (the list is only a help). If the list cannot load, the box works
  as before. Also on Edit and Repeat.
- CSS `.ss-list li.ss-head`, `.bs-n` (same look as the type of work list).

## Not changed
- Brand stays free text (max 50). Brand Library brands are not added (user choice: own brands only).

## Tests
- API: item 175 block (4 checks: limits + no repeats, most used first, only own brands, sign-in needed).
