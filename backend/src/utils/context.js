'use strict';
// Per-request context (AsyncLocalStorage): correlation id, tenant, user,
// ip, route. Every log writer reads it so callers never pass it by hand.
const { AsyncLocalStorage } = require('async_hooks');
const crypto = require('crypto');
const als = new AsyncLocalStorage();

const newId = () => crypto.randomUUID();
const run = (ctx, fn) => als.run(ctx, fn);
const get = () => als.getStore() || {};

module.exports = { run, get, newId };
