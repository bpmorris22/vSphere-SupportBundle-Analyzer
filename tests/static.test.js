'use strict';
/* whole-file checks: things that break the app before any of its logic runs */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { appSource, ROOT } = require('./helpers/load-app');

let acorn = null, scope = null;
try { acorn = require('acorn'); scope = require('eslint-scope'); } catch (e) { /* npm install not run */ }
const skip = acorn && scope ? false : 'run "npm install" first (acorn, eslint-scope)';

/* what mshta itself provides */
const HOST = new Set(('ActiveXObject CollectGarbage Date Enumerator Error JSON Math NaN Number RegExp String VBArray alert confirm '
  + 'decodeURIComponent document encodeURIComponent getComputedStyle isNaN location parseFloat parseInt unescape vsHta window '
  + 'Array Object Boolean Function Infinity undefined isFinite escape').split(' '));

const parse = () => acorn.parse(appSource(), { ecmaVersion: 5, ranges: true, locations: true });

test('the script is valid ES5 - one arrow function or template string stops the whole app', { skip }, () => {
  parse();
});

test('no undeclared names are used - inside a try/catch they fail silently', { skip }, () => {
  const globals = scope.analyze(parse(), { ecmaVersion: 5 }).globalScope.through.map((r) => r.identifier);
  const bad = globals.filter((id) => !HOST.has(id.name)).map((id) => id.name + ' (script line ' + id.loc.start.line + ')');
  assert.deepStrictEqual(bad, []);
});

test('no top-level function is declared twice - the last one silently wins', { skip }, () => {
  const seen = new Set(), dup = [];
  for (const n of parse().body) if (n.type === 'FunctionDeclaration') { if (seen.has(n.id.name)) dup.push(n.id.name); seen.add(n.id.name); }
  assert.deepStrictEqual(dup, []);
});

test('the manual names the same version as the app', () => {
  const v = appSource().match(/APP_VERSION\s*=\s*"([\d.]+)"/)[1];
  const manual = fs.readFileSync(path.join(ROOT, 'vSphere-SupportBundle-Analyzer-Manual.html'), 'utf8');
  assert.ok(manual.includes('<span class="pill">v' + v + '</span>'), 'version pill is not v' + v);
  assert.ok(manual.includes('Field Manual for v' + v), 'footer is not v' + v);
});

test('cve.json is valid JSON', () => {
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'cve.json'), 'utf8'));
  assert.ok(Array.isArray(j.esxi) && j.esxi.length);
});
