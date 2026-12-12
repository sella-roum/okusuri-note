'use strict';
// Targeted mutations of critical business and security rules. No production edits.
const fs = require('node:fs'),
    os = require('node:os'),
    path = require('node:path'),
    { spawnSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const cases = [
    [
        'zero dose',
        "if (status === 'taken' && qty <= 0)",
        "if (status === 'taken' && qty < 0)",
        'zero and smallest positive dose'
    ],
    [
        'future replacement',
        'if (others.length && sc.start > new Date(Date.parse(now) + 9 * 3600000).toISOString().slice(0, 10))',
        'if (false)',
        'future slot and future replacement'
    ],
    [
        'count baseline',
        'if (source.basisAt && Date.parse(at) < Date.parse(source.basisAt))',
        'if (false)',
        'INV-05 latest count'
    ],
    ['future slot', 'if (day > todayJst)', 'if (false)', 'future slot and future replacement']
];
for (const [name, from, to, expected] of cases) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'okusuri-mutation-'));
    try {
        fs.mkdirSync(path.join(tmp, 'src'));
        fs.mkdirSync(path.join(tmp, 'tests'));
        const source = fs.readFileSync(path.join(root, 'src/Core.js'), 'utf8');
        // Locate the same source expression even after whitespace-only formatting.
        const offsets = [];
        let compact = '';
        for (let i = 0; i < source.length; i++)
            if (!/\s/.test(source[i])) {
                offsets.push(i);
                compact += source[i];
            }
        const needle = from.replace(/\s/g, '');
        const start = compact.indexOf(needle);
        if (start < 0 || compact.indexOf(needle, start + 1) >= 0)
            throw Error('Mutation target changed: ' + name);
        fs.writeFileSync(
            path.join(tmp, 'src/Core.js'),
            source.slice(0, offsets[start]) +
                to +
                source.slice(offsets[start + needle.length - 1] + 1)
        );
        fs.copyFileSync(
            path.join(root, 'tests/core.test.js'),
            path.join(tmp, 'tests/core.test.js')
        );
        const r = spawnSync(
            process.execPath,
            ['--test', '--test-reporter=tap', path.join(tmp, 'tests/core.test.js')],
            { encoding: 'utf8', timeout: 15000 }
        );
        const found = r.stdout
            .split('\n')
            .some((x) => x.startsWith('not ok') && x.includes(expected));
        if (r.status !== 1 || !found)
            throw Error(
                'Mutation survived or test infrastructure failed: ' +
                    name +
                    '\n' +
                    r.stdout +
                    '\n' +
                    r.stderr
            );
        console.log('PASS detected: ' + name);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

const securityCases = [
    [
        'new version still vulnerable',
        'before.length>0&&after.length===0',
        'before.length>0',
        'SEC-01 reviewed advisory'
    ],
    [
        'lock same-version mutation',
        'previous.version!==item.version&&versionSafe(previous.version,item.version)',
        'versionSafe(previous.version,item.version)',
        'SEC-02 SEC-03 SEC-04'
    ]
];
for (const [name, from, to, expected] of securityCases) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'okusuri-security-mutation-'));
    try {
        for (const dir of ['scripts', 'tests', '.github']) fs.mkdirSync(path.join(tmp, dir));
        const source = fs.readFileSync(path.join(root, 'scripts/security-automerge.js'), 'utf8');
        const offsets = [];
        let compact = '';
        for (let i = 0; i < source.length; i++)
            if (!/\s/.test(source[i])) {
                offsets.push(i);
                compact += source[i];
            }
        const needle = from.replace(/\s/g, '');
        const start = compact.indexOf(needle);
        if (start < 0 || compact.indexOf(needle, start + 1) >= 0)
            throw Error('Mutation target changed: ' + name);
        fs.writeFileSync(
            path.join(tmp, 'scripts/security-automerge.js'),
            source.slice(0, offsets[start]) +
                to +
                source.slice(offsets[start + needle.length - 1] + 1)
        );
        fs.copyFileSync(
            path.join(root, 'tests/security-policy.test.js'),
            path.join(tmp, 'tests/security-policy.test.js')
        );
        fs.copyFileSync(
            path.join(root, '.github/dependabot.yml'),
            path.join(tmp, '.github/dependabot.yml')
        );
        const r = spawnSync(
            process.execPath,
            ['--test', '--test-reporter=tap', path.join(tmp, 'tests/security-policy.test.js')],
            { encoding: 'utf8', timeout: 15000 }
        );
        if (
            r.status !== 1 ||
            !r.stdout.split('\n').some((x) => x.startsWith('not ok') && x.includes(expected))
        )
            throw Error(
                'Mutation survived or test infrastructure failed: ' +
                    name +
                    '\n' +
                    r.stdout +
                    '\n' +
                    r.stderr
            );
        console.log('PASS detected: ' + name);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

const accessCases = [
    [
        'read without access check',
        'function getData() {\n    if (!allowedEmail_()) return null;',
        'function getData() {',
        'ACCESS-04'
    ],
    [
        'write without access check',
        'function mutate(req) {\n    if (!allowedEmail_()) return null;',
        'function mutate(req) {',
        'ACCESS-04'
    ],
    [
        'unknown identity falls back to owner',
        'const active = normalizeEmail_(Session.getActiveUser().getEmail());',
        'const active = normalizeEmail_(Session.getActiveUser().getEmail() || Session.getEffectiveUser().getEmail());',
        'ACCESS-03'
    ]
];
for (const [name, from, to, expected] of accessCases) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'okusuri-access-mutation-'));
    try {
        for (const dir of ['src', 'tests']) fs.mkdirSync(path.join(tmp, dir));
        for (const file of ['src/Core.js', 'tests/gas-mock.js', 'tests/access-control.test.js'])
            fs.copyFileSync(path.join(root, file), path.join(tmp, file));
        const source = fs.readFileSync(path.join(root, 'src/Code.js'), 'utf8');
        if (!source.includes(from) || source.indexOf(from) !== source.lastIndexOf(from))
            throw Error('Mutation target changed: ' + name);
        fs.writeFileSync(path.join(tmp, 'src/Code.js'), source.replace(from, to));
        const r = spawnSync(
            process.execPath,
            ['--test', '--test-reporter=tap', path.join(tmp, 'tests/access-control.test.js')],
            { encoding: 'utf8', timeout: 15000 }
        );
        if (
            r.status !== 1 ||
            !r.stdout.split('\n').some((x) => x.startsWith('not ok') && x.includes(expected))
        )
            throw Error('Mutation survived or infrastructure failed: ' + name + '\n' + r.stdout);
        console.log('PASS detected: ' + name);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}
