'use strict';
/* optional external programs; tests that need one are skipped when it is missing */
const { spawnSync } = require('child_process');

const works = (exe, args) => { const r = spawnSync(exe, args, { encoding: 'utf8' }); return !r.error && r.status === 0; };
const first = (list, args) => list.find((x) => x && works(x, args)) || '';

const PWSH = first(process.platform === 'win32' ? ['powershell', 'pwsh'] : [process.env.PWSH, 'pwsh'], ['-NoProfile', '-Command', 'exit 0']);
const BSDTAR = first(['bsdtar'], ['--version']);

module.exports = { PWSH, BSDTAR };
