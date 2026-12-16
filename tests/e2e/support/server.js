'use strict';
/*
 * Item 104: the app under test. Uses ONLY the local copy (storage/e2e/db.json): .env is not loaded at all.
 * Mail goes to a local SMTP inbox (storage/e2e/mail.jsonl); nothing leaves this machine.
 * Scheduler + outbox run only when a test asks for it (control port, 127.0.0.1 only).
 */
const fs = require('fs'); const path = require('path'); const net = require('net'); const http = require('http'); const os = require('os');
const ROOT = path.join(__dirname, '..', '..', '..');
const OUT = path.join(ROOT, 'storage/e2e');
const PORT = 4010; const CTRL = 4011; const SMTP = 4025;
const info = JSON.parse(fs.readFileSync(path.join(OUT, 'db.json'), 'utf8'));
if (info.host !== '127.0.0.1') throw new Error('the tests run only on the local copy');
const uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'dmap-e2e-up-'));
Object.assign(process.env, { DOTENV_PATH: '/nonexistent/.env', NODE_ENV: 'development', PORT: String(PORT), APP_BASE_PATH: '/digilabs/dmap',
  DB_HOST: info.host, DB_PORT: String(info.port), DB_USER: info.user, DB_PASSWORD: '', DB_NAME: info.db, BCRYPT_ROUNDS: '4',
  LOGIN_RATE_LIMIT_PER_MIN: '100000', API_RATE_LIMIT_PER_MIN: '1000000', WORKERS_IN_API: 'false', UPLOAD_DIR: uploads, REDIS_HOST: '',
  MAIL_DELIVERY_ENABLED: 'true', MAIL_FROM: 'D-Map test <test@dmap.test>', MAIL_ALLOWED_RECIPIENTS: '', LEAVE_CC_EMAIL: '',
  SMTP_HOST: '127.0.0.1', SMTP_PORT: String(SMTP), SMTP_SECURE: 'false', SMTP_USER: '', SMTP_PASSWORD: '',
  FRONTEND_URL: `http://127.0.0.1:${PORT}/digilabs/dmap` });

const MAIL = path.join(OUT, 'mail.jsonl'); fs.writeFileSync(MAIL, '');
net.createServer((s) => {
  let buf = ''; let data = null; let to = [];
  s.write('220 local test inbox\r\n');
  s.on('error', () => {});
  s.on('data', (d) => {
    buf += d.toString('utf8'); let i;
    while ((i = buf.indexOf('\r\n')) >= 0) {
      const l = buf.slice(0, i); buf = buf.slice(i + 2);
      if (data !== null) {
        if (l === '.') { fs.appendFileSync(MAIL, `${JSON.stringify({ at: new Date().toISOString(), to, raw: data })}\n`); data = null; to = []; s.write('250 ok\r\n'); } else data += `${l}\n`;
      } else if (/^EHLO|^HELO/i.test(l)) s.write('250 localhost\r\n');
      else if (/^RCPT TO:/i.test(l)) { to.push((l.match(/<(.*?)>/) || [])[1]); s.write('250 ok\r\n'); }
      else if (/^DATA/i.test(l)) { data = ''; s.write('354 go\r\n'); }
      else if (/^QUIT/i.test(l)) { s.write('221 bye\r\n'); s.end(); } else s.write('250 ok\r\n');
    }
  });
}).listen(SMTP, '127.0.0.1');

(async () => {
  const be = path.join(ROOT, 'backend/src');
  const env = require(path.join(be, 'config/env'));
  if (env.db.host !== '127.0.0.1' || Number(env.db.port) !== Number(info.port) || env.mail.host !== '127.0.0.1') throw new Error('safety check failed: not the local copy');
  await require(path.join(be, 'server')).start();
  const outbox = require(path.join(be, 'worker/outbox'));
  const { JOBS } = { JOBS: require(path.join(be, 'worker/jobs')) };
  const { select } = require(path.join(be, 'utils/db'));
  const scheduler = require(path.join(be, 'worker/scheduler'));
  http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'); let out;
    try {
      if (u.pathname === '/drain') { let n = 0; let k; do { k = await outbox.drain(50); n += k; } while (k); out = { n }; }
      else if (u.pathname === '/job') {
        const [job] = await select('SELECT * FROM scheduled_jobs WHERE code = ?', [u.searchParams.get('code')]);
        if (u.searchParams.get('wr')) { out = await require(path.join(be, 'services/fileExpiry.service')).run({ mode: 'on', workRequestId: Number(u.searchParams.get('wr')), now: new Date(Date.now() + 200 * 864e5) }); res.end(JSON.stringify(out)); return; }
        const now = u.searchParams.get('now') ? new Date(u.searchParams.get('now')) : new Date();
        out = await scheduler.runJob(job, { slot: now, now });
      } else out = { ok: true, uploads };
      res.end(JSON.stringify(out));
    } catch (e) { res.statusCode = 500; res.end(JSON.stringify({ error: e.message, stack: e.stack })); }
  }).listen(CTRL, '127.0.0.1', () => console.log('E2E APP READY'));
  void JOBS;
})().catch((e) => { console.error('E2E APP FAILED', e.message); process.exit(1); });
