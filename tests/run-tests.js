'use strict';
const fs = require('node:fs'),
    path = require('node:path'),
    { spawnSync } = require('node:child_process');
const { evaluateTap, sourceHash, manualResults } = require('./quality-gates');
const root = path.resolve(__dirname, '..'),
    docs = path.join(root, 'docs'),
    results = {};
function step(name, args, options = {}) {
    const r = spawnSync(process.execPath, args, {
        cwd: root,
        encoding: 'utf8',
        timeout: 900000,
        maxBuffer: 16 * 1024 * 1024,
        ...options
    });
    const log = (r.stdout || '') + (r.stderr || '') + (r.error ? '\n' + r.error.message : '');
    const status =
        r.status === 0
            ? 'PASS'
            : r.status === 77 ||
                r.error?.code === 'ENOENT' ||
                /Executable doesn't exist|Cannot find (?:module|package) ['"](?:eslint|prettier|globals|@playwright\/test|specqr|axe-core)|Missing bundled development dependency|BLOCKED:/.test(
                    log
                )
              ? 'BLOCKED'
              : 'FAIL';
    results[name] = { status, exitCode: r.status };
    console.log(`${name}: ${status}`);
    return `\n--- ${name} ---\n` + log;
}
let nodeLog = step('runtimeVersion', ['scripts/check-runtime.js']);
for (const [name, mode] of [
    ['lint', 'lint'],
    ['formatCheck', 'format-check']
])
    nodeLog += step(name, ['tests/repo-checks.js', mode]);
nodeLog += step('publicGuard', ['tests/public-check.js']);
for (const f of ['Core.js', 'Code.js']) nodeLog += step('syntax_' + f, ['--check', 'src/' + f]);
for (const name of ['Client', 'QRSupport'])
    nodeLog += step('syntax_' + name, ['--check', '-'], {
        input: fs
            .readFileSync(path.join(root, 'src/' + name + '.html'), 'utf8')
            .replace(/^<script>\s*/, '')
            .replace(/<\/script>\s*$/, '')
    });
const unitLog = step('unitAndIntegration', [
    '--experimental-test-coverage',
    '--test',
    '--test-reporter=tap',
    ...fs
        .readdirSync(path.join(root, 'tests'))
        .filter((f) => f.endsWith('.test.js'))
        .map((f) => 'tests/' + f)
]);
nodeLog += unitLog;
const tap = evaluateTap(unitLog);
results.unitAndIntegration.summary = tap.summary;
if (results.unitAndIntegration.status === 'PASS' && !tap.allPass)
    results.unitAndIntegration.status = 'FAIL';
results.dataIntegrity = {
    status: tap.integrityPass && results.unitAndIntegration.status === 'PASS' ? 'PASS' : 'FAIL',
    missing: tap.missing,
    scope: 'required invariant and fault tests; mocked GAS only'
};
nodeLog += step('targetedMutation', ['tests/mutation-check.js']);
// A missing lockfile must never silently produce a release-ready state.
results.lockfile = {
    status: fs.existsSync(path.join(root, 'package-lock.json')) ? 'PASS' : 'BLOCKED'
};
if (results.lockfile.status === 'PASS') {
    const audit = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['audit', '--json'], {
        cwd: root,
        encoding: 'utf8',
        timeout: 120000,
        shell: process.platform === 'win32'
    });
    results.dependencyAudit = {
        status: audit.status === 0 ? 'PASS' : 'FAIL',
        exitCode: audit.status
    };
    nodeLog += '\n--- dependency audit ---\n' + (audit.stdout || '') + (audit.stderr || '');
} else results.dependencyAudit = { status: 'BLOCKED', reason: 'lockfile missing' };
let browserLog = '';
for (const engine of ['chromium', 'firefox', 'webkit'])
    browserLog += step('browser_' + engine, ['tests/run-browser.js', 'browser', engine]);
for (const group of ['performance', 'a11y'])
    browserLog += step(group, ['tests/run-browser.js', group]);
if (results.lockfile.status === 'PASS') browserLog += step('vendorQR', ['scripts/vendor-zxing.js']);
else results.vendorQR = { status: 'BLOCKED', reason: 'lockfile missing' };
browserLog += step('generateQR', ['tests/generate-qr-fixtures.js']);
for (const engine of ['chromium', 'firefox', 'webkit']) {
    const name = 'qrImages_' + engine;
    if (results.vendorQR.status === 'PASS' && results.generateQR.status === 'PASS')
        browserLog += step(name, ['tests/run-browser.js', 'qr', engine]);
    else
        results[name] = {
            status: 'BLOCKED',
            reason: 'decoder or generated fixture prerequisites not satisfied'
        };
}
const generated = path.join(root, 'artifacts/gas-source');
const source = sourceHash(
    ['chromium', 'firefox', 'webkit'].every((e) => results['qrImages_' + e].status === 'PASS')
        ? generated
        : root
);
Object.assign(results, manualResults(root, source));
const statuses = Object.values(results).map((x) => x.status);
const decision = statuses.every((x) => x === 'PASS') ? 'READY' : 'NOT_READY';
fs.writeFileSync(path.join(docs, 'test-results.txt'), nodeLog);
fs.writeFileSync(path.join(docs, 'browser-test-results.txt'), browserLog);
fs.writeFileSync(
    path.join(docs, 'quality-results.json'),
    JSON.stringify(
        {
            generatedAt: new Date().toISOString(),
            node: process.version,
            sourceHash: source,
            results,
            releaseDecision: decision
        },
        null,
        2
    ) + '\n'
);
console.log('Release decision:', decision);
process.exitCode = statuses.includes('FAIL') ? 1 : decision === 'READY' ? 0 : 2;
