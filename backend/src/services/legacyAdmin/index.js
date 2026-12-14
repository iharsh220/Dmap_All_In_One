'use strict';
// Item 36: services behind the legacy admin panel copy (routes/legacyAdmin.routes.js)
module.exports = {
  common: require('./common.service'),
  overview: require('./overview.service'),
  work: require('./work.service'),
  actions: require('./actions.service'),
  raw: require('./raw.service'),
  leaves: require('./leaves.service'),
  workReport: require('./workReport.service'),
  master: require('./master.service'),
  weekly: require('./weeklyReport'),
  manage: require('./manage.service'),
  mainReport: require('./mainReport.service'), // item 89
  costReport: require('./costReport.service'), // item 79
  firstTimeRight: require('./firstTimeRight.service'), // item 81
};
