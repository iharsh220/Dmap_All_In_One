'use strict';
const { test, expect, q, one, btn, modal, write, openWr, tracked, mailsOf, wrRow, loadPeople } = require('./support/fx');
const { DESC, uniq, typeFor, taskIn } = require('./support/flow');
test('SMOKE-01 people and local inbox', async ({ P }) => {
  for (const k of ['pmt', 'pmtMate', 'pmtOther', 'mgr', 'lead', 'art', 'art2', 'art3', 'vMgr', 'vArt', 'wMgr', 'wArt', 'sMgr', 'sArt', 'admin']) expect(P[k], k).toBeTruthy();
  console.log(Object.entries(P).filter(([k]) => k !== 'div').map(([k, u]) => `${k}=#${u && u.id}/div${u && u.division_id}`).join(' '));
});
test('SMOKE-02 set-up flow reaches COMPLETED', async () => { const { task, wr } = await taskIn('COMPLETED'); expect(task.status).toBe('COMPLETED'); expect(wr.status).toBe('COMPLETED'); });
