'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { loadApp, HTA } = require('./helpers/load-app');
const { PWSH } = require('./helpers/tools');

const needsPs = { skip: PWSH ? false : 'needs PowerShell (set PWSH to its path if it is not on PATH)' };

/* ---- how the scripts are written ---- */
function batWriter() {
  const a = loadApp(), c = a.c, Real = c.ActiveXObject;
  a.utf8 = null; a.ansi = null;
  c.FILE_IO = 'adodb';
  c.ActiveXObject = function (name) {
    if (!/Stream/.test(name)) return new Real(name);
    return {
      Position: 0, data: Buffer.alloc(0), Open() {}, Close() {},
      WriteText(t) { this.data = Buffer.from('\ufeff' + t, 'utf8'); },
      CopyTo(o) { o.data = this.data.subarray(this.Position); },
      SaveToFile() { a.utf8 = this.data.toString('latin1'); },
    };
  };
  c.fsObj = () => ({ CreateTextFile: () => ({ Write(t) { a.ansi = t; }, Close() {} }) });
  return a;
}
test('a batch file with non-ASCII paths is UTF-8 without a BOM, behind chcp 65001', () => {
  const a = batWriter();
  a.c.writeBat('c:\\t.bat', ['tar "C:\\Users\\José\\x"']);
  assert.strictEqual(a.ansi, null);
  assert.strictEqual(Buffer.from(a.utf8, 'latin1').toString('utf8'), '@echo off\r\nchcp 65001 >nul\r\ntar "C:\\Users\\José\\x"\r\n');
});
test('an all-ASCII batch file is written plainly', () => {
  const a = batWriter();
  a.c.writeBat('c:\\t.bat', ['tar']);
  assert.strictEqual(a.utf8, null);
  assert.strictEqual(a.ansi, '@echo off\r\ntar\r\n');
});
test('every kind of single quote is doubled in a PowerShell literal', () => {
  assert.strictEqual(loadApp().c.psq('a\'b\u2018\u2019\u201a\u201bc'), 'a\'\'b\u2018\u2018\u2019\u2019\u201a\u201a\u201b\u201bc');
});

/* ---- the scripts themselves, in a real PowerShell ---- */
function inTemp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsb-ps-'));
  try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
function runPs(dir, text, env) {
  const f = path.join(dir, 'script-' + Math.random().toString(16).slice(2) + '.ps1');
  fs.writeFileSync(f, '\ufeff' + text);                // the BOM makes Windows PowerShell 5 read it as UTF-8
  const r = spawnSync(PWSH, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], { encoding: 'utf8', env: Object.assign({}, process.env, env) });
  fs.unlinkSync(f);
  return { rc: r.status, log: (r.stdout || '') + (r.stderr || '') };
}
/* an app whose generated .ps1 files go to `run` instead of cmd.exe */
function scripted(run) {
  const a = loadApp(), c = a.c;
  let text = '';
  c.NET_ON = true; c.confirm = () => true; c.alert = () => {}; c.launchFile = () => {}; c.openUrl = () => {};
  c.fsObj = () => ({ GetSpecialFolder: () => 'c:\\tmp', DeleteFile() {}, CreateTextFile: () => ({ Write(t) { text += t; }, WriteLine(t) { text += t + '\r\n'; }, Close() {} }) });
  c.writeUtf8 = (p, t) => { text = t; };
  c.runBat = () => { const t = text; text = ''; return run(t); };
  return a;
}

test('the update, zstd and manual scripts are valid PowerShell', needsPs, () => inTemp((dir) => {
  const seen = [];
  const { c } = scripted((t) => { seen.push(t); return { rc: 1, log: '' }; });
  c.SELF_ASSET_URL = 'https://example.invalid/x.hta'; c.SELF_LATEST = '9.9.9'; c.selfPath = () => 'C:\\o\'b\\a.hta';
  c.toolsDir = () => 'C:\\o\'b\\tools'; c.ensureDir = () => {}; c.resolveZstd = () => false; c.ZSTD = '';
  c.doSelfUpdate(); c.ensureZstd(); c.openInstructions();
  assert.strictEqual(seen.length, 3);
  seen.forEach((t, i) => {
    fs.writeFileSync(path.join(dir, 's' + i + '.txt'), '\ufeff' + t);
    const r = runPs(dir, `$e=$null;$t=$null;[void][System.Management.Automation.Language.Parser]::ParseFile("$PSScriptRoot/s${i}.txt",[ref]$t,[ref]$e);$e|%{$_.Message};"errors=$($e.Count)"`);
    assert.match(r.log.trim(), /^errors=0$/);
  });
}));

/* runs the real update script; only the download itself is replaced, by a copy of this repository's .hta */
function selfUpdate(announced) {
  return inTemp((dir) => {
    const target = path.join(dir, 'o\'b.hta');
    fs.writeFileSync(target, 'old build');
    const { c, status } = scripted((t) => runPs(dir, 'function Invoke-WebRequest($Uri,$OutFile,$Headers){ Copy-Item -LiteralPath $env:VSB_DOWNLOAD -Destination $OutFile }\r\n' + t,
      { VSB_DOWNLOAD: HTA, TEMP: dir }));
    c.SELF_ASSET_URL = 'https://example.invalid/x.hta'; c.selfPath = () => target;
    c.SELF_LATEST = announced || c.APP_VERSION;
    c.doSelfUpdate();
    const backup = fs.readdirSync(dir).find((n) => /\.bak-/.test(n));
    return { status: status[status.length - 1], target: fs.readFileSync(target, 'utf8'), backup: backup && fs.readFileSync(path.join(dir, backup), 'utf8') };
  });
}
test('self-update installs a build that declares the announced version, and keeps a backup', needsPs, () => {
  const r = selfUpdate('');
  assert.match(r.status, /^ok\|Updated to/);
  assert.ok(r.target === fs.readFileSync(HTA, 'utf8'), 'the new build was not installed');
  assert.strictEqual(r.backup, 'old build');
});
test('self-update refuses a build that declares another version', needsPs, () => {
  const r = selfUpdate('9.9.9');
  assert.match(r.status, /^err\|/);
  assert.strictEqual(r.target, 'old build');
});

/* ---- batch decompression ---- */
const LOG = Buffer.from(Array.from({ length: 20000 }, (_, i) => 'line ' + i + ' ' + Math.sin(i)).join('\n'));
const HOSTILE = 'p\u2019);Write-Output pwned;(\u2018.log.gz';

function warm(members, setup) {
  return inTemp((dir) => {
    const src = path.join(dir, 'src'), view = path.join(dir, 'view'), names = Object.keys(members);
    fs.mkdirSync(src); fs.mkdirSync(view);
    for (const n of names) fs.writeFileSync(path.join(src, n), members[n]);
    let runs = 0, log = '';
    const { c } = scripted((t) => { runs++; const r = runPs(dir, t); log += r.log; return r; });
    c.MODE = 'toc';
    c.analysisRels = () => names;
    c.extractedPath = (n) => path.join(src, n);
    c.viewTarget = (s) => path.join(view, path.basename(s).replace(/\.gz$/, ''));
    c.fileExists = (p) => fs.existsSync(p);
    c.fileSize = (p) => fs.statSync(p).size;
    c.moveFile = (a, b) => { fs.renameSync(a, b); return true; };
    c.deleteFileIfExists = (p) => { fs.rmSync(p, { force: true }); };
    c.ensureDir = () => {}; c.touchOutputLock = () => {};
    c.VIEW_BYTES = 0;
    if (setup) setup(c);
    const done = c.warmViewCache();
    const out = {};
    for (const n of fs.readdirSync(view)) out[n] = fs.readFileSync(path.join(view, n));
    return { done, runs, log, out, bytes: c.VIEW_BYTES };
  });
}
test('.gz logs are decompressed 40 to a process, and bad ones are left for the per-file path', needsPs, () => {
  const good = { 'big.log.gz': LOG, 'o\'b.log.gz': Buffer.from('q1'), [HOSTILE]: Buffer.from('q2') };
  for (let i = 0; i < 45; i++) good['vpxd-' + i + '.log.gz'] = Buffer.from('hello ' + i);
  const members = {
    'truncated.log.gz': zlib.gzipSync(LOG).subarray(0, 50000),
    'notgz.log.gz': Buffer.alloc(500, 65),
    'tiny.log.gz': Buffer.from('ab'),
    'oversized.log.gz': zlib.gzipSync(Buffer.alloc(3e6)),
  };
  for (const n of Object.keys(good)) members[n] = zlib.gzipSync(good[n]);
  const r = warm(members, (c) => { c.VIEW_MEMBER_MAX = 2.9e6; });
  assert.strictEqual(r.runs, 2);
  assert.strictEqual(r.done, Object.keys(good).length);
  assert.deepStrictEqual(Object.keys(r.out).sort(), Object.keys(good).map((n) => n.replace(/\.gz$/, '')).sort());   // no leftovers either
  for (const n of Object.keys(good)) assert.ok(r.out[n.replace(/\.gz$/, '')].equals(good[n]), 'content differs: ' + n);
  assert.doesNotMatch(r.log, /pwned/);
  /* the script itself must refuse the bad ones: by the time the app checks the size, a bomb has filled the disk */
  assert.strictEqual((r.log.match(/^GZOK:/gm) || []).length, Object.keys(good).length);
});
test('batch decompression stops at the size budget', needsPs, () => {
  const members = {};
  for (let i = 0; i < 10; i++) members[i + '.log.gz'] = zlib.gzipSync(Buffer.alloc(40, 65));
  const r = warm(members, (c) => { c.VIEW_BUDGET = 100; });
  assert.strictEqual(r.done, 3);                       // the file that crosses the line is the last one
  assert.strictEqual(r.bytes, 120);
});
