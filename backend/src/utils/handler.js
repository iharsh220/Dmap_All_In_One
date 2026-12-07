'use strict';
// Wraps an async route: records the route template in the log context and
// forwards errors to the error handler.
const env = require('../config/env');
// canonical template "/api/tasks/:id": the same whether served under /api or /digilabs/dmap/api
const routeOf = (req) => (env.apiBasePath + req.route.path).slice(0, 255);

const wrap = (fn) => async (req, res, next) => {
  try {
    if (req.ctx && req.route) req.ctx.route = routeOf(req);
    const out = await fn(req, res);
    if (out !== undefined && !res.headersSent) res.json(out);
  } catch (e) { next(e); }
};
wrap.routeOf = routeOf;
module.exports = wrap;
