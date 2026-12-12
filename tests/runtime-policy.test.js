const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { expected, matches, npmExpected, checkNpm } = require('../scripts/check-runtime');
const { checkSecurityConfig } = require('../scripts/security-automerge');
const root = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
test('exact Node runtime settings', () => {
    assert.match(expected, /^\d+\.\d+\.\d+$/);
    assert.equal(JSON.parse(read('package.json')).engines.node, expected);
    assert.equal(
        JSON.parse(read('.devcontainer/devcontainer.json')).features[
            'ghcr.io/devcontainers/features/node:1'
        ].version,
        expected
    );
});
test('runtime mismatch detected', () => {
    assert(matches(expected));
    assert(!matches('0.0.0'));
    assert(!matches(expected + '.0'));
});
test('CI uses Node version file and guards runtime', () => {
    for (const file of ['ci.yml', 'security-automerge.yml']) {
        const text = read('.github/workflows/' + file);
        const count = (text.match(/uses: actions\/setup-node@/g) || []).length;
        assert(count > 0);
        assert.equal(count, (text.match(/node-version-file: \.node-version/g) || []).length);
        assert.equal(count, (text.match(/run: node scripts\/check-runtime\.js/g) || []).length);
        assert(!/setup-python|shell: python|\bpython\s|\bpip\s/.test(text));
    }
});
test('npm dependencies exact and security-only config', () => {
    for (const version of Object.values(JSON.parse(read('package.json')).devDependencies))
        assert.match(version, /^\d+\.\d+\.\d+$/);
    checkSecurityConfig(read('.github/dependabot.yml'));
});
test('no Python source or runtime config', () => {
    for (const dir of ['scripts', 'tests'])
        assert(!fs.readdirSync(path.join(root, dir)).some((f) => f.endsWith('.py')));
    for (const f of ['.python-version', 'requirements-dev.txt'])
        assert(!fs.existsSync(path.join(root, f)));
});

test('npm runtime version matches manifest and rejects drift', () => {
    const pkg = JSON.parse(read('package.json'));
    assert.match(npmExpected, /^\d+\.\d+\.\d+$/);
    assert.equal(pkg.packageManager, 'npm@' + npmExpected);
    assert(checkNpm(npmExpected));
    assert(!checkNpm('0.0.0'));
});
