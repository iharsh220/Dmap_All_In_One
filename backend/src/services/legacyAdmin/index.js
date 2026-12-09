'use strict';
// Item 36: services behind the legacy admin panel copy (routes/legacyAdmin.routes.js)
module.exports = {
  common: require('./common.service'),
  overview: require('./overview.service'),
  work: require('./work.service'),
  actions: require('./actions.service'),
  raw: require('./raw.service'),
  leaves: require('./leaves.service'),
};
