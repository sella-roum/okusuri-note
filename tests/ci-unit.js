'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { evaluateTap } = require('./quality-gates');
const root = path.resolve(__dirname, '..');
const r = spawnSync(
    process.execPath,
    [
        '--experimental-test-coverage',
        '--test',
        '--test-reporter=tap',
        ...fs
            .readdirSync(__dirname)
            .filter((f) => f.endsWith('.test.js'))
            .map((f) => 'tests/' + f)
    ],
    { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 }
);
process.stdout.write(r.stdout || '');
process.stderr.write(r.stderr || '');
const result = evaluateTap(r.stdout || '');
console.log(JSON.stringify(result));
if (r.status !== 0 || !result.allPass || !result.integrityPass) process.exitCode = 1;
