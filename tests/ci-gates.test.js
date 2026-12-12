const { test } = require('node:test');
const assert = require('node:assert/strict');
const { check } = require('./ci-quality-gate');
const { validateReport } = require('./run-browser');
test('parallel CI gate fails missing or non-success jobs', () => {
    const all = Object.fromEntries(
        [
            'style',
            'unit',
            'mutation',
            'browser',
            'qr',
            'performance',
            'accessibility',
            'public-safety'
        ].map((n) => [n, { result: 'success' }])
    );
    check(all);
    for (const result of ['skipped', 'failure', 'cancelled'])
        assert.throws(() => check({ ...all, qr: { result } }));
    delete all.browser;
    assert.throws(() => check(all));
});
test('CI-01 CI-02 Playwright rejects empty, substituted, wrong browser and skipped reports', () => {
    const { expected } = require('./run-browser');
    const stats = { expected: expected.browser.length, unexpected: 0, flaky: 0, skipped: 0 };
    const specs = expected.browser.map((n) => ({
        title: n + ' @browser',
        ok: true,
        tests: [
            {
                projectName: 'chromium',
                expectedStatus: 'passed',
                status: 'expected',
                results: [{ status: 'passed' }]
            }
        ]
    }));
    const report = { stats, suites: [{ specs }], errors: [] };
    validateReport(report, 'browser', 'chromium');
    assert.throws(() => validateReport({ stats, suites: [] }, 'browser', 'chromium'));
    assert.throws(() => validateReport(report, 'browser', 'webkit'));
    assert.throws(() =>
        validateReport({ ...report, suites: [{ specs: specs.slice(1) }] }, 'browser', 'chromium')
    );
    for (const delta of [{ expected: 10 }, { unexpected: 1 }, { flaky: 1 }, { skipped: 1 }])
        assert.throws(() =>
            validateReport({ ...report, stats: { ...stats, ...delta } }, 'browser', 'chromium')
        );
});
