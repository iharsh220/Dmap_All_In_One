'use strict';
const { test, expect, q, one, api, mailsOf, btn, modal, toast, sha, ctrl } = require('./support/fx');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
// sign-in cases: a temporary password on existing users; the original hash is put back at the end
const PW = `T${crypto.randomBytes(9).toString('hex')}1`; const saved = {};
const setPw = async (u, pw = PW) => { if (!saved[u.id]) saved[u.id] = (await one('SELECT password_hash, must_change_password, failed_login_count, locked_until FROM users WHERE id = ?', [u.id]));
  await q('UPDATE users SET password_hash = ?, password_algo = "bcrypt", failed_login_count = 0, locked_until = NULL WHERE id = ?', [await bcrypt.hash(pw, 4), u.id]); };
test.afterAll(async () => { for (const [id, s] of Object.entries(saved)) await q('UPDATE users SET ? WHERE id = ?', [s, id]); });
test.beforeEach(async ({ P }) => { for (const u of [P.art3, P.pmtOther]) { await setPw(u); await q('UPDATE user_sessions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = "logout" WHERE user_id = ? AND revoked_at IS NULL', [u.id]); } });
const signIn = async (page, u, pw) => { await page.goto('login'); await expect(page.locator('#email')).toBeFocused(); await page.locator('#email').fill(u.email); await page.locator('#password').fill(pw); await btn(page, 'Sign in').click(); };
const noPopup = async (page) => { const g = btn(page, 'Got it'); if (await g.isVisible({ timeout: 2500 }).catch(() => false)) await g.click(); };

test('LOG-01 Sign in with the right email and password', async ({ page, P }) => {
  await signIn(page, P.art3, PW); await expect(page.locator('.user-chip')).toContainText(P.art3.name);
  const s = await one('SELECT * FROM auth_events WHERE user_id = ? ORDER BY id DESC LIMIT 1', [P.art3.id]); expect(s.event_code).toBe('AUTH.LOGIN_SUCCEEDED');
  const u = await one('SELECT TIMESTAMPDIFF(SECOND, last_login_at, UTC_TIMESTAMP()) a FROM users WHERE id = ?', [P.art3.id]); expect(u.a).toBeLessThan(60);
  const t = await one('SELECT session_key_hash FROM user_sessions WHERE user_id = ? AND revoked_at IS NULL', [P.art3.id]); expect(t.session_key_hash).toMatch(/^[0-9a-f]{64}$/);
});
test('LOG-02 Sign in with a wrong password', async ({ page, P }) => {
  await signIn(page, P.art3, 'wrong-Passw0rd'); await expect(page.locator('.error-box')).toBeVisible(); await expect(page).toHaveURL(/login/);
  const s = await one('SELECT * FROM auth_events WHERE user_id = ? ORDER BY id DESC LIMIT 1', [P.art3.id]); expect(s.event_code).toBe('AUTH.LOGIN_FAILED'); expect(s.failure_reason).toBe('bad_password');
  expect((await one('SELECT COUNT(*) n FROM user_sessions WHERE user_id = ? AND revoked_at IS NULL', [P.art3.id])).n).toBe(0);
});
test('LOG-03 Many wrong passwords in a row', async ({ page, P }) => {
  for (let i = 0; i < 5; i++) { await signIn(page, P.art3, `wrong-Passw0rd${i}`); await expect(page.locator('.error-box:not(.hidden)')).toBeVisible(); }
  await signIn(page, P.art3, PW); await expect(page.locator('.error-box')).toContainText(/locked/i);
  expect((await one('SELECT COUNT(*) n FROM auth_events WHERE user_id = ? AND event_code = "AUTH.ACCOUNT_LOCKED"', [P.art3.id])).n).toBeGreaterThan(0);
  await q('UPDATE users SET locked_until = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE id = ?', [P.art3.id]);
  await signIn(page, P.art3, PW); await expect(page.locator('.user-chip')).toBeVisible();
});
test('LOG-04 First sign-in with a temporary password', async ({ page, P }) => {
  await q('UPDATE users SET must_change_password = 1 WHERE id = ?', [P.art3.id]); await signIn(page, P.art3, PW);
  // D-036 (the user's decision, B-40): no forced change at the first sign-in; the person can change it in Profile (LOG-08)
  await page.locator('.user-chip').waitFor(); await expect(page).not.toHaveURL(/change-password/);
  await q('UPDATE users SET must_change_password = 0 WHERE id = ?', [P.art3.id]);
});
let resetLink;
const linkIn = (m) => { const raw = m.raw.replace(/=\n/g, '').replace(/=3D/g, '='); const b = raw.match(/https?:\/\/[^\s"'<>]*(?:password|token|set)[^\s"'<>]*/i); return b && b[0].replace(/&amp;/g, '&'); };
test('LOG-06 Forgot password', async ({ page, P }) => {
  const ms = await mailsOf(async () => { await page.goto('login'); await page.getByText('Forgot password?').click(); await page.locator('input[type=email]').fill(P.pmtOther.email);
    await page.locator('form button[type=submit]').click(); await page.waitForTimeout(2500); });
  const m = ms.find((x) => x.to.includes(P.pmtOther.email.toLowerCase())); expect(m, 'reset mail in the inbox').toBeTruthy(); resetLink = linkIn(m); expect(resetLink).toBeTruthy();
  await page.goto(resetLink); await page.locator('input[type=password]').first().waitFor(); await page.waitForTimeout(600); const np = `N${PW}`; for (const x of await page.locator('input[type=password]').all()) await x.fill(np); await page.locator('form button[type=submit]').click(); await page.waitForTimeout(1500);
  expect(await bcrypt.compare(np, (await one('SELECT password_hash h FROM users WHERE id = ?', [P.pmtOther.id])).h), 'new password saved').toBe(true);
  expect((await api(null, 'POST', '/auth/login', { email: P.pmtOther.email, password: PW })).status, 'old password refused').toBe(401);
  // second use of the same link
  await page.goto(resetLink); await page.waitForTimeout(1200); await expect(page.locator('body')).toContainText(/used|expired|not valid|no longer/i);
});
test('LOG-07 Expired reset link', async ({ page, P }) => {
  const ms = await mailsOf(async () => { await api(null, 'POST', '/auth/forgot-password', { email: P.pmtOther.email }); await page.waitForTimeout(2000); });
  const l = linkIn(ms.find((x) => x.to.includes(P.pmtOther.email.toLowerCase()))); await q('UPDATE user_tokens SET expires_at = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE user_id = ? ORDER BY id DESC LIMIT 1', [P.pmtOther.id]);
  await page.goto(l); await expect(page.locator('body')).toContainText(/expired/i); await expect(page.locator('a[href*="forgot-password"]').first()).toBeVisible();
});
const changePw = async (page, P, np) => { await signIn(page, P.art3, PW); await page.locator('.user-chip').waitFor(); await noPopup(page); await page.goto('change-password');
  const f = page.locator('input[type=password]'); await f.first().waitFor(); const n = await f.count(); await f.nth(0).fill(PW); for (let i = 1; i < n; i++) await f.nth(i).fill(np); };
test('LOG-08 Change password from Profile', async ({ page, P }) => {
  const np = `C${PW}`; await changePw(page, P, np); await page.locator('button[type=submit]').last().click(); await page.waitForTimeout(1500);
  expect((await api(null, 'POST', '/auth/login', { email: P.art3.email, password: np })).status).toBe(200);
  expect((await one('SELECT COUNT(*) n FROM auth_events WHERE user_id = ? AND event_code LIKE "AUTH.PASSWORD_CHANGED%"', [P.art3.id])).n).toBeGreaterThan(0);
});
test('LOG-09 Weak password is refused', async ({ page, P }) => {
  const h = async () => (await one('SELECT password_hash h FROM users WHERE id = ?', [P.art3.id])).h;
  await changePw(page, P, 'abc'); const a = await h(); const b = page.locator('button[type=submit]').last(); if (await b.isEnabled()) await b.click(); await page.waitForTimeout(800);
  await expect(page.locator('body')).toContainText(/10 characters|at least 10/i); expect(await h(), 'nothing saved').toBe(a);
});
test('LOG-10 Sign out', async ({ page, P }) => {
  await signIn(page, P.art3, PW); await page.locator('.user-chip').waitFor(); await noPopup(page); await page.goto('tasks'); await page.locator('.user-chip').click(); await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/login/); await page.goBack(); await expect(page).toHaveURL(/login/); await expect(page.locator('#password')).toBeVisible();
  const s = await one('SELECT * FROM user_sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1', [P.art3.id]); expect(s.revoke_reason).toBe('logout');
});
test('LOG-11 Session ends after a long idle time', async ({ page, P }) => {
  await signIn(page, P.art3, PW); await page.locator('.user-chip').waitFor(); await q('UPDATE user_sessions SET last_seen_at = UTC_TIMESTAMP() - INTERVAL 3 DAY WHERE user_id = ? AND revoked_at IS NULL', [P.art3.id]);
  await page.goto('tasks'); await expect(page).toHaveURL(/login/);
});
test('LOG-12 "What\'s new" popup after an update', async ({ page, browser, P }) => {
  await q('UPDATE users SET whats_new_seen = NULL WHERE id = ?', [P.art3.id]); await signIn(page, P.art3, PW); await page.locator('.user-chip').waitFor();
  const g = btn(page, 'Got it'); await g.waitFor({ timeout: 6000 }); await expect(modal(page)).not.toContainText(/Dashboard numbers match/i); await g.click(); await page.waitForTimeout(600);
  const c = await browser.newContext({ baseURL: 'http://127.0.0.1:4010/digilabs/dmap/' }); const p2 = await c.newPage(); await signIn(p2, P.art3, PW); await p2.locator('.user-chip').waitFor(); await p2.waitForTimeout(2500);
  await expect(btn(p2, 'Got it')).toHaveCount(0); await c.close();
});
void toast; void sha; void ctrl;
