# Item 56: Comments list + comments in search

Asked by the user on 2026-12-10:
- "isme comments bhi search me de sakte ho" (add comments to the universal search).
- "maine comments kare hai ya fir kisi ne bhi comments kare hai, vo pata nai chal raha konse projects par comments aaye. Comments list aaye, comment ke click par projects ke comments dikhenge, ya fir profile me hi tab dedo." Nobody can see which projects got comments, or which comments they wrote themselves. The user wants a list of comments, where a click opens that project's comments; a Profile tab is fine for this.

## Decisions
1. **New Profile tab "Comments"**, after My details. The account menu also has a **Comments** link (`/profile#comments`).
   - Three filters:
     - **On my work** (opens first): comments by others on projects I raised, tasks given to me, or threads I wrote in.
     - **All**: every comment I can read.
     - **Written by me**
   - Each row shows the author, time, an Internal tag, the first 400 characters, and which project or task it is on. Newest first, 30 at a time, with "Load older comments".
   - A click opens the project or task page at that comment: `#comment-<id>`, scrolled into view and highlighted for a moment.
2. **Search** gets a 5th group, **Comments**: it searches the comment text and opens the comment the same way.
3. **Rules: the same as the comment thread on the page.**
   - comment.view must cover the project (request comments) or the task (task comments; artists only their tasks, and request comments only of projects where they have a task).
   - Internal comments are for the creative side only (comment.view_internal). Hidden comments are left out.
   - A PMT sees artists as "Creative team".
4. **Log:** opening the list logs `DATA.REPORT_VIEWED` (report `comments_feed`, already in the catalog). Search logs as before, now with a comments count.

## Built
- API `GET /me/comments?view=to_me|all|mine&limit&offset` (`services/commentFeed.service.js`, route in `me.routes.js`).
- `GET /search` now also returns `comments[]` (type `comments` too).
- Frontend:
  - Profile tab (`pages/profile.js`, `commentsTab`);
  - search group (`components/search.js`);
  - opening at a comment (`components/comments.js`);
  - account-menu link;
  - CSS `.cm-*` in theme.css.
- Tests: 9 new checks. API 871/871, DB 52/52.
- No DB change, no patch.

## Unread count (item 58, user 2026-12-10: "comments par bhi dedo unread count") ✅
- Table `comment_reads` (migration 017, patch `2026-12-10_comment_reads.sql`). Read markers per user:
  - 0/0 = everything up to an id (made on first use, so old comments never count; moved by "mark all read");
  - wr/0 = a project thread;
  - wr/task = a task thread.
- Unread = view "to_me" comments newer than every marker.
- Badges:
  - Profile menu item (sidebar + phone bottom menu);
  - account menu "Comments";
  - Comments tab count.
- In the list: "New" tag + light background.
- Opening the Comments tab = mark all read (POST `/me/comments/read`). Opening a project / task comment thread marks that thread.
- Log `COMMENT.READ` (only when the marker moves).
- Tests: 8 new checks. API 883/883, DB 52/52.
