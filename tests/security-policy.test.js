const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const p = require('../scripts/security-automerge');
const hold = (f) => assert.throws(f, p.Hold);
const config = fs.readFileSync(path.join(__dirname, '../.github/dependabot.yml'), 'utf8');
test('security semver', () => {
    for (const [old, next, expected] of [
        ['1.2.3', '1.3.0', true],
        ['1.2.3', '1.2.4', true],
        ['1.2.3', '2.0.0', false],
        ['0.21.3', '0.22.0', false],
        ['0.21.3', '0.21.4', true],
        ['1.2.3', '1.2.2', false],
        ['1.2.3', '1.2.4-beta', false],
        ['1.2.3', '1.02.4', false]
    ])
        assert.equal(p.versionSafe(old, next), expected);
});
test('security-only config', () => {
    p.checkSecurityConfig(config);
    hold(() => p.checkSecurityConfig(config.replace('limit: 0', 'limit: 5')));
});
test('security file allowlist', () => {
    p.checkFiles('npm_and_yarn', [{ filename: 'package-lock.json', status: 'modified' }]);
    for (const [filename, status] of [
        ['src/Core.js', 'modified'],
        ['.github/workflows/ci.yml', 'modified'],
        ['.node-version', 'modified'],
        ['.python-version', 'modified'],
        ['package-lock.json', 'added'],
        ['package.json', 'modified']
    ])
        hold(() => p.checkFiles('npm_and_yarn', [{ filename, status }]));
    hold(() => p.checkFiles('pip', [{ filename: 'requirements-dev.txt', status: 'modified' }]));
});
const jobs = () => p.JOBS.map((name) => ({ name, status: 'completed', conclusion: 'success' }));
test('security requires all CI jobs', () => {
    p.checkJobs(jobs());
    hold(() => p.checkJobs(jobs().slice(1)));
    for (const conclusion of ['failure', 'skipped', 'cancelled', 'neutral']) {
        const bad = jobs();
        bad[0].conclusion = conclusion;
        hold(() => p.checkJobs(bad));
    }
});
const rules = () => [
    {
        type: 'required_status_checks',
        parameters: {
            strict_required_status_checks_policy: true,
            required_status_checks: [{ context: p.GATE }]
        }
    },
    { type: 'pull_request' }
];
test('security requires strict ruleset', () => {
    p.checkRules(rules());
    hold(() => p.checkRules([]));
    const r = rules();
    r[0].parameters.strict_required_status_checks_policy = false;
    hold(() => p.checkRules(r));
});
test('security manifest changes only versions', () => {
    const a = { devDependencies: { lib: '1.2.3' }, scripts: { test: 'node test' } },
        b = { devDependencies: { lib: '1.2.4' }, scripts: { test: 'node test' } };
    p.npmManifest(JSON.stringify(a), JSON.stringify(b));
    b.scripts.test = 'true';
    hold(() => p.npmManifest(JSON.stringify(a), JSON.stringify(b)));
    b.scripts.test = a.scripts.test;
    b.devDependencies.another = '1.0.0';
    hold(() => p.npmManifest(JSON.stringify(a), JSON.stringify(b)));
});
const lock = (v, url = `https://registry.npmjs.org/lib/-/lib-${v}.tgz`, extra = {}) =>
    JSON.stringify({
        lockfileVersion: 3,
        packages: {
            '': {},
            'node_modules/lib': {
                version: v,
                resolved: url,
                integrity: 'sha512-' + Buffer.alloc(64, v.endsWith('3') ? 3 : 4).toString('base64'),
                ...extra
            }
        }
    });
test('security lockfile registry and versions', () => {
    p.npmLock(lock('1.2.3'), lock('1.2.4'));
    for (const next of [
        lock('2.0.0'),
        lock('1.2.4', 'https://example.com/lib.tgz'),
        lock('1.2.4', undefined, { integrity: '' }),
        lock('1.2.4', undefined, { link: true })
    ])
        hold(() => p.npmLock(lock('1.2.3'), next));
});
test('security lockfile root cannot change scripts', () => {
    const a = JSON.parse(lock('1.2.3')),
        b = JSON.parse(lock('1.2.4'));
    a.packages[''].scripts = { test: 'node test' };
    b.packages[''].scripts = { test: 'true' };
    hold(() => p.npmLock(JSON.stringify(a), JSON.stringify(b)));
});
function scenario() {
    const repo = 'owner/repo',
        sha = 'a'.repeat(40),
        base = 'b'.repeat(40),
        branch = 'dependabot/npm_and_yarn/lib-1.2.4';
    const run = {
        head_sha: sha,
        head_branch: branch,
        actor: { login: p.BOT },
        repository: { full_name: repo },
        path: '.github/workflows/ci.yml',
        event: 'pull_request',
        conclusion: 'success',
        id: 12,
        run_attempt: 1
    };
    const pr = {
        number: 3,
        state: 'open',
        draft: false,
        user: { login: p.BOT },
        base: { ref: 'main', sha: base, repo: { full_name: repo } },
        head: { ref: branch, sha, repo: { full_name: repo } },
        changed_files: 1,
        mergeable_state: 'clean'
    };
    return { repo, sha, base, run, pr };
}
test('security PR identity', () => {
    const { repo, run, pr } = scenario();
    assert.equal(p.checkPr(pr, run, repo), 'npm_and_yarn');
    hold(() => p.checkPr(pr, { ...run, head_sha: 'b'.repeat(40) }, repo));
    hold(() => p.checkPr({ ...pr, user: { login: 'person' } }, run, repo));
    hold(() =>
        p.checkPr({ ...pr, head: { ...pr.head, repo: { full_name: 'fork/repo' } } }, run, repo)
    );
});
test('security API pagination and transport fail closed', async () => {
    let call = 0;
    assert.equal(
        (await p.pages(async () => (++call === 1 ? Array(100).fill(1) : [2]), '/list')).length,
        101
    );
    await assert.rejects(
        p.pages(async () => Array(100).fill(1), '/list'),
        p.Hold
    );
    const api = p.createApi({ GH_TOKEN: 'synthetic' }, async (url, opts) => {
        assert.equal(opts.redirect, 'error');
        assert.equal(opts.method, 'PUT');
        assert.deepEqual(JSON.parse(opts.body), { sha: 'x' });
        return { ok: true, json: async () => ({ merged: true }) };
    });
    assert.deepEqual(await api('/merge', 'PUT', { sha: 'x' }), { merged: true });
    await assert.rejects(
        p.createApi({ GH_TOKEN: 'synthetic' }, async () => ({ ok: false, status: 403 }))('/merge'),
        /403/
    );
});
test('security end-to-end exact SHA and failure scenarios', async () => {
    const { repo, sha, base, run, pr } = scenario();
    const jobList = jobs(),
        commits = [{ sha, author: { login: p.BOT }, commit: { verification: { verified: true } } }],
        dispatches = [],
        files = [{ filename: 'package-lock.json', status: 'modified' }],
        merges = [];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'security-policy-'));
    try {
        const event = path.join(dir, 'event.json');
        fs.writeFileSync(event, JSON.stringify({ workflow_run: run }));
        const env = { GITHUB_REPOSITORY: repo, GITHUB_EVENT_PATH: event, GITHUB_SHA: base };
        const api = async (url, method = 'GET', data) => {
            if (url.startsWith('/advisories?'))
                return url.includes('1.2.3')
                    ? [
                          {
                              type: 'reviewed',
                              withdrawn_at: null,
                              ghsa_id: 'GHSA-abcd-1234-efgh',
                              vulnerabilities: [
                                  {
                                      package: { ecosystem: 'npm', name: 'lib' },
                                      first_patched_version: '1.2.4'
                                  }
                              ]
                          }
                      ]
                    : [];
            if (url.endsWith('/dispatches')) {
                assert.equal(method, 'POST');
                assert.deepEqual(data, { ref: 'main' });
                dispatches.push(data);
                return null;
            }
            if (url.endsWith('/rules/branches/main')) return rules();
            if (url.includes('/pulls?')) return [pr];
            if (url.includes('/runs?')) return { workflow_runs: [run] };
            if (url.includes('/jobs?')) return { jobs: jobList };
            if (url.includes('/commits?')) return commits;
            if (url.includes('/files?')) return files;
            if (url.includes('/contents/')) {
                const body = url.includes('QRDecoder')
                    ? '<!-- Optional local QR decoder.'
                    : lock(url.endsWith(base) ? '1.2.3' : '1.2.4');
                return { encoding: 'base64', content: Buffer.from(body).toString('base64') };
            }
            if (url.endsWith('/pulls/3')) return pr;
            if (url.endsWith('/merge')) {
                assert.equal(method, 'PUT');
                assert.deepEqual(data, { sha, merge_method: 'squash' });
                merges.push(data);
                return { merged: true };
            }
            throw Error(url);
        };
        const go = () => p.main({ env, api });
        await go();
        assert.equal(merges.length, 1);
        assert.equal(dispatches.length, 1);
        jobList[0].conclusion = 'failure';
        await assert.rejects(go(), p.Hold);
        jobList[0].conclusion = 'success';
        commits[0].commit.verification.verified = false;
        await assert.rejects(go(), p.Hold);
        commits[0].commit.verification.verified = true;
        pr.mergeable_state = 'behind';
        await assert.rejects(go(), p.Hold);
        assert.equal(merges.length, 1);
        assert.equal(dispatches.length, 1);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('SEC-02 SEC-03 SEC-04 lock change restrictions', () => {
    const old = lock('1.2.3');
    for (const patch of [
        { resolved: 'https://registry.npmjs.org/lib/-/other.tgz' },
        { integrity: 'sha512-' + Buffer.alloc(64, 9).toString('base64') }
    ]) {
        const next = JSON.parse(old);
        Object.assign(next.packages['node_modules/lib'], patch);
        hold(() => p.npmLock(old, JSON.stringify(next)));
    }
    const next = JSON.parse(lock('1.2.4'));
    next.packages['node_modules/new'] = next.packages['node_modules/lib'];
    hold(() => p.npmLock(old, JSON.stringify(next)));
});
test('SEC-01 reviewed advisory required for every changed version', async () => {
    const changes = [{ name: 'lib', old: '1.2.3', next: '1.2.4' }];
    const advisory = {
        type: 'reviewed',
        withdrawn_at: null,
        ghsa_id: 'GHSA-abcd-1234-efgh',
        vulnerabilities: [
            { package: { ecosystem: 'npm', name: 'lib' }, first_patched_version: '1.2.4' }
        ]
    };
    await assert.rejects(
        p.checkAdvisories(async () => [], changes),
        p.Hold
    );
    await assert.rejects(
        p.checkAdvisories(async () => [advisory], changes),
        p.Hold
    );
    assert.deepEqual(
        await p.checkAdvisories(async (url) => (url.includes('1.2.3') ? [advisory] : []), changes),
        [advisory.ghsa_id]
    );
    await assert.rejects(
        p.checkAdvisories(async () => {
            throw Error('network');
        }, changes),
        /network/
    );
});
