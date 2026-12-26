'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp } = require('./helpers/load-app');

function analysed() {
  const a = loadApp(), c = a.c;
  Object.assign(c, { BTYPE: 'esxi', MODE: 'toc', ANALYZED: true, LASTOUTDIR: 'c:\\out' });
  c.NODE = { host: 'h' };
  return a;
}

test('both reports open with a box listing what could not be read', () => {
  const { c } = analysed();
  c.TOC_PARTIAL = 'extractor exited 1';
  c.ANALYSIS_ERRS = ['network'];
  for (const html of [c.buildReportHtml(), c.buildSecurityHtml()]) {
    assert.match(html, /This analysis is INCOMPLETE/);
    assert.match(html, /extractor exited 1/);
    assert.match(html, /stage failed: network/);
  }
});
test('a complete run shows no such box', () => {
  assert.doesNotMatch(analysed().c.buildReportHtml(), /This analysis is INCOMPLETE/);
});

test('the report prints the case window that was applied, not a rejected date', () => {
  const { c, $ } = analysed();
  $('dfrom').value = '2026-13-45';
  assert.strictEqual(c.rWinLabel(), '');
  c.DFROM = 20250601;
  assert.match(c.rWinLabel(), /2025-06-01 to \(open\)/);
});

test('Specification report: the VM table has a cell for every heading', () => {
  const { c } = analysed();
  c.VMS = [{ name: 'v', os: '', vcpu: 1, memMB: 1, ndisk: 0, disks: [], cfg: 'vmfs/volumes/ds/v/v.vmx', ds: 'ds' }];
  const html = c.buildSpecHtml(), table = html.slice(html.indexOf('Hosted VMs'));
  assert.strictEqual(table.match(/<th>/g).length, table.match(/<td/g).length);
  assert.match(table, />\/vmfs\/volumes\/ds\/v</);
});

test('a capped report table keeps the flagged rows and then the newest, in time order', () => {
  const { c } = loadApp();
  const max = c.REPORT_MAX;
  const out = c.rPick(Array.from({ length: max + 500 }, (_, i) => ({ epoch: i, score: i === 3 ? 5 : 0, id: i })));
  assert.strictEqual(out.length, max);
  assert.deepStrictEqual([out[0].id, out[1].id, out[max - 1].id], [3, 501, max + 499]);
});

test('dropdown filters do not carry over to the next bundle', () => {
  const { c } = loadApp();
  Object.assign(c, { VM_OS: 'Windows', ACT_ACTOR: 'root', ACT_KIND: 'x', TIME_KIND: 'x', USER_SEL: 'x' });
  c.resetHostGlobals();
  assert.deepStrictEqual([c.VM_OS, c.ACT_ACTOR, c.ACT_KIND, c.TIME_KIND, c.USER_SEL], ['', '', '', '', '']);
});

test('copy works on the Users and Persistence tabs and never empties the clipboard', () => {
  const { c } = loadApp();
  let clip = 'keep';
  c.window.clipboardData = { setData: (_, t) => { clip = t; } };
  c.window.__anRows = [{ score: 1, user: 'root', srcList: 'auth', ok: 1, fail: 0, acts: 2, when: 'w', tags: [], verdict: 'review', cat: 'C', name: 'N', detail: 'D', rel: 'R' }];
  c.TAB = 'something-else'; c.anCopy();
  assert.strictEqual(clip, 'keep');
  c.TAB = 'users'; c.anCopy();
  assert.match(clip, /root/);
  c.TAB = 'persist'; c.anCopy();
  assert.match(clip, /REVIEW \| C \| N \| D \| R/);
});
