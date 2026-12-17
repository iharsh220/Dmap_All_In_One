// Switches for parts of D-Map that are built but hidden for now. Change to true to show them again.
// item 108 (user, 2026-12-17): "brand library for now mat dikhao, hide rakho, future me use karenge"
export const BRAND_LIBRARY = false;

// item 111 (user, 2026-12-17): "file upload limit 100mb rakhna hai sabhi ke liye". The server checks the same number
// (tenant setting upload.max_file_mb = 100); this one stops a bigger file before it is sent.
export const UPLOAD_MAX_MB = 100;
