'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { loadApp, plain, ROOT } = require('./helpers/load-app');

/* an app whose bundle holds exactly the logs matching `captured` (null = none) */
function bundle(type, captured) {
  const a = loadApp(), c = a.c;
  c.BTYPE = type;
  c.RANSOM = { ext: null, notes: [] };
  c.NODE = { version: '8.0.3', update: '3', build: '24000000' };
  c.resolveLog = (r) => (captured && captured.test(r[0]) ? r[0] : '');
  c.logLines = () => [];
  c.readMember = () => '';
  c.ransomFileScan = () => [];
  c.vpxdSelectedRels = () => (captured && captured.test('vpxd') ? ['vpxd'] : []);
  return a;
}
const control = (c, name) => c.SECPOST.find((x) => x.name.indexOf(name) === 0).status;
const LOG_CONTROLS = ['SSH access', 'Logons from', 'Failed-login', 'Log integrity'];

for (const [type, logs] of [['esxi', /auth|shell|hostd/], ['vcsa', /auth|websso|vpxd/]]) {
  test('a missing log is n/a, never clear or pass (' + type + ')', () => {
    const { c } = bundle(type, null);
    c.buildIndicators(); c.buildSecurity();
    assert.deepStrictEqual(plain(c.INDIC.filter((x) => x.status === 'clear' && !/Ransom|Log directory/.test(x.name))), []);
    assert.deepStrictEqual(LOG_CONTROLS.map((n) => control(c, n)), ['na', 'na', 'na', 'na']);
  });
  test('with every log captured and quiet, the checks do clear (' + type + ')', () => {
    const { c } = bundle(type, logs);
    c.PERSIST = [c.pfind('Log integrity', 'a', 'clean', 'x')];
    c.buildIndicators(); c.buildSecurity();
    assert.deepStrictEqual(plain(c.INDIC.filter((x) => x.status === 'na' && !/VIB/.test(x.name))), []);
    assert.deepStrictEqual(LOG_CONTROLS.map((n) => control(c, n)), ['pass', 'pass', 'pass', 'pass']);
  });
}

test('evidence found in one log counts even when another is missing', () => {
  const { c } = bundle('esxi', /hostd/);
  c.LOGON = [c.mkLogon(1, 't', 'OK', 'root', '8.8.8.8', 'ssh', 'x')];
  c.buildIndicators();
  assert.strictEqual(c.INDIC.find((x) => /External/.test(x.name)).status, 'hit');
});

test('log integrity: an unreadable log is n/a, an empty one is suspect', () => {
  const { c } = loadApp();
  c.resolveLog = (r) => r[0];
  c.logLines = (r) => (/unreadable/.test(r) ? [] : ['']);        // logLines() returns [] only when the read failed
  c.logIntegrity(['var/log/unreadable.log', 'var/log/empty.log']);
  assert.deepStrictEqual(plain(c.PERSIST.map((p) => p.verdict)), ['na', 'suspect']);
});

test('ESXi syslog target: comments and blank values are not forwarding', () => {
  const { c } = loadApp();
  const target = (text) => { c.readMember = () => text; return c.esxiSyslogTarget(); };
  assert.strictEqual(target(''), null);                                       // not captured
  assert.strictEqual(target('[DEFAULT]\nloghost = <none>\n'), '');
  assert.strictEqual(target('loghost =\nsize = 1024'), '');
  assert.strictEqual(target('#loghost = h\n'), '');
  assert.strictEqual(target('loghost = ssl://h:1514\r\nsize=1'), 'ssl://h:1514');
});

test('rsyslog: only an active forwarding rule counts', () => {
  const { c } = loadApp();
  for (const on of ['*.* @@h:514', '*.* @10.0.0.1', '*.* @(o)[::1]:5', 'action(type="omfwd" target="h")']) assert.ok(c.rsyslogForwards(on), on);
  for (const off of ['# *.* @@h:514', '*.* /var/log/x', '$ActionForwardDefaultTemplate T', 'mail a@b.c']) assert.ok(!c.rsyslogForwards(off), off);
});

test('a systemd drop-in override is listed', () => {
  const { c, setMembers } = loadApp();
  setMembers(['x.service', 'vmon.service.d/evil.conf', 'multi-user.target.wants/sshd.service'].map((n) => 'etc/systemd/system/' + n));
  c.BTYPE = 'vcsa';
  c.readMember = () => '';
  c.buildPersistence();
  const d = c.PERSIST.find((p) => /admin systemd/.test(p.name)).detail;
  assert.match(d, /1 unit/);
  assert.match(d, /1 drop-in override\(s\): vmon\.service\.d\/evil\.conf/);
});

/* ---- CVE verdicts ---- */
function cveHost(build) {
  const a = bundle('esxi', null), c = a.c;
  c.CVEDATA = JSON.parse(fs.readFileSync(path.join(ROOT, 'cve.json'), 'utf8'));
  c.NODE = { version: '7.0.0', update: '0', build };
  a.verdicts = (rule) => { c.buildCves(); return c.CVEDATA.esxi.filter((x) => x.rule === rule).map((x) => c.CVES.find((y) => y.id === x.id).verdict); };
  return a;
}
const only = (list, v) => { assert.ok(list.length); assert.ok(list.every((x) => x === v), v + ' expected: ' + list); };

test('CVE: a configuration that was not captured gives "verify"', () => {
  const { verdicts } = cveHost('16324942');
  only(verdicts('slp'), 'verify');
  only(verdicts('ad'), 'verify');
});
test('CVE: SLP and AD state decide when captured', () => {
  const { c, verdicts } = cveHost('16324942');
  c.readMember = (r) => (/slp/.test(r) ? 'slpd is not running' : /lw-lsa/.test(r) ? 'Failed to query' : '');
  only(verdicts('slp'), 'mitigated');
  only(verdicts('ad'), 'na');
  c.readMember = (r) => (/slp/.test(r) ? 'stats 1' : '');
  only(verdicts('slp'), 'exposed');
});
test('CVE: a newer build is patched whatever the SLP state', () => { only(cveHost('99999999').verdicts('slp'), 'patched'); });

test('CVE: undecided rows make the posture row a warning', () => {
  const { c } = bundle('esxi', null);
  c.CVES = [c.cve('A', 'v', 't', 'verify', 'b'), c.cve('B', 'v', 't', 'patched', 'b')];
  c.secCveRow();
  assert.strictEqual(c.SECPOST[0].status, 'warn');
  assert.match(c.SECPOST[0].detail, /1 undecided.*1 clear/);
});

test('NVD: a build equal to "last affected" is not patched, one equal to "fixed in" is', () => {
  const { c } = bundle('esxi', null);
  const record = (id, bound) => ({ cve: { id, descriptions: [], references: [], affected: [{ affectedData: [{ product: 'ESXi', versions: [{ status: 'affected', version: '8.0', [bound]: 'ESXi80U3-24000000' }] }] }] } });
  c.nodeLine = () => '8.0'; c.nodeUpdate = () => 3; c.nvdApplies = () => true; c.NVD = {};
  const verdict = (host, bound) => {
    c.buildNumOf = () => host; c.CVES = []; c.NVD = {};
    c.nvdMerge({ vulnerabilities: [record('CVE-1', bound)] });
    return c.CVES[0].verdict;
  };
  assert.strictEqual(verdict(24000000, 'lessThan'), 'patched');
  assert.strictEqual(verdict(24000000, 'lessThanOrEqual'), 'review');
  assert.strictEqual(verdict(24000001, 'lessThanOrEqual'), 'patched');
});
