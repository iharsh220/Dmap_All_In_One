'use strict';
// one small real PNG for the upload cases
const fs = require('fs'); const path = require('path'); const os = require('os'); const zlib = require('zlib');
const PNG = path.join(os.tmpdir(), 'e2e-work.png'); { const crcT = [...Array(256)].map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; }); const crc = (b) => { let c = ~0; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (~c) >>> 0; };
  const ch = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const b = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(b)); return Buffer.concat([l, b, c]); }; const h = Buffer.alloc(13); h.writeUInt32BE(300, 0); h.writeUInt32BE(200, 4); h[8] = 8; h[9] = 2; fs.writeFileSync(PNG, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ch('IHDR', h), ch('IDAT', zlib.deflateSync(Buffer.alloc(200 * 901, 120))), ch('IEND', Buffer.alloc(0))])); }
module.exports = { PNG };
