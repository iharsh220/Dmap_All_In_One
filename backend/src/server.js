'use strict';
const env = require('./config/env');
const sequelize = require('./config/database');
const audit = require('./services/audit.service');
const { createApp } = require('./app');

async function start() {
  await sequelize.authenticate();
  await audit.loadCatalog();
  const app = createApp();
  const server = app.listen(env.port, () => console.log(`[dmap] API listening on :${env.port} (${env.nodeEnv})`));
  await audit.logSafe('SYSTEM.STARTED', { actorType: 'system', metadata: { port: env.port, env: env.nodeEnv, pid: process.pid, workers: env.workers.inApi } });
  const worker = require('./worker');
  if (env.workers.inApi) worker.start();
  require('./services/mailQueue.service').start(); // link emails: BullMQ on Redis (else background send)
  require('./utils/startupStatus').api(); // item 95: mail / worker ON or OFF shown in the terminal

  const stop = async (signal) => {
    console.log(`[dmap] ${signal} - stopping`);
    worker.stop();
    await audit.logSafe('SYSTEM.STOPPED', { actorType: 'system', metadata: { signal, pid: process.pid } });
    server.close(() => sequelize.close().finally(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('unhandledRejection', (e) => audit.logError(e, { level: 'error', source: 'api' }));
  process.on('uncaughtException', async (e) => { await audit.logError(e, { level: 'fatal', source: 'api' }); process.exit(1); });
}

if (require.main === module) start().catch((e) => { console.error('[dmap] failed to start:', e.message); process.exit(1); });
module.exports = { start };
