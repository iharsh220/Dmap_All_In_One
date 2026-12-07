'use strict';
// One Sequelize instance for the whole API. Sessions run in UTC.
const { Sequelize } = require('sequelize');
const env = require('./env');

const sequelize = new Sequelize(env.db.name, env.db.user, env.db.password, {
  host: env.db.host,
  port: env.db.port,
  dialect: env.db.dialect,          // 'mysql' (mysql2 driver) works against MariaDB 11.4
  timezone: '+00:00',
  logging: env.db.logSql ? (sql) => console.log('[sql]', sql) : false,
  pool: { max: env.db.poolMax, min: 0, idle: 10000, acquire: 30000 },
  dialectOptions: { charset: 'utf8mb4_unicode_ci', dateStrings: true, typeCast: true, supportBigNumbers: true, bigNumberStrings: false },
  define: { underscored: true, timestamps: false },
});

module.exports = sequelize;
