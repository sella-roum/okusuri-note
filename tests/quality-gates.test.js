'use strict';
const test = require('node:test'),
    assert = require('node:assert/strict'),
    fs = require('node:fs'),
    os = require('node:os'),
    path = require('node:path');
const { REQUIRED, evaluateTap, manualResults, sourceHash } = require('./quality-gates');
const tap = (ids, skipped = 0, todo = 0) =>
    ids.map((id, i) => `ok ${i + 1} - ${id} case`).join('\n') +
    `\n# tests ${ids.length + skipped + todo}\n# pass ${ids.length}\n# fail 0\n# cancelled 0\n# skipped ${skipped}\n# todo ${todo}\n`;
test('quality gate rejects missing/skipped/todo/empty and duplicate required tests', () => {
    assert.equal(evaluateTap(tap(REQUIRED)).integrityPass, true);
    assert.equal(evaluateTap(tap(REQUIRED.slice(1))).allPass, true);
    assert.equal(evaluateTap(tap(REQUIRED.slice(1))).integrityPass, false);
    for (const log of [
        tap(REQUIRED, 1),
        tap(REQUIRED, 0, 1),
        tap([]),
        '',
        tap([...REQUIRED, REQUIRED[0]])
    ])
        assert.equal(evaluateTap(log).integrityPass, false);
});
test('manual acceptance evidence is bound to current source hash; stale/missing evidence cannot pass', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'okusuri-gate-'));
    try {
        fs.mkdirSync(path.join(root, 'src'));
        fs.mkdirSync(path.join(root, 'docs'));
        fs.writeFileSync(path.join(root, 'src', 'test.js'), 'x');
        const hash = sourceHash(root);
        const e = {
            sourceHash: hash,
            status: 'PASS',
            testedAt: new Date().toISOString(),
            environment: 'mock device',
            evidence: 'evidence.txt'
        };
        fs.writeFileSync(
            path.join(root, 'docs', 'acceptance-results.json'),
            JSON.stringify({ gasAcceptance: e })
        );
        assert.equal(manualResults(root, hash).gasAcceptance.status, 'NOT_RUN');
        fs.writeFileSync(path.join(root, 'docs', 'evidence.txt'), 'manual record');
        assert.equal(manualResults(root, hash).gasAcceptance.status, 'PASS');
        fs.appendFileSync(path.join(root, 'src', 'test.js'), 'y');
        assert.equal(manualResults(root, sourceHash(root)).gasAcceptance.status, 'NOT_RUN');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
