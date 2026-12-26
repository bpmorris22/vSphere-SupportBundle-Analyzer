'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp, plain } = require('./helpers/load-app');

const T0 = 1750000000;
const iso = (ep) => new Date(ep * 1000).toISOString();
const DAY = 86400;

/* a login row, `at` seconds after T0 */
const row = (c, at, result, user, ip) => c.mkLogon(T0 + at, iso(T0 + at), result, user, ip || '10.0.0.5', 'ssh', 'auth.log');
const burst = (c, n) => Array.from({ length: n }, (_, i) => row(c, i, 'FAIL', 'root'));

for (const [name, sev] of [['ESXi 7', ''], ['ESXi 8', 'In(38) ']]) {
  test('SSH failures are counted once per attempt, whichever way sshd logs them (' + name + ')', () => {
    const { c } = loadApp();
    const line = (s, m) => `2025-06-01T00:00:0${s}.000Z ${sev}sshd[200]: ${m}`;
    const log = [
      line(1, 'error: PAM: Authentication failure for root from 203.0.113.9'),
      line(1, 'Failed keyboard-interactive/pam for root from 203.0.113.9 port 5 ssh2'),      // same attempt as above
      line(2, 'error: PAM: Authentication failure for root from 203.0.113.9'),
      line(3, 'error: PAM: Authentication failure for illegal user bob from 203.0.113.9'),
      line(4, 'Failed password for invalid user joe from 203.0.113.9 port 5 ssh2'),
      line(5, 'Failed none for root from 203.0.113.9 port 5 ssh2'),                          // a probe, not a guess
      line(6, 'Failed keyboard-interactive/pam for amy from 203.0.113.9 port 5 ssh2'),
      line(7, 'Accepted keyboard-interactive/pam for root from 203.0.113.9 port 5 ssh2'),
    ];
    c.BTYPE = 'esxi';
    c.resolveLog = (r) => (/auth/.test(r[0]) ? r[0] : '');
    c.logLinesRot = (r) => (r ? log : []);
    c.sessFromHostd = () => {};
    c.parseLogons();
    assert.deepStrictEqual(plain(c.LOGON.filter((l) => l.result === 'FAIL').map((l) => l.user)), ['root', 'root', 'bob', 'joe', 'amy']);
    assert.strictEqual(c.LOGON.length, 6);
    assert.ok(c.LOGON.every((l) => l.ip === '203.0.113.9' && l.epoch > 0));
  });
}

test('a login right after a burst is a BREACH', () => {
  const { c } = loadApp();
  c.LOGON = [...burst(c, 40), row(c, 45, 'OK', 'root')];
  c.bfApply();
  assert.strictEqual(c.BF.breaches.length, 1);
  assert.ok(c.LOGON[40].tags.includes('BREACH'));
});

test('one typo months after a burst is neither BURST nor BREACH', () => {
  const { c } = loadApp();
  c.LOGON = [...burst(c, 40), row(c, 90 * DAY, 'FAIL', 'root'), row(c, 90 * DAY + 20, 'OK', 'root')];
  c.bfApply();
  assert.strictEqual(c.BF.bursts.length, 1);
  assert.ok(c.LOGON.slice(0, 40).every((r) => r.bf === 'burst'));
  assert.ok(!c.LOGON[40].bf);
  assert.strictEqual(c.BF.breaches.length, 0);
});

test('a password spray tags only the rows inside its window', () => {
  const { c } = loadApp();
  c.LOGON = [...Array.from({ length: 12 }, (_, i) => row(c, i, 'FAIL', 'u' + i)), row(c, 100 * DAY, 'FAIL', 'u1'), row(c, 20, 'OK', 'u3')];
  c.bfApply();
  assert.ok(c.LOGON.slice(0, 12).every((r) => r.bf === 'spray'));
  assert.ok(!c.LOGON[12].bf);
  assert.strictEqual(c.BF.breaches.length, 1);
});

test('the case window includes both of its days, to the second', () => {
  const { c } = loadApp();
  c.DFROM = 20250601; c.DTO = 20250602;
  const at = (s) => c.inWin(Date.parse(s) / 1000);
  assert.deepStrictEqual([at('2025-05-31T23:59:59Z'), at('2025-06-01T00:00:00Z'), at('2025-06-02T23:59:59Z'), at('2025-06-03T00:00:00Z')], [false, true, true, false]);
  assert.strictEqual(c.inWin(0), false);
  c.DFROM = 0;                                  // the bounds are cached: changing the window must take effect
  assert.strictEqual(at('2025-05-31T23:59:59Z'), true);
  assert.strictEqual(at('2025-06-03T00:00:00Z'), false);
  c.DTO = 0;
  assert.strictEqual(c.inWin(0), true);
});

test('a task is attributed to the latest login before it, within 12 hours', () => {
  const { c } = loadApp();
  const logins = [{ ep: 1000, user: 'a' }, { ep: 2000, user: 'b' }, { ep: 2000, user: 'c' }, { ep: 90000, user: 'd' }];
  const who = (ep) => c.nearestBefore(logins, ep);
  assert.deepStrictEqual([who(999), who(1000), who(1999), who(2000), who(2000 + 12 * 3600), who(2001 + 12 * 3600), who(90000)], ['', 'a', 'a', 'c', 'c', '', 'd']);
  assert.strictEqual(c.nearestBefore([], 5), '');
});
