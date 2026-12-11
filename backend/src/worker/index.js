'use strict';
/*
 * Background worker: outbox (emails ...) + scheduled jobs.
 *   - inside the API process when WORKERS_IN_API=true (default), or
 *   - standalone:  node backend/src/worker/index.js          (loop)
 *                  node backend/src/worker/index.js --once   (one pass, for a
 *                  cPanel cron every minute; safe next to the API process
 *                  thanks to SKIP LOCKED + unique run keys)
 */
const env = require('../config/env');
const outbox = require('./outbox');
const scheduler = require('./scheduler');

let timer = null; let running = false; let stopped = false;

async function pass() {
  if (running) return; running = true;
  try {
    await scheduler.tick();
    let n; let total = 0;
    do { n = await outbox.drain(env.workers.batch); total += n; } while (n === env.workers.batch && total < 500);
  } catch (e) {
    try { await require('../services/audit.service').logError(e, { level: 'error', source: 'worker' }); } catch (_) { /* db down */ }
  } finally { running = false; }
}

function start() {
  stopped = false;
  const loop = async () => { if (stopped) return; await pass(); if (!stopped) timer = setTimeout(loop, env.workers.pollMs); };
  timer = setTimeout(loop, 1000);
  if (timer.unref) timer.unref();
}
function stop() { stopped = true; if (timer) clearTimeout(timer); }

module.exports = { start, stop, pass };

if (require.main === module) {
  (async () => {
    const sequelize = require('../config/database');
    const audit = require('../services/audit.service');
    await sequelize.authenticate();
    await audit.loadCatalog();
    if (process.argv.includes('--once')) {
      await pass();
      await sequelize.close();
      return;
    }
    console.log(`[dmap-worker] polling every ${env.workers.pollMs} ms`);
    require('../utils/startupStatus').worker(); // item 95: mail ON or OFF shown in the terminal
    const loop = async () => { await pass(); setTimeout(loop, env.workers.pollMs); };
    loop();
    process.on('SIGTERM', () => sequelize.close().finally(() => process.exit(0)));
    process.on('SIGINT', () => sequelize.close().finally(() => process.exit(0)));
  })().catch((e) => { console.error('[dmap-worker] failed:', e.message); process.exit(1); });
}
