'use strict';
/*
 * Mail queue for link emails (sign-up, forgot password, invite) - user 2026-12-09: the button must not wait for SMTP.
 *  - REDIS_HOST set   -> BullMQ queue "dmap-mail" on Redis; the worker runs inside the API process (concurrency 3).
 *  - no Redis / down  -> sent in the background of this process with the same tries.
 *  - NODE_ENV=test    -> sent at once (the tests read the email).
 * Tries: 5, waiting 30 s, 1 min, 2 min, 4 min. The job is removed from Redis when done or given up
 * (it carries a one-time link). Every result logged: NOTIFICATION.SENT / NOTIFICATION.FAILED / NOTIFICATION.DEAD (+ error_logs).
 * Notification emails (task, project, alerts) keep the DB outbox (D-026): queued, retried, listed in admin Jobs.
 */
const env = require('../config/env');
const mail = require('./mail.service');
const audit = require('./audit.service');

const TRIES = 5;
const FIRST_DELAY_MS = 30000;
const QUEUE = 'dmap-mail';
let queue = null; let worker = null; let conns = []; let redisReady = false;

const redisOpts = () => ({ host: env.redis.host, port: env.redis.port, password: env.redis.password || undefined,
  maxRetriesPerRequest: null, connectTimeout: 3000, retryStrategy: (n) => Math.min(n * 2000, 30000) });

async function deliver(job, via) {
  const r = await mail.send(job.to, job.msg, job.opts || {});
  await audit.logSafe('NOTIFICATION.SENT', { tenantId: job.log.tenantId, userId: job.log.userId, entityType: 'user', entityId: job.log.userId,
    metadata: { kind: job.log.kind, to: mail.mask(job.to), message_id: r.messageId, via, attempt: job.attempt || 1 } });
}
async function failed(job, e, attempt, final) {
  await audit.logSafe(final ? 'NOTIFICATION.DEAD' : 'NOTIFICATION.FAILED', { tenantId: job.log.tenantId, userId: job.log.userId, entityType: 'user',
    entityId: job.log.userId, outcome: 'failure', metadata: { kind: job.log.kind, to: mail.mask(job.to), attempt, of: TRIES,
      smtp_code: e.responseCode || null, error: String(e.message || e).slice(0, 200) } });
  if (final) await audit.logError(e, { level: 'warn', source: 'worker' });
}

// background send (no Redis): retry with growing waits
function background(job, attempt = 1) {
  deliver({ ...job, attempt }, 'background').catch(async (e) => {
    const final = attempt >= TRIES;
    await failed(job, e, attempt, final);
    if (!final) setTimeout(() => background(job, attempt + 1), FIRST_DELAY_MS * 2 ** (attempt - 1)).unref();
  });
}

// called once at API start (server.js)
function start() {
  if (!env.redis.host || env.nodeEnv === 'test' || queue) return;
  try {
    const { Queue, Worker } = require('bullmq');
    const IORedis = require('ioredis');
    const qc = new IORedis(redisOpts()); const wc = new IORedis(redisOpts());
    conns = [qc, wc];
    let warned = false;
    qc.on('ready', () => { redisReady = true; warned = false; });
    qc.on('error', (e) => { redisReady = false; if (!warned) { warned = true; audit.logError(e, { level: 'warn', source: 'worker' }); } });
    queue = new Queue(QUEUE, { connection: qc });
    worker = new Worker(QUEUE, async (j) => deliver({ ...j.data, attempt: j.attemptsMade + 1 }, 'redis'), { connection: wc, concurrency: 3 });
    worker.on('failed', (j, e) => { if (j) failed(j.data, e, j.attemptsMade, j.attemptsMade >= TRIES); });
    worker.on('error', () => {});
  } catch (e) { queue = null; audit.logError(e, { level: 'warn', source: 'worker' }); }
}

async function stop() {
  await Promise.allSettled([worker && worker.close(), queue && queue.close()]);
  conns.forEach((c) => c.disconnect()); queue = null; worker = null; conns = []; redisReady = false;
}

/*
 * enqueue(to, msg {subject, html, text}, opts {topic, cc}, log {tenantId, userId, kind})
 * -> { via: 'redis' | 'background' | 'inline' }. Only 'inline' (tests) can throw an SMTP error.
 */
async function enqueue(to, msg, opts, log) {
  const job = { to, msg, opts: opts || {}, log: log || {} };
  if (env.nodeEnv === 'test') { await mail.send(to, msg, job.opts); return { via: 'inline' }; }
  if (queue && redisReady) {
    try {
      await queue.add('send', job, { attempts: TRIES, backoff: { type: 'exponential', delay: FIRST_DELAY_MS }, removeOnComplete: true, removeOnFail: true });
      return { via: 'redis' };
    } catch (_) { /* Redis went away: fall back below */ }
  }
  setImmediate(() => background(job));
  return { via: 'background' };
}

const status = () => ({ redisConfigured: Boolean(env.redis.host), redisReady, queue: queue ? QUEUE : null });

module.exports = { start, stop, enqueue, status, TRIES };
