'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
function check(rootDir = root) {
    const git = (args, encoding = 'utf8') =>
        execFileSync('git', args, {
            cwd: rootDir,
            encoding,
            maxBuffer: 20 * 1024 * 1024,
            stdio: ['ignore', 'pipe', 'pipe']
        });
    let isRepo = false;
    try {
        isRepo =
            fs.realpathSync(git(['rev-parse', '--show-toplevel']).trim()) ===
            fs.realpathSync(rootDir);
    } catch {}
    const committed = isRepo && process.env.CI === 'true';
    const tracked = isRepo
        ? git(
              committed ? ['ls-tree', '-rz', '--name-only', 'HEAD'] : ['ls-files', '-z', '--cached']
          )
              .split('\0')
              .filter(Boolean)
        : [];
    const untracked =
        isRepo && !committed
            ? git(['ls-files', '-z', '--others', '--exclude-standard']).split('\0').filter(Boolean)
            : [];
    if (isRepo) {
        const entries = git(committed ? ['ls-tree', '-rz', 'HEAD'] : ['ls-files', '--stage', '-z'])
            .split('\0')
            .filter(Boolean);
        assert(
            entries.every((e) =>
                (committed
                    ? /^100(?:644|755) blob [0-9a-f]+\t/
                    : /^100(?:644|755) [0-9a-f]+ 0\t/
                ).test(e)
            ),
            'Symlink, submodule or unmerged path is not allowed'
        );
    }
    const trackedSet = new Set(tracked);
    function bytes(name) {
        if (trackedSet.has(name)) return git(['show', committed ? 'HEAD:' + name : ':' + name]);
        const file = path.join(rootDir, name);
        assert(fs.lstatSync(file).isFile(), `Not a regular file: ${name}`);
        return fs.readFileSync(file, 'utf8');
    }
    const manifest = JSON.parse(bytes('src/appsscript.json'));
    assert.deepEqual(
        manifest.webapp,
        { executeAs: 'USER_DEPLOYING', access: 'MYSELF' },
        'Web app must be owner-only'
    );
    assert(
        bytes('src/QRDecoder.html').startsWith('<!-- Optional local QR decoder.'),
        'Tracked decoder must remain placeholder'
    );
    const paths = isRepo ? [...tracked, ...untracked] : walk(rootDir);
    for (const name of new Set(paths)) {
        const parts = name.split(/[\\/]/),
            base = parts.at(-1),
            ext = path.extname(base).toLowerCase();
        assert(
            !parts.some((p) => ['private', 'backups', 'acceptance-evidence'].includes(p)),
            `Private path: ${name}`
        );
        assert(
            !['.clasp.json', '.clasprc.json', 'acceptance-results.json'].includes(base) &&
                !(base.startsWith('.env') && base !== '.env.example'),
            `Sensitive path: ${name}`
        );
        assert(
            !['.pem', '.key', '.p12', '.pfx', '.zip', '.bundle', '.tgz'].includes(ext),
            `Opaque archive: ${name}`
        );
        if (['.csv', '.png', '.jpg', '.jpeg', '.webp', '.pdf'].includes(ext))
            assert(
                name.replaceAll('\\', '/').startsWith('tests/fixtures/'),
                `Unexpected data/image: ${name}`
            );
        if (
            [
                '.js',
                '.mjs',
                '.html',
                '.json',
                '.md',
                '.txt',
                '.yml',
                '.yaml',
                '.csv',
                '.sh',
                '.toml',
                '.xml',
                '.ini'
            ].includes(ext) ||
            !ext
        )
            assert(
                !/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AIza[0-9A-Za-z_-]{35}/.test(
                    bytes(name)
                ),
                `Possible secret: ${name}`
            );
    }
}
function walk(dir, rel = '') {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const name = path.join(rel, e.name);
        if (
            e.isDirectory() &&
            [
                'node_modules',
                '.git',
                'artifacts',
                'reports',
                'playwright-report',
                'test-results'
            ].includes(e.name)
        )
            return [];
        return e.isDirectory() ? walk(path.join(dir, e.name), name) : [name];
    });
}
module.exports = { check };
if (require.main === module) {
    check();
    console.log(
        'PASS public paths, known secret patterns and owner-only manifest; manual PHI review still required'
    );
}
