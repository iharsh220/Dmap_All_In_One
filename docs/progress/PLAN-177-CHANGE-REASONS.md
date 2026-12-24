# Item 177: change reasons report

Written for: the D-Map team (developer). Status: BUILT 2026-12-24 (0.127.0), no database change, no patch.

## Request (user, 2026-12-24)
Idea D of the management list: why are changes asked, by brand / division / artist. Decisions:
- only DONE changes, filtered by the completed date (End Date)
- all three kinds of changes, with a filter "Asked by": Requester review, Requester after completion, Manager
- same page style and access as the brand report (Super Admin all, managers / leads their team)

## Rules
- A row = a change (V2, V3 ...) with an end date that is not cancelled.
- Change types = the types chosen on the change (`change_request_types`); a change with 2 types counts once under each type
  in "By change type"; a change without a type = "Type not given" (often old D-Map rows).
- Asked by = `change_requests.origin`: pmt_review = Requester review, post_completion = Requester after completion,
  manager_initiated = Manager.
- Artist (work changed) = who did the round before the change; Done by = who did the change.
- Reason = the text typed when the change was asked (first 300 letters).

## Built
- `backend/src/services/legacyAdmin/changeReasons.service.js`, routes `GET /datatable/admin/change-reasons/data` + `/export`,
  page `frontend/admin/change-reasons.html`, menu Reports > Change reasons.
- Page: 4 tables (By change type, By brand, By artist, By division; click a name = search the list), cards (done changes,
  requester review, after completion, asked by the manager; click = filter), the list of done changes, Download Excel.
- Excel: one sheet per breakdown + "Changes", same filters as the page.
- Logs: DATA.REPORT_VIEWED, DATA.REPORT_EXPORTED (resource change_reasons).

## Tests
- API: item 177 block (rows = database, sums, types from the change, Asked by filter, manager scope, artist 403, Excel + log).
