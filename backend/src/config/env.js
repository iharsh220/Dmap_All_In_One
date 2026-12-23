'use strict';
// Reads .env once. Only names live here - never real values.
const path = require('path');
require('dotenv').config({ quiet: true, path: process.env.DOTENV_PATH || path.join(__dirname, '..', '..', '..', '.env') });

const int = (v, d) => (v === undefined || v === '' ? d : parseInt(v, 10));
const bool = (v, d) => (v === undefined || v === '' ? d : /^(1|true|yes)$/i.test(v));

const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: int(process.env.PORT, 1010),
  appBasePath: process.env.APP_BASE_PATH || '/digilabs/dmap',
  apiBasePath: process.env.API_BASE_PATH || '/api',
  defaultTenantCode: process.env.DEFAULT_TENANT_CODE || 'alembic',
  trustProxy: int(process.env.TRUST_PROXY, 1),
  db: {
    dialect: (process.env.DB_DIALECT || 'mysql').split(/\s/)[0],
    host: process.env.DB_HOST || '127.0.0.1',
    port: int(process.env.DB_PORT, 3306),
    name: process.env.DB_NAME || 'alembicdigilabs_Digi_dmap_revamp',
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    poolMax: int(process.env.DB_POOL_MAX, 10),
    logSql: bool(process.env.DB_LOG_SQL, false),
    purgeUser: process.env.DB_PURGE_USER || '',
    purgePassword: process.env.DB_PURGE_PASSWORD || '',
  },
  auth: {
    sessionTtlHours: int(process.env.SESSION_TTL_HOURS, 12),
    bcryptRounds: int(process.env.BCRYPT_ROUNDS, 12),
    loginRateLimitPerMin: int(process.env.LOGIN_RATE_LIMIT_PER_MIN, 10),
  },
  apiRateLimitPerMin: int(process.env.API_RATE_LIMIT_PER_MIN, 300),
  frontendUrl: (process.env.FRONTEND_URL || '').replace(/\/$/, ''),
  // extra host names the app is opened on (comma list); email links may use them (utils/appUrl.js)
  appHosts: (process.env.APP_HOSTS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),
  mail: {
    enabled: bool(process.env.MAIL_DELIVERY_ENABLED, false),   // false: emails are SKIPPED (logged), never sent
    host: process.env.SMTP_HOST,
    port: int(process.env.SMTP_PORT, 587),
    secure: bool(process.env.SMTP_SECURE, int(process.env.SMTP_PORT, 587) === 465),
    user: process.env.SMTP_USER,
    password: process.env.SMTP_PASSWORD,
    from: process.env.MAIL_FROM || process.env.SMTP_USER,
    // optional safety net for UAT: comma list; when set, mail goes ONLY to these addresses (others SKIPPED)
    allowList: (process.env.MAIL_ALLOWED_RECIPIENTS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),
    // leave emails: always CC these addresses (comma list, legacy LEAVE_CC_EMAIL); empty = nobody extra
    leaveCc: (process.env.LEAVE_CC_EMAIL || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),
  },
  // item 163: push alerts (PWA). false = no push is ever sent (like MAIL_DELIVERY_ENABLED). Keys: npx web-push generate-vapid-keys
  push: {
    enabled: bool(process.env.PUSH_DELIVERY_ENABLED, false),
    publicKey: (process.env.VAPID_PUBLIC_KEY || '').trim(),
    privateKey: (process.env.VAPID_PRIVATE_KEY || '').trim(),
    // contact for the push services: mailto:someone@domain or the https app address (FRONTEND_URL when empty)
    subject: (process.env.VAPID_SUBJECT || '').trim(),
  },
  workers: {
    inApi: bool(process.env.WORKERS_IN_API, true),          // run outbox + scheduler inside the API process
    pollMs: int(process.env.WORKER_POLL_MS, 5000),
    batch: int(process.env.WORKER_BATCH, 20),
  },
  // link emails (sign-up, forgot password, invite) go through a BullMQ queue on Redis; empty REDIS_HOST = background send without Redis
  redis: {
    host: process.env.REDIS_HOST || '',
    port: int(process.env.REDIS_PORT, 6379),
    password: process.env.REDIS_PASSWORD || '',
  },
  // uploaded files live here (relative paths are from the project root); never inside a public web folder
  legacy: { dbName: process.env.LEGACY_DB_NAME || 'alembicdigilabs_Digi_dmap', uploadDir: process.env.LEGACY_UPLOAD_DIR || '' }, // item 59
  uploadDir: path.resolve(path.join(__dirname, '..', '..', '..'), process.env.UPLOAD_DIR || './storage/uploads'),
};
env.isProd = env.nodeEnv === 'production';
env.isTest = env.nodeEnv === 'test';
module.exports = env;
