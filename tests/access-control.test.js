'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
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

test('ACCESS-01 all public entrypoints deny before storage access', () => {
    const { ctx, auth, props, rows, files, cache } = env();
    const src = path.join(__dirname, '../src');
    const publicNames = fs
        .readdirSync(src)
        .filter((name) => /\.(?:js|gs)$/.test(name))
        .flatMap((name) => {
            const code = fs.readFileSync(path.join(src, name), 'utf8');
            const matches = code.matchAll(/^(?:async\s+)?function\s+(\w+)\s*\(/gm);
            return [...matches].map((match) => match[1]);
        })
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
    const invalid = [undefined, '', ' ', 'not-an-email', 'owner@example.com,', '*@example.com'];
    for (const raw of invalid) {
        props.ALLOWED_EMAILS = raw;
        denyAll(ctx);
    }
    assert.equal(rows.length, 1);
    assert.equal(files.size, 0);
    assert.equal(cache.size, 0);
});

test('ACCESS-02 normalized exact match and revocation', () => {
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

test('ACCESS-04 denied valid requests cannot read or change a populated ledger', () => {
    const { ctx, auth, rows, files, cache } = env();
    const source =
        'JAHISTC08,1\n5,20261212,1\n11,架空薬局\n51,架空病院\n201,1,架空薬A,3,錠,1,,1\n301,1,毎食後,7,日分,1,1,,1';
    const hash = ctx.previewImport([source]).documents[0].hash;
    const req = {
        id: 'r-access-seed-00000001',
        type: 'import',
        payload: { sources: [source], hash, quantities: ['12'] }
    };
    const imported = ctx.mutate(req);
    assert.equal(imported.lots.length, 1);
    assert.equal(ctx.getOriginal(hash), source);
    assert.equal(ctx.getBook().length, 1);
    ctx.mutate({
        id: 'r-access-seed-take-00001',
        type: 'take',
        payload: {
            at: new Date().toISOString().slice(0, 19) + 'Z',
            items: [{ lotId: imported.lots[0].id, qty: '1', status: 'taken' }]
        }
    });
    assert.equal(ctx.getHistory({ offset: 0 }).total, 1);
    const validUpdate = {
        id: 'r-access-other-00000002',
        type: 'manual',
        payload: { name: '架空薬B', unit: '錠', qty: '10', date: ctx.getData().today }
    };
    const backup = ctx.exportBackup();
    const state = JSON.stringify([rows, [...files.keys()], [...cache]]);
    const forbidden = () => assert.fail('protected service called by denied user');
    const services = [
        [ctx.LockService, 'getScriptLock'],
        [ctx.SpreadsheetApp, 'openById'],
        [ctx.DriveApp, 'getFolderById'],
        [ctx.DriveApp, 'getFileById'],
        [ctx.CacheService, 'getScriptCache']
    ];
    const originals = services.map(([service, key]) => service[key]);
    for (const [service, key] of services) service[key] = forbidden;
    auth.active = 'other@example.com';
    const requests = {
        setup: [],
        getData: [],
        operationStatus: [req.id, req],
        getBook: [],
        getHistory: [{ offset: 0 }],
        previewImport: [[source]],
        mutate: [validUpdate],
        getOriginal: [hash],
        exportBackup: [],
        rebuildData: [],
        restoreBackup: [backup, '空の台帳に復元']
    };
    for (const [name, args] of Object.entries(requests))
        assert.equal(ctx[name](...args), null, name);
    assert.equal(JSON.stringify([rows, [...files.keys()], [...cache]]), state);
    // The identical request must be valid on the same ledger once permission is restored.
    services.forEach(([service, key], i) => {
        service[key] = originals[i];
    });
    auth.active = 'owner@example.com';
    const priorRows = rows.length;
    assert.equal(ctx.mutate(validUpdate).lots.length, 2);
    assert.equal(rows.length, priorRows + 1);
});

test('ACCESS-05 malformed entries reject the whole allowlist', () => {
    const { ctx, props } = env();
    for (const invalid of [
        'other..user@example.com',
        '.other@example.com',
        'other.@example.com',
        'other@-example.com',
        'other@example-.com',
        'other@exam_ple.com',
        'other@example.com@',
        'a'.repeat(65) + '@example.com',
        'other@' + 'a'.repeat(64) + '.com'
    ]) {
        props.ALLOWED_EMAILS = 'owner@example.com,' + invalid;
        assert.equal(ctx.getData(), null, invalid);
    }
    props.ALLOWED_EMAILS = 'owner@example.com,other+tag@sub.example.com';
    assert.equal(ctx.getData().lots.length, 0);
});
