'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp, plain } = require('./helpers/load-app');

/* ---- discovery ---- */
test('an archive is skipped only when the folder beside it really holds the bundle', () => {
  const { c } = loadApp();
  const tree = { 'c:\\f': { files: ['a.tgz', 'b.tgz'], subs: ['a', 'b'] }, 'c:\\f\\a': { files: [], subs: [] }, 'c:\\f\\b': { files: ['inner.tgz'], subs: [] } };
  const folder = (p) => {
    const d = tree[p.toLowerCase()];
    return { Path: p, Name: p.split('\\').pop(), Files: d.files.map((n) => ({ Name: n, Path: p + '\\' + n, Size: 9 })), SubFolders: d.subs.map((n) => folder(p + '\\' + n)) };
  };
  c.fsObj = () => ({ FolderExists: (p) => p.toLowerCase() in tree, FileExists: () => false, GetFolder: folder });
  c.isReparsePoint = () => false;
  assert.deepStrictEqual(plain(c.discoverBundles('c:\\f')).sort(), ['c:\\f\\a.tgz', 'c:\\f\\b\\inner.tgz']);
});

/* ---- one bundle ---- */
const STAGES = ['buildInventory', 'extractKeyFilesToc', 'parseNode', 'warmViews', 'parseMaint', 'parseLogons', 'bfApply', 'parseActions', 'buildTimeline', 'sweepIocs', 'ransomScan',
  'buildIndicators', 'buildCves', 'buildPersistence', 'parseNetwork', 'finalizeSessions', 'parseUsersV', 'buildPersistAccounts', 'buildSecurity', 'parseVms', 'parseVmEvents',
  'buildSpec', 'writeRunInfo', 'amendRunInfo', 'writeAnalysisOutputs', 'touchOutputLock', 'saveSnapshot'];
function host() {
  const { c } = loadApp();
  for (const f of STAGES) c[f] = () => {};
  c.resolveBundleDesc = (p) => (p === 'empty' ? { bad: 'empty', host: 'he' } : p === 'other' ? null : { path: p, mode: 'toc', archive: p, host: 'h1' });
  c.bindSourceCache = () => true;
  c.fleetBase = () => 'c:\\f';
  c.snapSig = () => ({}); c.loadSnapshot = () => null;
  c.readTocSync = (p) => { c.TOC = [{ rel: 'x', size: 1 }]; if (p === 'cut') c.TOC_PARTIAL = 'extractor exited 1'; return p !== 'damaged'; };
  c.detectType = () => { c.BTYPE = /^(cut|esx-)/.test(c.ARCHIVE) ? '' : 'esxi'; };
  c.snapshotHost = (h, p) => ({ host: h, srcPath: p, outdir: c.LASTOUTDIR });
  c.FLEET_DIRS = {};
  return c;
}
test('two captures of one host get their own output folders, the same ones on every run', () => {
  const run = () => { const c = host(); return ['d:\\1\\a.tgz', 'd:\\2\\b.tgz', 'd:\\1\\a.tgz'].map((p) => c.processHostSync(p).outdir); };
  const [a, b, again] = run();
  assert.strictEqual(a, 'c:\\f\\h1');
  assert.match(b, /h1_[0-9a-f]{8}$/);
  assert.strictEqual(again, a);
  assert.deepStrictEqual(run(), [a, b, a]);
});
for (const p of ['empty', 'damaged', 'cut', 'esx-foo-support.tgz']) {
  test('an unreadable bundle is reported as failed with a reason: ' + p, () => {
    const r = host().processHostSync(p);
    assert.ok(r && r.failed && r.why);
  });
}
test('a file that is no bundle is skipped', () => { assert.strictEqual(host().processHostSync('other'), null); });
test('a lost lock or an uncleared cache fails the host', () => {
  let c = host(); c.LOCK_LOST = true;
  assert.ok(c.processHostSync('z').failed);
  c = host(); c.bindSourceCache = () => false;
  assert.ok(c.processHostSync('z').failed);
});

/* ---- a whole scan ---- */
const rec = (name, x) => Object.assign({
  host: name, type: 'ESXi', btype: 'esxi', version: '8', build: '1', users: [], iocList: [], extIps: [], indicList: [], risk: 0, opTasks: {}, flagged: [], clusterMembers: [], clusterUuid: '',
  srcPath: 'd:\\' + name, logons: 0, actions: 0, keyPresent: 1, keyTotal: 1, keyMiss: 0, logonFlagged: 0, logonExt: 0, actFlagged: 0, persistFlagged: 0, indicHits: 0, cveFlag: 0, iocHits: 0,
}, x);
const ev = { when: 't', kind: 'k', detail: 'd', score: 3, ep: 1 };
function scan() {
  const a = loadApp(), c = a.c;
  const results = {
    A: () => rec('h1', { srcPath: 'd:\\A', users: ['root', 'constructor'], indicList: ['X'], flagged: [ev, ev] }),
    B: () => rec('H1', { srcPath: 'd:\\B', indicList: ['X'], flagged: [ev] }),                        // second capture of h1
    C: () => rec('h2', { users: ['constructor', 'toString'], iocList: ['valueOf'], indicList: ['X'] }),
    D: () => { throw new Error('boom'); },
    E: () => null,
    F: () => ({ failed: true, path: 'F', host: 'hf', why: 'lock <b>' }),
  };
  c.processHostSync = (p) => results[p]();
  c.fleetBase = () => 'c:\\f'; c.launchFile = () => {}; c.showEl = () => {};
  c.FLEET = []; c.FLEET_HOSTS = {}; c.FLEET_FAILED = []; c.FLEET_I = 0; c.FLEET_CANDS = Object.keys(results);
  c.FLEET_RID = c.RUNID; c.FLEET_RUN = true; c.BUSY = true;
  for (let i = 0; i <= c.FLEET_CANDS.length; i++) c.fleetStep();
  return a;
}
test('the roster keeps every capture and shows failures', () => {
  const { c, $, status } = scan();
  assert.strictEqual(c.FLEET.length, 3);
  assert.strictEqual(c.fleetFailedHosts(), 2);
  assert.ok(!c.BUSY && !c.FLEET_RUN);
  assert.match(status[status.length - 1], /^err\|.*2 host\(s\) \(3 captures\), 2 NOT ANALYSED/);
  const html = $('fleetTbl').innerHTML;
  for (const re of [/NOT ANALYSED/, /capture 1 of 2/, /capture 2 of 2/, /lock &lt;b&gt;/, /boom/]) assert.match(html, re);
});
test('correlation copes with accounts and IOCs named like object members', () => {
  const { c, $ } = scan();
  const links = c.correlate();
  assert.strictEqual(links.userMap['#constructor'].hosts.length, 2);
  assert.strictEqual(links.iocMap['#valueOf'].length, 1);
  c.renderCorrelation();
  const html = $('corrBody').innerHTML;
  assert.match(html, />constructor</);
  assert.doesNotMatch(html, />#[a-zA-Z0-9.]/);
  assert.strictEqual(c.fleetFlagged().length, 2);          // same event in two captures of one host is one event
});
test('the fleet report and CSV include the failures', () => {
  const { c, findFile } = scan();
  c.fleetReport(); c.fleetExport();
  const html = findFile(/fleet_report/);
  for (const re of [/Not analysed/, /NOT ANALYSED/, /skipped/, />constructor</]) assert.match(html, re);
  const csv = findFile(/roster_/).split('\r\n').map((l) => l.split(',').length);
  assert.strictEqual(csv.length, 7);
  assert.ok(csv.every((n) => n === csv[0]), 'uneven columns: ' + csv);
});
test('the scan stops when another run has started', () => {
  const { c } = scan();
  c.RUNID++; c.FLEET_I = 0; c.fleetStep();
  assert.strictEqual(c.FLEET_I, 0);
});
