'use strict';
const fs = require('node:fs'),
    path = require('node:path'),
    crypto = require('node:crypto');
const REQUIRED = [
    'INV-01',
    'INV-02',
    'INV-03',
    'INV-04',
    'INV-05',
    'INV-05A',
    'INV-06',
    'INV-07',
    'INV-08',
    'INV-09',
    'INV-10',
    'INV-11',
    'FAULT-01',
    'FAULT-02',
    'FAULT-03',
    'ACCESS-01',
    'ACCESS-02',
    'ACCESS-03',
    'ACCESS-04',
    'ACCESS-05'
];
const MANUAL = ['gasAcceptance', 'pharmacyQr', 'realPerformance', 'accessControl'];
/** Parse the flat Node TAP suite. Missing, skipped, todo and empty suites cannot pass. */
function evaluateTap(log) {
    const summary = Object.fromEntries(
        [...log.matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)\s*$/gm)].map((x) => [
            x[1],
            Number(x[2])
        ])
    );
    const passed = [...log.matchAll(/^ok \d+ - (\S+).*$/gm)]
        .filter((m) => !/\s#\s*(?:SKIP|TODO)\b/i.test(m[0]))
        .map((m) => m[1]);
    const counts = Object.fromEntries(
        REQUIRED.map((id) => [id, passed.filter((x) => x === id).length])
    );
    const missing = REQUIRED.filter((id) => counts[id] !== 1);
    const complete = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'].every((k) =>
        Number.isInteger(summary[k])
    );
    const allPass =
        complete &&
        summary.tests > 0 &&
        summary.pass === summary.tests &&
        ['fail', 'cancelled', 'skipped', 'todo'].every((k) => summary[k] === 0);
    return { summary, allPass, missing, integrityPass: allPass && !missing.length };
}
function sourceHash(root) {
    const hash = crypto.createHash('sha256');
    for (const name of fs.readdirSync(path.join(root, 'src')).sort()) {
        const p = path.join(root, 'src', name);
        if (!fs.statSync(p).isFile()) continue;
        hash.update(name + '\0');
        hash.update(fs.readFileSync(p));
        hash.update('\0');
    }
    return hash.digest('hex');
}
/** Manual acceptance is an attestation, never an automated GAS result. */
function manualResults(root, source) {
    const docs = path.join(root, 'docs'),
        file = path.join(docs, 'acceptance-results.json');
    let report;
    try {
        report = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (_) {
        report = {};
    }
    return Object.fromEntries(
        MANUAL.map((name) => {
            const e = report[name];
            const fallback = {
                status: 'NOT_RUN',
                reason: 'no matching manual acceptance evidence'
            };
            if (
                !e ||
                e.sourceHash !== source ||
                !['PASS', 'FAIL', 'PARTIAL', 'BLOCKED'].includes(e.status) ||
                !e.testedAt ||
                !Number.isFinite(Date.parse(e.testedAt)) ||
                Date.parse(e.testedAt) > Date.now() + 60000 ||
                typeof e.evidence !== 'string' ||
                typeof e.environment !== 'string' ||
                !e.environment.trim()
            )
                return [name, fallback];
            const evidence = path.resolve(docs, e.evidence);
            if (
                !evidence.startsWith(docs + path.sep) ||
                !fs.existsSync(evidence) ||
                !fs.statSync(evidence).isFile() ||
                !fs.readFileSync(evidence, 'utf8').trim()
            )
                return [name, fallback];
            return [
                name,
                {
                    status: e.status,
                    scope: 'manual attestation; not automatically executed or authenticated',
                    testedAt: e.testedAt,
                    environment: e.environment,
                    evidence: e.evidence
                }
            ];
        })
    );
}
module.exports = { REQUIRED, MANUAL, evaluateTap, sourceHash, manualResults };
