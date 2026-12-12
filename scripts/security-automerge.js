'use strict';
// Privileged workflow: trusted main code + API metadata only; no PR code or dependencies.
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const BOT = 'dependabot[bot]',
    GATE = 'CI quality gate';
const JOBS = [
    'Lint / Formatter / lockfile',
    'Unit / mocked GAS integration / coverage',
    'Critical-rule mutation',
    'Browser (chromium)',
    'Browser (firefox)',
    'Browser (webkit)',
    'QR decoder (chromium)',
    'QR decoder (firefox)',
    'QR decoder (webkit)',
    'Local rendering performance',
    'Automated accessibility (axe)',
    'Public repo guard / owner-only manifest',
    GATE
];
const SECURITY_CONFIG = [
    'version: 2',
    'updates:',
    ...['npm', 'github-actions'].flatMap((ecosystem) => [
        `  - package-ecosystem: ${ecosystem}`,
        '    directory: /',
        '    schedule:',
        '      interval: daily',
        '    open-pull-requests-limit: 0'
    ])
];
class Hold extends Error {}
function requireCondition(condition, reason) {
    if (!condition) throw new Hold(reason);
}
function checkSecurityConfig(text) {
    requireCondition(
        isDeepStrictEqual(
            text
                .split(/\r?\n/)
                .filter((line) => line.trim())
                .map((line) => line.trimEnd()),
            SECURITY_CONFIG
        ),
        'security-only Dependabot configuration changed; review policy'
    );
}
function versionSafe(old, next) {
    const parse = (s) =>
        typeof s === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(s)
            ? s.split('.').map(Number)
            : null;
    const a = parse(old),
        b = parse(next);
    return !!(
        a &&
        b &&
        a.every(Number.isSafeInteger) &&
        b.every(Number.isSafeInteger) &&
        a[0] === b[0] &&
        (a[0] !== 0 || a[1] === b[1]) &&
        (b[1] > a[1] || (b[1] === a[1] && b[2] >= a[2]))
    );
}
function compareVersions(old, next) {
    requireCondition(
        isDeepStrictEqual(Object.keys(old).sort(), Object.keys(next).sort()),
        'dependency set changed'
    );
    requireCondition(
        Object.keys(old).every((k) => old[k] === next[k] || versionSafe(old[k], next[k])),
        'major, pre-1.0 minor, downgrade or ambiguous version'
    );
}
function npmManifest(old, next) {
    const a = JSON.parse(old),
        b = JSON.parse(next);
    for (const key of [
        'dependencies',
        'devDependencies',
        'optionalDependencies',
        'peerDependencies'
    ]) {
        compareVersions(a[key] || {}, b[key] || {});
        delete a[key];
        delete b[key];
    }
    requireCondition(isDeepStrictEqual(a, b), 'non-dependency package.json changes');
}
function npmLock(old, next) {
    const a = JSON.parse(old),
        b = JSON.parse(next);
    requireCondition(
        a.lockfileVersion === 3 && b.lockfileVersion === 3,
        'unsupported lockfile format'
    );
    const pa = a.packages,
        pb = b.packages;
    requireCondition(pa && pb && pa[''] && pb[''], 'missing lock packages');
    requireCondition(
        isDeepStrictEqual(Object.keys(pa).sort(), Object.keys(pb).sort()),
        'lock dependency added or removed; review'
    );
    const { packages: ignoredA, ...metaA } = a,
        { packages: ignoredB, ...metaB } = b;
    requireCondition(isDeepStrictEqual(metaA, metaB), 'lockfile metadata changed');
    const changes = [];
    for (const [key, item] of Object.entries(pb)) {
        if (!key) continue;
        const previous = pa[key];
        if (isDeepStrictEqual(previous, item)) continue;
        requireCondition(
            previous.version !== item.version && versionSafe(previous.version, item.version),
            'same-version metadata change, major or downgrade'
        );
        const name = key.split('node_modules/').at(-1);
        requireCondition(
            /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(name) &&
                (!item.name || item.name === name) &&
                (!previous.name || previous.name === name),
            'ambiguous package identity'
        );
        let url;
        try {
            url = new URL(item.resolved);
        } catch {
            throw new Hold('invalid lock URL');
        }
        const expected = '/' + name + '/-/' + name.split('/').at(-1) + '-' + item.version + '.tgz';
        requireCondition(
            url.origin === 'https://registry.npmjs.org' &&
                !url.username &&
                !url.password &&
                !url.search &&
                !url.hash &&
                decodeURIComponent(url.pathname) === expected &&
                /^sha512-[A-Za-z0-9+/]{86}==$/.test(item.integrity || '') &&
                !item.link,
            'non-registry or unverified lock entry'
        );
        changes.push({ name, old: previous.version, next: item.version });
    }
    npmManifest(JSON.stringify(pa['']), JSON.stringify(pb['']));
    requireCondition(changes.length > 0, 'no version update');
    return changes;
}
// Public reviewed advisory queries use the package and exact version filter; no PR body or label trust.
async function checkAdvisories(api, changes) {
    const evidence = [];
    for (const c of changes) {
        const query = (version) =>
            '/advisories?' +
            new URLSearchParams({
                ecosystem: 'npm',
                type: 'reviewed',
                affects: c.name + '@' + version
            });
        const matches = async (version) => {
            const rows = await pages(api, query(version));
            for (const row of rows)
                requireCondition(
                    row.type === 'reviewed' &&
                        !row.withdrawn_at &&
                        /^GHSA-[a-z0-9-]+$/.test(row.ghsa_id) &&
                        Array.isArray(row.vulnerabilities) &&
                        row.vulnerabilities.some(
                            (v) => v.package?.ecosystem === 'npm' && v.package.name === c.name
                        ),
                    'unexpected advisory response'
                );
            return rows;
        };
        const before = await matches(c.old),
            after = await matches(c.next);
        requireCondition(
            before.length > 0 && after.length === 0,
            'HOLD_SECURITY: no reviewed vulnerable old version or new version still vulnerable: ' +
                c.name
        );
        requireCondition(
            before.some((a) =>
                a.vulnerabilities.some(
                    (v) =>
                        v.package?.ecosystem === 'npm' &&
                        v.package.name === c.name &&
                        v.first_patched_version === c.next
                )
            ),
            'HOLD_SECURITY: update is not an explicitly identified first patched version: ' + c.name
        );
        evidence.push(...before.map((a) => a.ghsa_id));
    }
    return [...new Set(evidence)];
}
function checkFiles(ecosystem, files) {
    requireCondition(ecosystem === 'npm_and_yarn', 'manual-review ecosystem');
    const paths = new Set(files.map((f) => f.filename));
    requireCondition(
        paths.size === files.length &&
            paths.size > 0 &&
            [...paths].every((p) => ['package.json', 'package-lock.json'].includes(p)),
        'non-allowlisted changed file'
    );
    requireCondition(
        files.every((f) => f.status === 'modified'),
        'file added, deleted or renamed'
    );
    requireCondition(paths.has('package-lock.json'), 'npm lockfile must be updated');
    return [...paths].sort();
}
function checkJobs(jobs) {
    requireCondition(
        jobs.length === JOBS.length &&
            isDeepStrictEqual(jobs.map((j) => j.name).sort(), [...JOBS].sort()),
        'missing or unexpected CI jobs'
    );
    requireCondition(
        jobs.every((j) => j.status === 'completed' && j.conclusion === 'success'),
        'CI failed, skipped or cancelled'
    );
}
function checkRules(rules) {
    requireCondition(
        rules.some((r) => r.type === 'pull_request') &&
            rules.some(
                (r) =>
                    r.type === 'required_status_checks' &&
                    r.parameters?.strict_required_status_checks_policy === true &&
                    r.parameters.required_status_checks?.some((s) => s.context === GATE)
            ),
        'active main ruleset with strict CI gate required'
    );
}
function checkPr(pr, run, repo) {
    requireCondition(
        pr.state === 'open' && !pr.draft && pr.user.login === BOT,
        'not open Dependabot PR'
    );
    requireCondition(
        pr.base.ref === 'main' &&
            pr.base.repo.full_name === repo &&
            pr.head.repo.full_name === repo,
        'wrong base or fork'
    );
    requireCondition(
        pr.head.sha === run.head_sha && pr.head.ref === run.head_branch,
        'stale CI head'
    );
    const branch = pr.head.ref.split('/');
    requireCondition(
        branch.length >= 3 && branch[0] === 'dependabot' && branch[1] === 'npm_and_yarn',
        'manual-review ecosystem'
    );
    return branch[1];
}
function createApi(env = process.env, fetchImpl = fetch) {
    return async (endpoint, method = 'GET', data) => {
        const response = await fetchImpl(
            (env.GITHUB_API_URL || 'https://api.github.com') + endpoint,
            {
                method,
                headers: {
                    Authorization: `Bearer ${env.GH_TOKEN}`,
                    Accept: 'application/vnd.github+json',
                    'X-GitHub-Api-Version': '2022-11-28',
                    'Content-Type': 'application/json'
                },
                redirect: 'error',
                signal: AbortSignal.timeout(30000),
                ...(data === undefined ? {} : { body: JSON.stringify(data) })
            }
        );
        if (!response.ok)
            throw Error(`GitHub API ${response.status}: ${method} ${endpoint.split('?')[0]}`);
        return response.status === 204 ? null : response.json();
    };
}
async function pages(api, endpoint, key) {
    const result = [];
    for (let n = 1; n <= 10; n++) {
        const value = await api(
                `${endpoint}${endpoint.includes('?') ? '&' : '?'}per_page=100&page=${n}`
            ),
            rows = key ? value[key] : value;
        requireCondition(Array.isArray(rows), 'unexpected API pagination response');
        result.push(...rows);
        if (rows.length < 100) return result;
    }
    throw new Hold('API pagination limit exceeded');
}
async function content(api, prefix, filename, sha) {
    const obj = await api(
        `${prefix}/contents/${encodeURIComponent(filename)}?ref=${encodeURIComponent(sha)}`
    );
    requireCondition(
        obj.encoding === 'base64' && typeof obj.content === 'string',
        'unsupported file response'
    );
    return Buffer.from(obj.content, 'base64').toString('utf8');
}
async function main({
    env = process.env,
    api = createApi(env),
    readConfig = () => fs.readFileSync(path.join(__dirname, '../.github/dependabot.yml'), 'utf8')
} = {}) {
    const repo = env.GITHUB_REPOSITORY,
        prefix = `/repos/${repo}`;
    const run = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).workflow_run;
    requireCondition(
        run.event === 'pull_request' &&
            run.conclusion === 'success' &&
            run.actor.login === BOT &&
            run.repository.full_name === repo &&
            run.path === '.github/workflows/ci.yml',
        'untrusted CI run'
    );
    checkSecurityConfig(readConfig());
    checkRules(await api(prefix + '/rules/branches/main'));
    const query = new URLSearchParams({
        state: 'open',
        base: 'main',
        head: repo.split('/')[0] + ':' + run.head_branch
    });
    const candidates = await pages(api, prefix + '/pulls?' + query);
    requireCondition(candidates.length === 1, 'no unique open PR');
    const pr = candidates[0],
        ecosystem = checkPr(pr, run, repo),
        n = pr.number,
        base = pr.base.sha,
        head = pr.head.sha;
    requireCondition(
        env.GITHUB_SHA === base,
        'trusted workflow revision differs from current base'
    );
    requireCondition(
        (await content(api, prefix, 'src/QRDecoder.html', base)).startsWith(
            '<!-- Optional local QR decoder.'
        ),
        'tracked decoder is not a placeholder; manual regeneration required'
    );
    const latest = (
        await api(
            `${prefix}/actions/workflows/ci.yml/runs?` +
                new URLSearchParams({ event: 'pull_request', head_sha: head, per_page: '1' })
        )
    ).workflow_runs;
    requireCondition(
        latest.length === 1 &&
            latest[0].id === run.id &&
            latest[0].run_attempt === run.run_attempt &&
            latest[0].conclusion === 'success',
        'not latest successful CI attempt'
    );
    checkJobs(
        await pages(
            api,
            `${prefix}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`,
            'jobs'
        )
    );
    const commits = await pages(api, `${prefix}/pulls/${n}/commits`);
    requireCondition(
        commits.length > 0 &&
            commits.at(-1).sha === head &&
            commits.every(
                (c) => c.author?.login === BOT && c.commit.verification.verified === true
            ),
        'unsigned or non-Dependabot commit'
    );
    let changes;
    const files = await pages(api, `${prefix}/pulls/${n}/files`);
    requireCondition(files.length === pr.changed_files, 'incomplete changed file list');
    for (const filename of checkFiles(ecosystem, files)) {
        const old = await content(api, prefix, filename, base),
            next = await content(api, prefix, filename, head);
        if (filename === 'package.json') npmManifest(old, next);
        else changes = npmLock(old, next);
    }
    const evidence = await checkAdvisories(api, changes);
    console.log('Reviewed advisory evidence: ' + evidence.join(', '));
    const current = await api(`${prefix}/pulls/${n}`);
    checkPr(current, run, repo);
    requireCondition(
        current.base.sha === base && current.mergeable_state === 'clean',
        'base changed or merge not clean'
    );
    const result = await api(`${prefix}/pulls/${n}/merge`, 'PUT', {
        sha: head,
        merge_method: 'squash'
    });
    if (!result.merged) throw Error('GitHub did not merge the PR');
    console.log(`MERGED PR #${n} at tested head ${head}`);
    summary(env, `MERGED PR #${n}; advisories: ${evidence.join(', ')}`);
    await api(prefix + '/actions/workflows/ci.yml/dispatches', 'POST', { ref: 'main' });
    summary(env, 'Main CI dispatch requested.');
}
function summary(env, message) {
    if (env.GITHUB_STEP_SUMMARY)
        fs.appendFileSync(env.GITHUB_STEP_SUMMARY, message.replace(/[\r\n]/g, ' ') + '\n');
}
module.exports = {
    checkAdvisories,
    BOT,
    GATE,
    JOBS,
    Hold,
    checkSecurityConfig,
    versionSafe,
    compareVersions,
    npmManifest,
    npmLock,
    checkFiles,
    checkJobs,
    checkRules,
    checkPr,
    createApi,
    pages,
    content,
    main
};
if (require.main === module)
    main().catch((e) => {
        if (e instanceof Hold) {
            console.log(`MANUAL_REVIEW: ${e.message}`);
            summary(process.env, `HOLD: ${e.message}`);
        } else {
            summary(process.env, 'ERROR: ' + e.message);
            console.error(e);
            process.exitCode = 1;
        }
    });
