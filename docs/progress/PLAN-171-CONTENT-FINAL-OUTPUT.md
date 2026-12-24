# Item 171: "Is content the final output?" on the request form

Written for: the D-Map team (developer). Status: BUILT 2026-12-24 (0.122.0), no database change, no patch.

## Request (user, 2026-12-24)
"When requester selects content for work type, system should alert in a pop-up asking if this is the final output they need or
is the final output a video/art/web link then please send request to them, Digilabs respective vertical manager will route the
sub requests internally."

## Built
- `frontend/pages/requestNew.js`: choosing a type of work whose name starts with "Content" (today: "Content Writing") opens a window:
  - title "Is content the final output you need?"
  - text: if the final output is a video, an art / design or a web link, send the request for that type of work (the other
    types are named: Design & Graphics, Video & Animation, Web & Digital Solutions); the Digilabs manager of that vertical routes
    the content part internally.
  - "Yes, I need only the content" keeps it; "No, choose another type of work" (or closing the window) clears the type of work
    and puts the cursor back in the box.
- Not asked when a request is opened for editing / repeated with Content already chosen (only when the person picks it).
- Found by name: if the admin renames the type so that it no longer starts with "Content", the window stops.
- The answer is not stored or logged (nothing is saved until the request is sent; the request itself is logged as before).
