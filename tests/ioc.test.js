'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp } = require('./helpers/load-app');

test('IP and domain terms match whole values only, including at the end of a sentence', () => {
  const { c } = loadApp();
  c.iocBuildMatchers([{ v: '203.0.113.9' }, { v: 'evil.com' }]);
  const hit = (s) => !!c.iocMatchRaw(s);
  for (const s of ['from 203.0.113.9.', 'x 203.0.113.9', 'Visit EVIL.com. now', 'a.evil.com/']) assert.ok(hit(s), s);
  for (const s of ['203.0.113.91', '203.0.113.9.4', '1203.0.113.9', 'evil.com.au', 'notevil.com']) assert.ok(!hit(s), s);
});

test('an emptied IOC list stops matching; a list that cannot be read keeps the loaded terms', () => {
  const { c, addFile } = loadApp();
  c.htaFolder = () => 'c:\\app';
  addFile('c:\\app\\IOC.csv', 'Value,Type\r\nevil.com,domain\r\n');
  c.loadToolkitIoc();
  assert.ok(c.iocMatchRaw('evil.com'));

  const read = c.readUtf8;
  c.readUtf8 = () => { throw new Error('locked'); };
  c.loadToolkitIoc();
  assert.ok(c.iocMatchRaw('evil.com'));

  c.readUtf8 = read;
  addFile('c:\\app\\IOC.csv', 'Value,Type\r\n');
  c.loadToolkitIoc();
  assert.ok(!c.iocMatchRaw('evil.com'));
});
