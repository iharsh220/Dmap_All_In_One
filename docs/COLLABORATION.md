# Comments and files (phase 2, session 3, 2026-12-07)

Comments and attachments on a work request or a task.
Code:
- `backend/src/routes/collab.routes.js`;
- services: `comment.service.js`, `attachment.service.js`, `collabAccess.service.js`.

Tables (from phase 1): `comments`, `comment_versions`, `attachments`.

## Who may see what
- The permission (`comment.view`, `attachment.upload` …) must cover the work request's scope, the same rule as for the request itself (RBAC.md).
- An artist with a division grant only reaches tasks they are or were assigned to. On a request, they must have a task in it.
- **Creative side** means anyone who holds `comment.view_internal` on the record: manager, creative lead, artist, auditor, admin. Only the creative side:
  - sees and posts **internal** comments;
  - sees files that were **not shared with PMT**.
- **PMT** sees comments for all parties, its own uploads, and the files a manager shared with PMT.

A record the user may not see answers `404`, so its existence is not revealed. A missing permission answers `403` and writes a `SECURITY.*` row.

## Comments

| Method | Path | Body | Notes | Event |
|---|---|---|---|---|
| GET | `/work-requests/:id/comments` | `?taskId=` or `?scope=request` | `{ items, canPostInternal, canModerate }` | - |
| GET | `/tasks/:id/comments` | | | - |
| POST | `/work-requests/:id/comments` | `body*, visibility (all_parties/internal), parentCommentId, taskId` | `201`. Notifies the other parties (bell + outbox for mail). An internal comment never notifies PMT. A reply to an internal comment is internal. | `COMMENT.CREATED` |
| POST | `/tasks/:id/comments` | same | Linked to the task's current revision | `COMMENT.CREATED` |
| PATCH | `/comments/:publicId` | `body*` | Author only. The old text goes to `comment_versions`; a DB trigger enforces this. | `COMMENT.EDITED` (before/after) |
| GET | `/comments/:publicId/history` | | Current text + every earlier version | - |
| POST | `/comments/:publicId/hide` | `reason*` | Needs `comment.moderate` (manager). The row stays; others see `body: null, hidden: true`. | `COMMENT.HIDDEN` |

Comments are never deleted. Maximum length is 5000 characters.

## Files

- **Artists of one project (item 221, user 2026-12-31):** every artist with a task in the project (also from a sister vertical) sees, previews and downloads the files and delivered links of ALL its tasks, each with the uploader's name. Read only: the other tasks still do not open, and no pins, comments, sharing or uploads on them. Files still in the "Submit work" window stay with their uploader until submitted. An artist with no task in the project gets nothing. Downloads are logged as before.

| Method | Path | Body | Notes | Event |
|---|---|---|---|---|
| POST | `/work-requests/:id/attachments` | multipart: `file*`, `purpose`, `taskId`, `changeRequestId`, `commentId` | `201` `{ id, publicId, name, size, mimeType, purpose, sharedWithPmt, downloadPath }` | `ATTACHMENT.UPLOADED` |
| POST | `/tasks/:id/attachments` | multipart: `file*`, `purpose`, `submissionId`, `changeRequestId`, `commentId` | | `ATTACHMENT.UPLOADED` |
| GET | `/work-requests/:id/attachments` | `?taskId=` | Lists the request's files and its tasks' files, filtered by visibility | - |
| GET | `/tasks/:id/attachments` | | | - |
| GET | `/attachments/:publicId/download` | | Streams the bytes | `DATA.ATTACHMENT_DOWNLOADED` |
| POST | `/attachments/:publicId/share` / `unshare` | | `attachment.share_with_pmt` (manager, lead). Sharing notifies the requester. | `ATTACHMENT.SHARED_WITH_PMT` / `UNSHARED` |
| DELETE | `/attachments/:publicId` | `reason*` (max 200) | Soft delete, at any step. Item 226: allowed for the uploader (requester, artist, manager: own files, also delivered ones), for the manager / lead / head of the task on an artist's file, or with `attachment.delete` (admin). The only file of a delivery without a link cannot be deleted (409 `LAST_FILE`: change it instead). Bell to the people working on it. | `ATTACHMENT.DELETED` |
| POST | `/attachments/:publicId/replace` | multipart `file*` + `reason*` (or `X-Upload-Id`) | Item 226 "Change file": same rights as delete, checked before any byte is received. The new file is a new row with the same project, task, version, delivery, change, comment, purpose and sharing; the old row is soft-deleted (`delete_reason` = `Changed: <reason>`). Same upload checks as any file. Bell to the people working on it. | `ATTACHMENT.DELETED` (old, `after.replaced_by`) + `ATTACHMENT.UPLOADED` (new, `after.replaces`) |

Files are addressed by `publicId` (UUID) only, so ids cannot be guessed one after another.

**Purpose** by side:
- PMT: `pmt_upload` (default), `request_brief`, `change_reference`. PMT uploads are shared with PMT automatically.
- Creative: `other` (default), `submission`, `comment`, `change_reference`.

### Upload checks (in this order)
1. Permission and scope are checked **before** any byte is received.
2. Size: tenant setting `upload.max_file_mb` (default 500), enforced while receiving. Too large → `413`.
3. Extension: must be in `upload.allowed_extensions` (pdf, png, jpg, …, zip, psd, ai, indd, office files, html, txt).
4. Content: the first bytes must match the extension. For example, a `.pdf` must start with `%PDF`, a `.png` with the PNG signature, and office files must be zip. Executables (`MZ`, ELF, Mach-O, `#!`) are refused whatever their name.
5. Purpose and links: the submission must belong to the task; the change request and the comment must belong to the request.

Each refusal answers `422` / `413` with `UPLOAD_BLOCKED`, writes `SECURITY.UPLOAD_BLOCKED` and `ATTACHMENT.UPLOAD_FAILED`, and deletes the temporary file.

### Storage
- Bytes go to `UPLOAD_DIR` (`.env`, default `./storage/uploads` in the project, already in `.gitignore`). **It must not be inside `public_html`**: files are only reachable through the API, which checks permissions.
- Key: `t{tenant}/wr{request}/{yyyy}/{mm}/{uuid}.{ext}`. The user's file name is never used on disk; it is kept in the DB (`original_name`, cleaned).
- `sha256` is stored and sent back as the `X-Checksum-SHA256` header on download. A DB trigger makes the identity of an uploaded file (key, checksum, name, request, submission) unchangeable.
- Download:
  - always sent with `Content-Disposition: attachment` and `nosniff`;
  - SVG / HTML are sent as `application/octet-stream`, so the browser never runs them;
  - the path must resolve inside `UPLOAD_DIR`, else `400` + `SECURITY.PATH_TRAVERSAL`;
  - a missing file answers `404` and writes `error_logs`.
- A delete is soft: the bytes stay on disk until the retention job (workers, phase 2d).
- Not done yet: virus scanning (`scan_status` stays `not_scanned`) and S3 / Azure drivers (the column exists). Both can be added later without API changes.

### File expiry (item 60, v0.55.0)
- 60 days (`files.expire_days`) after a project ends (COMPLETED / CANCELLED / REJECTED), the daily job `file_expiry` deletes the bytes of all its files. The row stays: name, size, uploader, `expired_at`.
- A file uploaded after the end counts from its own upload. A reopened project has no expiry until it ends again.
- Lists: each file has `expired` and `expires_at` (null while the project is open). `GET /work-requests/:id` has `files_expiry` { ended_at, expires_at, days_left, files_live, files_expired, active }.
- Download / preview of an expired file: `410 FILE_EXPIRED`.
- `POST /attachments/:publicId/request-file` {note?}: anyone who can see the file asks the managers (in-app + email, `ATTACHMENT.FILE_REQUESTED`); 422 `FILE_NOT_EXPIRED` for a live file. The manager restores it by uploading it again.
- Starts as a dry run (`files.expire_mode`), see WORKERS.md.

## Tests
- `npm run test:api`: 187 checks in total, 49 of them for comments and files.
- What is checked:
  - visibility for PMT / creative side / unassigned artist / other division;
  - internal comments never reach PMT;
  - threads, edit by author only, edit history, hide by moderator only;
  - pdf / png upload, sha256 + random key on disk;
  - refusals: renamed exe, extension, content mismatch, no file, size, plus logs and no temp files left;
  - PMT purpose limits;
  - download: same bytes, attachment header, logged;
  - share by manager only, with notification;
  - svg served as octet-stream;
  - soft delete;
  - submission files kept;
  - path traversal blocked.
- Postman: folder `08 Comments + Files`, scenario **G** (comments). Uploads in Postman need a file picked by hand.
