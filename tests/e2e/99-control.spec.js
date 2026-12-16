'use strict';
// Control: this test expects a WRONG value on purpose. It must fail, or the database checks prove nothing. Run: E2E_CONTROL=1 npx playwright test 99-control
const { test, expect, taskRow } = require('./support/fx'); const F = require('./support/flow');
test('CONTROL a wrong work count is noticed', async () => { test.skip(!process.env.E2E_CONTROL, 'only on request'); const { task } = await F.taskIn('ASSIGNED', { quantity: 2 }); expect(Number((await taskRow(task.id)).quantity)).toBe(3); });
