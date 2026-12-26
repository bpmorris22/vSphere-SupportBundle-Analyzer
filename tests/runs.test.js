'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp } = require('./helpers/load-app');

/* ---- output-folder lock ---- */
function ready(input) {
  const a = loadApp(), c = a.c;
  a.$('outDir').value = 'c:\\out'; a.$('hostName').value = 'esx1'; a.$('inPath').value = input;
  c.TAR = 'tar.exe'; c.OUT_TOUCHED = true;
  c.pidAlive = (p) => Number(p) === 4242;
  c.bindSourceCache = () => true;
  a.locked = () => !!c.LOCK_HELD || Object.keys(a.dirs).some((d) => /\.run\.lock/.test(d));
  return a;
}
const refused = {
  'a mistyped path': () => ready('c:\\typo.tgz'),
  'a file that is not an archive': () => { const a = ready('c:\\x.doc'); a.addFile('c:\\x.doc'); return a; },
  'a folder without a bundle': () => { const a = ready('c:\\fold'); a.addDir('c:\\fold'); a.c.findTreeRoot = a.c.findInnerArchive = () => ''; return a; },
  'an ISO image': () => { const a = ready('c:\\r.tgz'); a.addFile('c:\\r.tgz'); a.c.sniffContainer = () => 'iso9660'; a.c.isoVolumeLabel = () => ''; return a; },
  'an empty file': () => { const a = ready('c:\\r.tgz'); a.addFile('c:\\r.tgz'); a.c.sniffContainer = () => 'empty'; return a; },
};
for (const what of Object.keys(refused)) {
  test('refusing ' + what + ' leaves the output folder unlocked', () => {
    const a = refused[what]();
    a.c.analyze();
    assert.ok(!a.locked());
    assert.ok(!a.c.PROC_T0, 'the scan timer is still running');
    assert.ok(a.status.some((s) => /^err\|/.test(s)));
  });
}

function indexing() {
  const a = ready('c:\\r.tgz'), c = a.c;
  a.addFile('c:\\r.tgz');
  c.sniffContainer = () => 'gzip';
  c.runBatAsync = () => (a.job = {});
  c.killBatTree = () => 1; c.pollDone = () => {};
  a.start = () => { a.timers.length = 0; c.analyze(); a.timers.shift()(); return a.job; };
  return a;
}
test('the lock is held while indexing and released when indexing times out', () => {
  const a = indexing(), job = a.start();
  assert.ok(a.locked());
  job.onTimeout();
  assert.ok(!a.locked() && !a.c.BUSY);
});
test('the lock is released when the extractor produces nothing', () => {
  const a = indexing();
  a.start().onDone('TAR_EXIT:1');
  assert.ok(!a.locked() && !a.c.BUSY);
});
test('a timeout from an abandoned run does not release the current run\'s lock', () => {
  const a = indexing(), old = a.start();
  a.c.BUSY = false;
  a.start();
  old.onTimeout();
  assert.ok(a.c.LOCK_HELD);
});
test('an ambiguous wrapper archive releases the lock', () => {
  const a = ready('');
  a.setMembers(['a.tgz', 'b.tgz']);
  a.c.PREFIX = 'w';
  a.c.acquireOutputLock('c:\\out');
  assert.strictEqual(a.c.wrapCheck('o', 'i'), true);
  assert.ok(!a.locked());
});
test('an owner recorded as pid 0 is unknown, so its fresh lock is not taken over', () => {
  const { c, addDir, addFile } = loadApp();
  assert.strictEqual(c.pidAlive(0), null);
  addDir('c:\\out\\.run.lock.d');
  addFile('c:\\out\\.run.lock.d\\owner.json', JSON.stringify({ pid: 0, token: 'theirs', stamp: Date.now() }));
  assert.strictEqual(c.acquireOutputLock('c:\\out'), false);
  assert.strictEqual(JSON.parse(c.readUtf8('c:\\out\\.run.lock.d\\owner.json')).token, 'theirs');
});

/* ---- window.onerror ---- */
test('a script error ends a dead run but leaves a live fleet or indexing run alone', () => {
  const { c } = loadApp();
  c.resolveTar = () => { throw new Error('far enough'); };
  try { c.init(); } catch (e) { /* only the handler installed at the top of init() is needed */ }
  let released = 0;
  c.releaseOutputLock = () => { released++; c.LOCK_HELD = ''; };
  c.LOCK_HELD = 'c:\\k'; c.BUSY = true;
  const run = c.RUNID;
  c.FLEET_RUN = true; c.window.onerror('x', '', 1);
  c.FLEET_RUN = false; c.INDEXING = true; c.window.onerror('x', '', 1);
  assert.ok(c.BUSY && !released && c.RUNID === run);
  c.INDEXING = false; c.window.onerror('x', '', 1);
  assert.ok(!c.BUSY && released === 1 && c.RUNID === run + 1);
});

/* ---- host name follows the selected bundle ---- */
const A = 'd:\\esx-a.corp.com-2025-01-02--10.11-1.tgz', B = 'd:\\esx-b.corp.com-2025-01-02--10.11-1.tgz';
function picker() {
  const a = loadApp();
  a.c.htaFolder = () => 'c:\\app'; a.c.OUT_TOUCHED = false;
  a.addFile(A); a.addFile(B);
  return a;
}
test('browsing to another bundle after a fleet drill-down updates host and output folder', () => {
  const { c, $ } = picker();
  c.drillHost({ host: 'a.corp.com', srcPath: A });
  $('inPath').value = B; c.hostGuessFrom(B);
  assert.strictEqual($('hostName').value, 'b.corp.com');
  assert.match($('outDir').value, /b\.corp\.com/);
});
test('the roster name is kept for the same bundle and replaced for a pasted path', () => {
  const { c, $ } = picker();
  c.drillHost({ host: 'real.corp.com', srcPath: A });
  c.hostGuessFrom(A);
  assert.strictEqual($('hostName').value, 'real.corp.com');
  $('inPath').value = B; c.pathEdited();
  assert.strictEqual($('hostName').value, 'b.corp.com');
});
test('a typed host name is kept, and an unguessable bundle clears an old one', () => {
  const { c, $ } = picker();
  $('hostName').value = 'typed'; c.HOST_TOUCHED = true; c.HOST_FOR = '';
  c.hostGuessFrom(A);
  assert.strictEqual($('hostName').value, 'typed');
  c.HOST_FOR = A; c.hostGuessFrom('d:\\noname.tgz');
  assert.deepStrictEqual([$('hostName').value, $('outDir').value], ['', '']);
});
test('drilling into a host is refused while a run is active', () => {
  const { c, $ } = picker();
  c.BUSY = true; c.FLEETMODE = true; $('inPath').value = 'keep';
  c.drillHost({ host: 'z', srcPath: A });
  assert.strictEqual($('inPath').value, 'keep');
  assert.ok(c.FLEETMODE);
});
