'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const expected = {
    browser: [
        'UI smoke',
        'safe spacing, refresh focus and import controls',
        'explicit allocation and PRN',
        ...[320, 390, 768, 1280].flatMap((w) =>
            ['light', 'dark'].map((t) => `responsive ${w} ${t}`)
        ),
        'real Core and Code full flow + fault recovery',
        'stale inventory adjustment',
        'initial load retry',
        'access revocation denies saves and downloads',
        'access revocation ignores late response',
        'access recovery confirms committed operation after reload'
    ],
    qr: [
        'normal QR images',
        'structured append images',
        'generated normal QR images',
        'generated structured append images',
        'QR image import through inventory'
    ],
    a11y: ['axe light', 'axe dark'],
    performance: ['rendering performance']
};
function validateReport(report, group, engine) {
    const ids = expected[group].map((n) => `${n} @${group}`).sort(),
        stats = report.stats;
    assert(
        stats &&
            stats.expected === ids.length &&
            stats.unexpected === 0 &&
            stats.flaky === 0 &&
            stats.skipped === 0,
        'Invalid Playwright summary'
    );
    assert(
        Array.isArray(report.suites) && !(report.errors || []).length,
        'Invalid Playwright suites/errors'
    );
    const tests = [];
    function visit(suite) {
        for (const spec of suite.specs || []) {
            assert(
                spec.ok === true && Array.isArray(spec.tests) && spec.tests.length === 1,
                'Invalid spec'
            );
            const t = spec.tests[0];
            assert(
                t.projectName === engine &&
                    t.expectedStatus === 'passed' &&
                    t.status === 'expected' &&
                    t.results?.length === 1 &&
                    t.results[0].status === 'passed',
                'Missing successful browser execution'
            );
            tests.push(spec.title);
        }
        for (const sub of suite.suites || []) visit(sub);
    }
    report.suites.forEach(visit);
    assert.deepEqual(
        tests.sort(),
        ids,
        'Mandatory browser tests missing, duplicated or substituted'
    );
}
function run(group, engine = 'chromium') {
    assert(Object.hasOwn(expected, group));
    assert(['chromium', 'firefox', 'webkit'].includes(engine));
    let cli;
    try {
        cli = require.resolve('@playwright/test/cli');
    } catch {
        console.error('BLOCKED: @playwright/test not installed');
        return 77;
    }
    const output = path.join(root, 'test-results', `${group}-${engine}.json`);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.rmSync(output, { force: true });
    const r = spawnSync(
        process.execPath,
        [cli, 'test', '--project=' + engine, '--grep', '@' + group],
        {
            cwd: root,
            stdio: 'inherit',
            env: { ...process.env, PW_REPORT_PATH: output },
            timeout: 900000
        }
    );
    if (r.status !== 0) return r.status ?? 1;
    validateReport(JSON.parse(fs.readFileSync(output, 'utf8')), group, engine);
    return 0;
}
module.exports = { expected, validateReport };
if (require.main === module) process.exitCode = run(process.argv[2], process.argv[3]);
