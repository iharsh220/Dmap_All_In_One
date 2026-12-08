'use strict';
const express = require('express');
const helmet = require('helmet');
const env = require('./config/env');
const requestContext = require('./middleware/requestContext');
const apiLogger = require('./middleware/apiLogger');
const errorHandler = require('./middleware/errorHandler');
const routes = require('./routes');
const frontend = require('./frontend');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.trustProxy);
  app.use(helmet());
  app.use(requestContext);
  app.use(express.json({ limit: '1mb' }));
  app.use(apiLogger);
  // cPanel/Passenger may or may not strip the app path: serve both
  app.use(env.apiBasePath, routes);
  app.use(env.appBasePath + env.apiBasePath, routes);
  frontend.mount(app);
  app.use(errorHandler);
  return app;
}
module.exports = { createApp };
