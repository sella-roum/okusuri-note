'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { expected, matches, npmExpected, checkNpm } = require('./check-runtime');
const root = path.resolve(__dirname, '..');
if (!matches(process.versions.node))
    throw Error(`Node.js: expected ${expected}, got ${process.versions.node}`);
const npm = require('node:child_process')
    .execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['--version'], {
        encoding: 'utf8',
        shell: process.platform === 'win32'
    })
    .trim();
if (!checkNpm(npm)) throw Error(`npm expected ${npmExpected}, got ${npm}`);
const hasLock = fs.existsSync(path.join(root, 'package-lock.json'));
if (!hasLock && process.env.CI) throw Error('Committed package-lock.json required in CI');
if (!hasLock) console.log('Bootstrap only: generating package-lock.json; commit it before CI.');
const args = [hasLock ? 'ci' : 'install', '--ignore-scripts', '--no-audit', '--no-fund'];
const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32'
});
if (r.error) throw r.error;
process.exitCode = r.status ?? 1;
