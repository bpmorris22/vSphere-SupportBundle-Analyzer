'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadApp } = require('./helpers/load-app');
const { BSDTAR } = require('./helpers/tools');

/* ---- evidence is displayed, never run ---- */
function opener(sizes) {
  const a = loadApp(), c = a.c, Real = c.ActiveXObject;
  a.ran = [];
  c.ActiveXObject = function (name) { return /Shell/.test(name) ? { Run: (s) => a.ran.push(s) } : new Real(name); };
  c.MODE = 'tree'; c.ROOT = 'c:\\b';
  for (const f of ['x.hta', 'y.log', 'z.lnk']) a.addFile('c:\\b\\etc\\' + f);
  if (sizes) c.fileSize = () => sizes;
  return a;
}
test('files from a bundle open in Notepad whatever their extension', () => {
  const { c, ran } = opener();
  for (const f of ['x.hta', 'y.log', 'z.lnk']) c.onOpen('file', 'etc/' + f, false);
  assert.deepStrictEqual(ran, ['x.hta', 'y.log', 'z.lnk'].map((f) => 'notepad.exe "c:\\b\\etc\\' + f + '"'));
});
test('a very large file is selected in Explorer instead of opened', () => {
  const { c, ran } = opener(1e9);
  c.onOpen('file', 'etc/y.log', false);
  assert.strictEqual(ran.length, 1);
  assert.match(ran[0], /^explorer\.exe \/select/);
});

/* ---- member names passed to tar ---- */
test('names with wildcard characters are extracted by the real bsdtar', { skip: BSDTAR && process.platform !== 'win32' ? false : 'needs bsdtar on Linux or macOS' }, () => {
  const { c } = loadApp();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsb-tar-'));
  const tar = (...args) => spawnSync(BSDTAR, args, { cwd: dir, encoding: 'utf8' });
  try {
    const names = ['VM [old]', 'a*b', 'q?x', 'plain', 'w[1-2]', 'end$', '^s', '{a,b}', 'x]y'];
    for (const n of names) { fs.mkdirSync(path.join(dir, 'h', n), { recursive: true }); fs.writeFileSync(path.join(dir, 'h', n, 'v.vmx'), n); }
    fs.mkdirSync(path.join(dir, 'out'));
    assert.strictEqual(tar('-czf', 't.tgz', 'h').status, 0);
    for (const n of names) assert.strictEqual(tar('-xOf', 't.tgz', c.tarPat('h/' + n + '/v.vmx')).stdout, n);      // as an argument
    fs.writeFileSync(path.join(dir, 'list'), names.map((n) => c.tarPat('h/' + n + '/v.vmx') + '\n').join(''));   // as a list file
    const r = tar('-xf', 't.tgz', '-C', 'out', '-T', 'list');
    assert.strictEqual(r.status, 0, r.stderr);
    for (const n of names) assert.strictEqual(fs.readFileSync(path.join(dir, 'out', 'h', n, 'v.vmx'), 'utf8'), n);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
