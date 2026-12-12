'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { env } = require('./gas-mock');

const methods = [
    'setup',
    'getData',
    'operationStatus',
    'getBook',
    'getHistory',
    'previewImport',
    'mutate',
    'getOriginal',
    'exportBackup',
    'rebuildData',
    'restoreBackup'
];

function denyAll(ctx) {
    assert.equal(ctx.doGet().html, '');
    for (const method of methods) assert.equal(ctx[method](), null, method);
}

test('ACCESS-01 every public entrypoint denies unknown identity before any storage access', () => {
    const { ctx, auth, props, rows, files, cache } = env();
    const publicNames = [
        ...fs.readFileSync(require.resolve('../src/Code.js'), 'utf8').matchAll(
            /^function (\w+)\(/gm
        )
    ]
        .map((match) => match[1])
        .filter((name) => !name.endsWith('_'));
    assert.deepEqual(publicNames.sort(), ['doGet', ...methods].sort());
    const forbidden = () => assert.fail('protected service called by denied user');
    ctx.LockService.getScriptLock = forbidden;
    ctx.SpreadsheetApp.openById = forbidden;
    ctx.DriveApp.getFolderById = forbidden;
    ctx.DriveApp.getFileById = forbidden;
    ctx.CacheService.getScriptCache = forbidden;
    ctx.HtmlService.createTemplateFromFile = forbidden;
    for (const active of ['', 'other@example.com', 'owner@example.com.evil.test']) {
        auth.active = active;
        denyAll(ctx);
    }
    auth.active = 'owner@example.com';
    for (const raw of [undefined, '', ' ', 'not-an-email', 'owner@example.com,', '*@example.com']) {
        props.ALLOWED_EMAILS = raw;
        denyAll(ctx);
    }
    assert.equal(rows.length, 1);
    assert.equal(files.size, 0);
    assert.equal(cache.size, 0);
});

test('ACCESS-02 exact normalized match, multiple entries and revocation on subsequent calls', () => {
    const { ctx, auth, props } = env();
    props.ALLOWED_EMAILS = ' OWNER@example.com , second@example.com ';
    assert.equal(ctx.doGet().name, 'Index');
    assert.equal(ctx.getData().lots.length, 0);
    assert.equal(ctx.setup(), '既に初期化済み');
    auth.active = 'SECOND@EXAMPLE.COM';
    assert.equal(ctx.doGet().name, 'Index');
    assert.equal(ctx.getData().lots.length, 0);
    assert.equal(ctx.setup(), null);
    props.ALLOWED_EMAILS = 'owner@example.com';
    denyAll(ctx);
    auth.active = 'owner+alias@example.com';
    denyAll(ctx);
    auth.active = 'owner@example.com';
    assert.equal(ctx.getData().lots.length, 0);
});

test('ACCESS-03 identity and property failures fail closed without owner fallback', () => {
    const { ctx, auth, faults } = env();
    auth.effective = 'owner@example.com';
    for (const fault of ['activeEmail', 'allowlist']) {
        faults[fault] = 1;
        assert.equal(ctx.doGet().html, '');
        for (const method of methods) {
            faults[fault] = 1;
            assert.equal(ctx[method](), null, method);
        }
    }
    auth.active = '';
    denyAll(ctx);
});
