'use strict';
/* Loads the script block of the .hta into a fresh sandbox, with the Windows-only parts (ActiveX, the DOM, timers)
   replaced by small stubs. Every call returns an independent copy of the app, so a test may overwrite any app
   function or global without affecting another test.

   What this does NOT cover: mshta's own engine, real ActiveX objects and cmd.exe. A green run is not a
   substitute for opening one ESXi and one vCenter bundle on Windows before a release. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const HTA = path.join(ROOT, 'vSphere-SupportBundle-Analyzer.hta');
const OPEN = '<script language="JScript">';

function appSource() {
  const t = fs.readFileSync(HTA, 'utf8');
  const i = t.indexOf(OPEN);
  if (i < 0) throw new Error('script block not found in ' + HTA);
  return t.slice(i + OPEN.length, t.indexOf('</script>', i));
}
const script = new vm.Script(appSource(), { filename: 'vSphere-SupportBundle-Analyzer.hta.js' });

/* Windows paths are case-insensitive */
const key = (p) => String(p).toLowerCase().replace(/\\+$/, '');

function element() {
  return {
    value: '', innerHTML: '', className: '', style: {}, checked: false,
    getAttribute: () => null, setAttribute() {}, appendChild() {}, getElementsByTagName: () => [], scrollIntoView() {},
  };
}

function loadApp() {
  const files = {};     // key(path) -> text
  const dirs = {};      // key(path) -> 1
  const els = {};
  const logs = [];      // appendLog()
  const status = [];    // setStatus(), as "kind|message"
  const timers = [];    // window.setTimeout() callbacks, never run by themselves
  const $ = (id) => els[id] || (els[id] = element());
  const under = (map, dir) => Object.keys(map).filter((k) => k === key(dir) || k.startsWith(key(dir) + '\\'));

  const fso = {
    FileExists: (p) => key(p) in files,
    FolderExists: (p) => key(p) in dirs,
    CreateFolder(p) { if (key(p) in dirs) throw new Error('File already exists'); dirs[key(p)] = 1; },
    DeleteFolder(p) { for (const m of [files, dirs]) for (const k of under(m, p)) delete m[k]; },
    DeleteFile(p) { delete files[key(p)]; },
    GetFolder() { throw new Error('GetFolder is not stubbed'); },
    GetFile: (p) => ({ Size: (files[key(p)] || '').length, DateLastModified: 'x' }),
    GetSpecialFolder: () => 'c:\\tmp',
    MoveFolder(a, b) {
      for (const m of [files, dirs]) for (const k of under(m, a)) { m[key(b) + k.slice(key(a).length)] = m[k]; delete m[k]; }
    },
    CreateTextFile: () => ({ Write() {}, WriteLine() {}, Close() {} }),
    OpenTextFile: () => ({ WriteLine() {}, Close() {} }),
    GetDrive() { throw new Error('GetDrive is not stubbed'); },
  };

  const c = {
    document: { getElementById: $, createElement: element, getElementsByTagName: () => [], getElementsByClassName: () => [], body: element() },
    window: { setTimeout: (f) => timers.push(f), clearTimeout() {}, setInterval: () => 1, clearInterval() {} },
    location: { pathname: '/C:/app/x.hta' },
    vsHta: { commandLine: '' },
    ActiveXObject: function (name) { if (/FileSystemObject/.test(name)) return fso; throw new Error('not stubbed: ' + name); },
    Enumerator: function (a) { let i = 0; return { atEnd: () => i >= a.length, moveNext: () => i++, item: () => a[i] }; },
  };
  vm.createContext(c);
  script.runInContext(c);

  /* the two file primitives everything else goes through */
  c.readUtf8 = (p) => { if (!(key(p) in files)) throw new Error('file not found: ' + p); return files[key(p)]; };
  c.writeUtf8 = (p, t) => { files[key(p)] = t; };
  c.appendLog = (s) => { logs.push(String(s)); };
  c.setStatus = (m, k) => { status.push(k + '|' + m); };
  for (const f of ['trace', 'traceInit', 'gcNow', 'freezeThs', 'setupColResizeFor', 'releaseResultDom']) c[f] = () => {};
  c.selfPidWmi = () => 4242;

  return {
    c, $, files, dirs, logs, status, timers, fso,
    addFile: (p, t = 'x') => { files[key(p)] = t; },
    addDir: (p) => { dirs[key(p)] = 1; },
    file: (p) => files[key(p)],
    findFile: (re) => files[Object.keys(files).find((k) => re.test(k))],
    /* archive mode with exactly these members */
    setMembers(rels) {
      c.MODE = 'toc'; c.TOC = rels.map((rel) => ({ rel, size: 5 }));
      c.TOCMAP = {}; for (const r of rels) c.TOCMAP[r] = 5;
      c.TOCDIR = null; c.TOCSORT = null;
    },
  };
}

/* arrays and objects made inside the sandbox have foreign prototypes, which strict deepEqual rejects */
const plain = (x) => JSON.parse(JSON.stringify(x));

module.exports = { loadApp, appSource, plain, ROOT, HTA };
