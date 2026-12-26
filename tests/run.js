'use strict';
/* Runs every tests/*.test.js. The files are listed here rather than by a shell glob because cmd.exe does not
   expand one and `node --test <dir>` behaves differently between Node versions. */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const files = fs.readdirSync(__dirname).filter((f) => /\.test\.js$/.test(f)).sort().map((f) => path.join(__dirname, f));
const r = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...files], { stdio: 'inherit' });
process.exit(r.status === null ? 1 : r.status);
