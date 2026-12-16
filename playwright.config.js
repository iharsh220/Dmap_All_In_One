'use strict';
// Item 104: E2E tests. 1) node tests/e2e/support/copy-db.js (keeps running)  2) npm run test:e2e
const { defineConfig } = require('@playwright/test');
module.exports = defineConfig({
  testDir: 'tests/e2e', testMatch: '**/*.spec.js', outputDir: 'storage/e2e/artifacts',
  fullyParallel: false, workers: 1, retries: 0, timeout: 120000, expect: { timeout: 10000 },
  // --list must not overwrite the report of the last run
  reporter: process.argv.includes('--list') ? 'list' : [['list'], ['html', { outputFolder: 'storage/e2e/report', open: 'never' }], ['json', { outputFile: 'storage/e2e/results.json' }]],
  use: { baseURL: 'http://127.0.0.1:4010/digilabs/dmap/', channel: 'chrome', viewport: { width: 1366, height: 850 }, actionTimeout: 12000,
    locale: 'en-IN', timezoneId: 'Asia/Kolkata', screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  webServer: { command: 'node tests/e2e/support/server.js', url: 'http://127.0.0.1:4011/', timeout: 60000, reuseExistingServer: true, stdout: 'ignore', stderr: 'pipe' },
});
