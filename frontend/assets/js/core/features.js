// Switches for parts of D-Map that are built but hidden for now. Change to true to show them again.
// item 108 (user, 2026-12-17): "brand library for now mat dikhao, hide rakho, future me use karenge"
export const BRAND_LIBRARY = false;

// item 111 (user, 2026-12-17): "file upload limit 100mb rakhna hai sabhi ke liye". The server checks the same number
// (tenant setting upload.max_file_mb = 100); this one stops a bigger file before it is sent.
export const UPLOAD_MAX_MB = 100;

// item 195 (user 2026-12-28, demo for the manager): a simpler D-Map for the requester (PMT). Projects page: only Projects +
// Pinned (no Tasks / Changes tabs); project page: only Output + Updates; one card per piece of work with its latest version,
// earlier versions folded, and Approve / Ask for changes on the card. The process behind it is the same.
// false = the screens as before (for everyone).
export const PMT_SIMPLE = true;

// item 200 (user 2026-12-28 "whats new bar bar mat dikhao ... for now bandh karo"): the "What's new" window does not open
// by itself. The list stays in the account menu (What's new page). true = the window opens once per new release again.
// item 223 (user 2026-12-31): back ON, but at most once a day (on opening D-Map or at 09:00) and only for a release not seen yet.
export const WHATS_NEW_POPUP = true;
