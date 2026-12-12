'use strict';
const fs = require('node:fs');
const path = require('node:path');
const expected = fs.readFileSync(path.join(__dirname, '../.node-version'), 'utf8').trim();
function matches(actual) {
    return actual === expected;
}
const npmExpected = require('../package.json').engines.npm;
function checkNpm(actual) {
    return actual === npmExpected;
}
module.exports = { expected, matches, npmExpected, checkNpm };
if (require.main === module) {
    if (!matches(process.versions.node)) {
        console.error(`Node.js: expected ${expected}, got ${process.versions.node}`);
        process.exitCode = 1;
    } else {
        const npm = require('node:child_process')
            .execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['--version'], {
                encoding: 'utf8',
                shell: process.platform === 'win32'
            })
            .trim();
        if (!checkNpm(npm)) {
            console.error(`npm: expected ${npmExpected}, got ${npm}`);
            process.exitCode = 1;
        } else console.log(`Node.js ${expected}, npm ${npm}: PASS`);
    }
}
