# Item 174: no word count bar on the request form

Written for: the D-Map team (developer). Status: BUILT 2026-12-24 (0.124.1), no database change, no patch.

## Request (user, 2026-12-24)
"jab request karte hai tab wc-bar nikal do old type lagta hai": remove the word count bar on the request form.

## Built
- `frontend/pages/requestNew.js`: the `span.wc-bar` progress bar (item 152) is no longer drawn.
  The message on the left ("Write at least N words" / "N words more needed" / "Looks good · N words left" /
  "N words too many") and "N words written" on the right stay. The word limits and the red box on a wrong count stay.
- `frontend/assets/css/app.css`: `.wc-bar` rules removed; `.wc-n` keeps the count on the right.

## Tests
- Lint OK. No API change. The user checks the form in the browser.
