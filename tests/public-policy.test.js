const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { check } = require('./public-check');
test('PUB-01 detects staged secret despite clean working copy', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'public-guard-'));
    const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    const old = process.env.CI;
    delete process.env.CI;
    try {
        git('init');
        fs.mkdirSync(path.join(root, 'src'));
        for (const f of ['appsscript.json', 'QRDecoder.html'])
            fs.copyFileSync(path.join(__dirname, '../src', f), path.join(root, 'src', f));
        const file = path.join(root, 'test.txt');
        fs.writeFileSync(file, 'gh' + 'p_' + 'A'.repeat(36));
        git('add', '.');
        fs.writeFileSync(file, 'clean');
        assert.throws(() => check(root), /Possible secret: test.txt/);
        git('add', '.');
        check(root);
    } finally {
        if (old === undefined) delete process.env.CI;
        else process.env.CI = old;
        fs.rmSync(root, { recursive: true, force: true });
    }
});
