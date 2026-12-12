'use strict';
const test = require('node:test'),
    assert = require('node:assert/strict'),
    fs = require('node:fs'),
    vm = require('node:vm'),
    crypto = require('node:crypto');
const { env } = require('./gas-mock');
const source =
    'JAHISTC08,1\n5,20261212,1\n11,架空薬局\n51,架空病院\n201,1,架空薬A,3,錠,1,,1\n301,1,毎食後,7,日分,1,1,,1';
const request = (type, payload) => ({ id: 'r-' + crypto.randomUUID(), type, payload });
const manual = () =>
    request('manual', {
        name: '架空薬A',
        unit: '錠',
        qty: '10',
        date: '2026-12-12',
        usage: '',
        pharmacy: ''
    });
test('import preview, confirmed amount, archive and duplicate prevention', () => {
    const { ctx, rows, files } = env();
    const p = ctx.previewImport([source]);
    const d = p.documents[0];
    assert.equal(d.visits[0].items[0].suggested, 21);
    assert.equal(d.indices[0], 0);
    const req = request('import', { sources: [source], hash: d.hash, quantities: ['12'] });
    const v = ctx.mutate(req);
    assert.equal(v.lots[0].balance, 1200000);
    assert.equal(files.size, 1);
    assert.equal(rows.length, 2);
    assert.equal(ctx.getOriginal(d.hash), source);
    assert.equal(ctx.previewImport([source]).documents[0].duplicate, true);
    assert.throws(() => ctx.mutate(request('import', req.payload)));
});
test('INV-04 idempotent retry is one journal row; mismatched request rejected', () => {
    const { ctx, rows } = env(),
        req = manual();
    ctx.mutate(req);
    ctx.mutate(req);
    assert.equal(rows.length, 2);
    assert.throws(() => ctx.mutate({ ...req, payload: { ...req.payload, qty: '11' } }));
});
test('incomplete split cannot commit', () => {
    const { ctx, rows, files } = env();
    const src = 'JAHISTC08,1\n911,12345678901234,2,1\n5,20261212,1';
    const p = ctx.previewImport([src]);
    assert.equal(p.pending.length, 1);
    assert.throws(() =>
        ctx.mutate(request('import', { sources: [src], hash: 'x', quantities: [] }))
    );
    assert.equal(rows.length, 1);
    assert.equal(files.size, 0);
});
test('invalid quantity or changed hash does not write', () => {
    const { ctx, rows, files } = env();
    const d = ctx.previewImport([source]).documents[0];
    for (const [hash, quantities] of [
        ['bad', ['1']],
        [d.hash, []],
        [d.hash, ['-1']]
    ])
        assert.throws(() => ctx.mutate(request('import', { sources: [source], hash, quantities })));
    assert.equal(rows.length, 1);
    assert.equal(files.size, 0);
});
test('manual, take, undo, backup', () => {
    const { ctx, rows } = env();
    const v = ctx.mutate(manual()),
        lotId = v.lots[0].id;
    const at = new Date(Date.now() - 120000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const req = request('take', { at, items: [{ lotId, status: 'taken', qty: '2', slot: '' }] });
    assert.equal(ctx.mutate(req).lots[0].balance, 800000);
    assert.equal(ctx.mutate(req).lots[0].balance, 800000);
    assert.equal(ctx.mutate(request('undo', { target: req.id })).lots[0].balance, 1000000);
    assert.equal(JSON.parse(ctx.exportBackup()).events.length, 3);
    assert.equal(rows.length, 4);
});

test('warm mutations avoid full sheet read; cold cache replays once', () => {
    const { ctx, cache, metrics } = env();
    ctx.mutate(manual());
    metrics.reads = metrics.rows = 0;
    ctx.mutate(manual());
    assert.equal(metrics.reads, 0);
    cache.clear();
    ctx.mutate(manual());
    assert.equal(metrics.reads, 1);
    assert.equal(metrics.rows, 2);
});
test('history paging and slim home; idempotent status', () => {
    const { ctx } = env();
    const v = ctx.mutate(manual()),
        lotId = v.lots[0].id,
        at = '2020-01-01T00:00:00Z';
    for (let i = 0; i < 51; i++)
        ctx.mutate(request('take', { at, items: [{ lotId, status: 'taken', qty: '0.1' }] }));
    assert.equal(ctx.getData().logs.length, 0);
    assert.equal(ctx.getHistory({ offset: 0 }).rows.length, 50);
    assert.equal(ctx.getHistory({ offset: 50 }).rows.length, 1);
    assert.equal(ctx.getHistory({ day: '2020-01-02' }).total, 0);
});
test('invalid unrelated import does not prevent valid preview', () => {
    const { ctx } = env();
    const v = ctx.previewImport(['invalid', source]);
    assert.equal(v.errors.length, 1);
    assert.equal(v.documents.length, 1);
    assert.equal(v.documents[0].indices[0], 1);
});
test('durable checkpoint survives cache eviction and reads only tail', () => {
    const { ctx, cache, metrics } = env();
    for (let i = 0; i < 103; i++) ctx.mutate(manual());
    cache.clear();
    metrics.rows = 0;
    assert.equal(ctx.getData().lots.length, 103);
    assert.equal(metrics.rows, 4);
});

test('restore into empty journal remaps original ID and blocks overwrites', () => {
    const a = env(),
        d = a.ctx.previewImport([source]).documents[0];
    a.ctx.mutate(request('import', { sources: [source], hash: d.hash, quantities: ['12'] }));
    a.ctx.mutate(manual());
    const raw = a.ctx.exportBackup(),
        b = env();
    b.files.set('f0', { name: 'unrelated', getId: () => 'f0' });
    const v = b.ctx.restoreBackup(raw, '空の台帳に復元');
    assert.equal(v.lots.length, 2);
    assert.equal(b.ctx.getOriginal(d.hash), source);
    assert.notEqual(JSON.parse(b.rows[1][4]).originalId, JSON.parse(a.rows[1][4]).originalId);
    b.cache.clear();
    assert.equal(b.ctx.getOriginal(d.hash), source);
    assert.throws(() => b.ctx.restoreBackup(raw, '空の台帳に復元'));
});
test('cancel unused import and allow corrected reimport', () => {
    const { ctx } = env(),
        d = ctx.previewImport([source]).documents[0];
    ctx.mutate(request('import', { sources: [source], hash: d.hash, quantities: ['12'] }));
    ctx.mutate(request('cancelImport', { hash: d.hash }));
    assert.equal(ctx.getData().lots.length, 0);
    assert.equal(ctx.getBook().length, 0);
    assert.equal(ctx.previewImport([source]).documents[0].duplicate, false);
    ctx.mutate(request('import', { sources: [source], hash: d.hash, quantities: ['10'] }));
    assert.equal(ctx.getData().lots[0].balance, 1000000);
});

test('cache retains only current bounded key set, not one set per revision', () => {
    const { ctx, cache } = env();
    for (let i = 0; i < 40; i++) ctx.mutate(manual());
    const manifest = JSON.parse(cache.get('journal-model:basis2:db'));
    assert.equal(manifest.revision, 41);
    assert.ok(cache.size <= 102);
    assert.ok(
        [...cache.keys()].every(
            (k) => k === 'journal-model:basis2:db' || /^journal-model:basis2:db:\d+$/.test(k)
        )
    );
    assert.equal(ctx.getData().lots.length, 40);
});
test('INV-08 a stale cache chunk is rejected and rebuilt from the authoritative journal', () => {
    const { ctx, cache, metrics } = env();
    ctx.mutate(manual());
    const old = cache.get('journal-model:basis2:db:0');
    ctx.mutate(manual());
    cache.set('journal-model:basis2:db:0', old);
    metrics.reads = 0;
    assert.equal(ctx.getData().lots.length, 2);
    assert.equal(metrics.reads, 1);
    assert.ok(cache.get('journal-model:basis2:db:0').startsWith('3:'));
});

test('INV-06 backup round trip after full and partial undo preserves original journal and exact balances', () => {
    const a = env(),
        lotId = a.ctx.mutate(manual()).lots[0].id,
        at = '2020-01-01T00:00:00Z';
    const full = request('take', { at, items: [{ lotId, status: 'taken', qty: '2' }] });
    a.ctx.mutate(full);
    a.ctx.mutate(request('undo', { target: full.id }));
    assert.equal(
        env().ctx.restoreBackup(a.ctx.exportBackup(), '空の台帳に復元').lots[0].balance,
        1000000
    );
    const partial = request('take', {
        at,
        items: [
            { lotId, status: 'taken', qty: '1' },
            { lotId, status: 'taken', qty: '2' }
        ]
    });
    a.ctx.mutate(partial);
    a.ctx.mutate(request('undo', { target: partial.id, indices: [0] }));
    const raw = a.ctx.exportBackup(),
        b = env(),
        parsed = JSON.parse(raw);
    for (const e of parsed.events.filter((e) => e.type === 'take'))
        assert.ok(e.payload.items.every((i) => !Object.hasOwn(i, 'void')));
    const state = b.ctx.restoreBackup(raw, '空の台帳に復元');
    assert.equal(state.lots[0].balance, 800000);
    assert.equal(a.ctx.getData().lots[0].balance, 800000);
    assert.deepEqual(JSON.parse(b.ctx.exportBackup()).events, parsed.events);
    b.cache.clear();
    assert.equal(b.ctx.getData().lots[0].balance, 800000);
    const old = JSON.parse(raw);
    old.events.find((e) => e.type === 'take').payload.items[0].void = true;
    const c = env();
    assert.throws(() => c.ctx.restoreBackup(JSON.stringify(old), '空の台帳に復元'), /旧版/);
    assert.equal(c.rows.length, 1);
});
test('cancelled import then reimport survives backup without derived annotation', () => {
    const a = env(),
        d = a.ctx.previewImport([source]).documents[0];
    a.ctx.mutate(request('import', { sources: [source], hash: d.hash, quantities: ['12'] }));
    a.ctx.mutate(request('cancelImport', { hash: d.hash }));
    const cancelled = a.ctx.exportBackup();
    assert.ok(!Object.hasOwn(JSON.parse(cancelled).events[0].payload, 'cancelled'));
    const b = env();
    assert.equal(b.ctx.restoreBackup(cancelled, '空の台帳に復元').lots.length, 0);
    assert.equal(b.ctx.getBook().length, 0);
    a.ctx.mutate(request('import', { sources: [source], hash: d.hash, quantities: ['10'] }));
    const c = env();
    assert.equal(
        c.ctx.restoreBackup(a.ctx.exportBackup(), '空の台帳に復元').lots[0].balance,
        1000000
    );
    assert.equal(c.ctx.getOriginal(d.hash), source);
});
test('multiple lot allocation survives backup, restore and cancellation', () => {
    const a = env(),
        id = a.ctx.mutate(manual()).lots[0].id,
        other = a.ctx.mutate(manual()).lots.find((l) => l.id !== id).id;
    const r = request('take', {
        at: '2020-01-01T00:00:00Z',
        items: [
            {
                lotId: id,
                status: 'taken',
                qty: '3',
                allocations: [
                    { lotId: id, qty: '1' },
                    { lotId: other, qty: '2' }
                ]
            }
        ]
    });
    a.ctx.mutate(r);
    const b = env();
    b.ctx.restoreBackup(a.ctx.exportBackup(), '空の台帳に復元');
    const actual = b.ctx.getData().lots;
    assert.equal(actual.find((l) => l.id === id).balance, 900000);
    assert.equal(actual.find((l) => l.id === other).balance, 800000);
    assert.ok(
        b.ctx.mutate(request('undo', { target: r.id })).lots.every((l) => l.balance === 1000000)
    );
});
test('backup size gate is shared and rejects oversized restore before writes', () => {
    const { ctx, rows } = env();
    assert.throws(() => ctx.checkBackupSize_('a'.repeat(8000001)), /上限/);
    assert.throws(() => ctx.checkBackupSize_('{}', new Array(20001)), /上限/);
    assert.doesNotThrow(() => ctx.checkBackupSize_('a'.repeat(8000000), new Array(20000)));
    assert.throws(() => ctx.restoreBackup('a'.repeat(8000001), '空の台帳に復元'), /上限/);
    assert.equal(rows.length, 1);
});
test('manual read model rebuild ignores stale cache and checkpoint, leaves journal unchanged', () => {
    const { ctx, rows, cache } = env();
    ctx.mutate(manual());
    const expected = JSON.stringify(rows);
    const key = 'journal-model:basis2:db:0',
        raw = cache.get(key),
        json = JSON.parse(raw.slice(raw.indexOf(':') + 1));
    Object.values(json.lots)[0].balance = 123;
    cache.set(key, '2:' + JSON.stringify(json));
    assert.equal(ctx.getData().lots[0].balance, 123);
    assert.equal(ctx.rebuildData().lots[0].balance, 1000000);
    assert.equal(ctx.getData().lots[0].balance, 1000000);
    assert.equal(JSON.stringify(rows), expected);
});

test('INV-07 restore rejects malformed normalized events before any writes', () => {
    const a = env(),
        id = a.ctx.mutate(manual()).lots[0].id;
    const now = new Date().toISOString().slice(0, 19) + 'Z';
    const day = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    a.ctx.mutate(
        request('schedule', {
            lotId: id,
            schedule: { mode: 'daily', start: day, slots: [{ time: '08:00', qty: '2' }] }
        })
    );
    a.ctx.mutate(
        request('take', {
            at: now,
            items: [{ lotId: id, status: 'taken', qty: '2', slot: id + '|' + day + '|08:00' }]
        })
    );
    const raw = a.ctx.exportBackup();
    for (const corrupt of [
        (b) => (b.events[2].payload.items[0].qty = -200000),
        (b) => (b.events[2].payload.items[0].qty = 0),
        (b) => (b.events[2].payload.items[0].status = 'unknown'),
        (b) => (b.events[2].payload.items[0].qty = 1100000),
        (b) => (b.events[2].payload.items[0].allocations = [{ lotId: id, qty: 100000 }]),
        (b) => b.events.push({ ...b.events[2], id: request('x', {}).id }),
        (b) => (b.events[1].payload.schedule.slots[0].qty = -1),
        (b) => (b.events[1].payload.stopLots = ['absent']),
        (b) => (b.events[0].payload.lot.id = 'forged'),
        (b) => (b.events[2].at = '2099-01-01T00:00:00.000Z')
    ]) {
        const b = JSON.parse(raw),
            target = env();
        corrupt(b);
        assert.throws(() => target.ctx.restoreBackup(JSON.stringify(b), '空の台帳に復元'));
        assert.equal(target.rows.length, 1);
        assert.equal(target.files.size, 0);
    }
    assert.equal(env().ctx.restoreBackup(raw, '空の台帳に復元').lots[0].balance, 800000);
});
test('restore rejects modified import metadata and split originals before Drive writes', () => {
    const a = env(),
        d = a.ctx.previewImport([source]).documents[0];
    a.ctx.mutate(request('import', { sources: [source], hash: d.hash, quantities: ['12'] }));
    const raw = a.ctx.exportBackup();
    for (const corrupt of [
        (b) => (b.events[0].payload.lots[0].name = '別薬'),
        (b) => (b.originals[0].parts = ['invalid']),
        (b) => (b.events[0].payload.lots[0].initial = -1)
    ]) {
        const b = JSON.parse(raw),
            target = env();
        corrupt(b);
        assert.throws(() => target.ctx.restoreBackup(JSON.stringify(b), '空の台帳に復元'));
        assert.equal(target.rows.length, 1);
        assert.equal(target.files.size, 0);
    }
});
test('explicit inventory baseline blocks already-counted consumption; legacy events still replay', () => {
    const a = env(),
        now = new Date().toISOString().slice(0, 19) + 'Z',
        id = a.ctx.mutate(request('manual', { ...manual().payload, basisAt: now })).lots[0].id;
    const before = new Date(Date.parse(now) - 60000).toISOString().slice(0, 19) + 'Z';
    assert.throws(
        () =>
            a.ctx.mutate(
                request('take', { at: before, items: [{ lotId: id, status: 'taken', qty: '1' }] })
            ),
        /基準日時/
    );
    const req = request('take', { at: now, items: [{ lotId: id, status: 'taken', qty: '1' }] });
    assert.equal(a.ctx.mutate(req).lots[0].balance, 900000);
    assert.equal(
        env().ctx.restoreBackup(a.ctx.exportBackup(), '空の台帳に復元').lots[0].balance,
        900000
    );
});
test('seeded operation sequence preserves independent stock model, retry and backup', () => {
    const a = env(),
        id = a.ctx.mutate(manual()).lots[0].id;
    let expected = 1000000,
        seed = 1977;
    const rnd = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed;
    };
    for (let i = 0; i < 120; i++) {
        const n = ((rnd() % 5) + 1) * 10000;
        let req;
        if (n <= expected && rnd() % 3) {
            req = request('take', {
                at: new Date().toISOString().slice(0, 19) + 'Z',
                items: [{ lotId: id, status: 'taken', qty: String(n / 100000) }]
            });
            expected -= n;
        } else {
            expected = (rnd() % 100) * 10000;
            req = request('adjust', {
                lotId: id,
                actual: String(expected / 100000),
                reason: '架空棚卸し',
                expectedRevision: a.ctx.getData().revision
            });
        }
        assert.equal(a.ctx.mutate(req).lots[0].balance, expected);
        assert.equal(a.ctx.mutate(req).lots[0].balance, expected);
        if (i % 13 === 0) {
            a.cache.clear();
            assert.equal(a.ctx.getData().lots[0].balance, expected);
        }
    }
    const b = env();
    assert.equal(
        b.ctx.restoreBackup(a.ctx.exportBackup(), '空の台帳に復元').lots[0].balance,
        expected
    );
    assert.equal(a.rows.length, 122);
});
test('configuration read is memoized in one server invocation', () => {
    const { ctx, metrics } = env();
    ctx.mutate(manual());
    assert.equal(metrics.properties, 1);
});

test('INV-05A count basis survives cache loss and backup; old entry rejected without writes', () => {
    const a = env(),
        id = a.ctx.mutate(manual()).lots[0].id;
    a.ctx.mutate(
        request('adjust', {
            lotId: id,
            actual: '8',
            reason: '棚卸し',
            expectedRevision: a.ctx.getData().revision
        })
    );
    const count = a.ctx.getData().lots[0].basisAt;
    const earlier = new Date(Date.parse(count) - 60000).toISOString().replace('.000Z', 'Z');
    const take = (at) => request('take', { at, items: [{ lotId: id, status: 'taken', qty: '2' }] });
    assert.throws(() => a.ctx.mutate(take(earlier)), /基準日時/);
    assert.equal(a.rows.length, 3);
    a.cache.clear();
    assert.equal(a.ctx.getData().lots[0].basisAt, count);
    assert.equal(a.ctx.mutate(take(count)).lots[0].balance, 600000);
    const b = env();
    assert.equal(
        b.ctx.restoreBackup(a.ctx.exportBackup(), '空の台帳に復元').lots[0].balance,
        600000
    );
    assert.throws(() => b.ctx.mutate(take(earlier)), /基準日時/);
});
test('INV-09 original integrity checked for reuse, retrieval and export', () => {
    const a = env(),
        d = a.ctx.previewImport([source]).documents[0],
        r = request('import', { sources: [source], hash: d.hash, quantities: ['12'] });
    a.ctx.mutate(r);
    const file = [...a.files.values()][0],
        raw = JSON.parse(file.getBlob().getDataAsString());
    raw.parts = ['bad'];
    file.getBlob = () => ({ getDataAsString: () => JSON.stringify(raw) });
    assert.throws(() => a.ctx.getOriginal(d.hash));
    assert.throws(() => a.ctx.exportBackup());
    a.ctx.mutate(request('cancelImport', { hash: d.hash }));
    assert.throws(() => a.ctx.mutate(request('import', r.payload)));
    assert.equal(a.rows.length, 3);
});
test('INV-10 operation status requires matching content or digest', () => {
    const a = env(),
        r = manual();
    a.ctx.mutate(r);
    const digest = crypto
        .createHash('sha256')
        .update(JSON.stringify([r.type, r.payload]))
        .digest('hex');
    assert.equal(a.ctx.operationStatus(r.id, r).committed, true);
    assert.equal(a.ctx.operationStatus(r.id, digest).committed, true);
    assert.equal(
        a.ctx.operationStatus(r.id, { ...r, payload: { ...r.payload, qty: '11' } }).committed,
        false
    );
    assert.equal(a.ctx.operationStatus(r.id).committed, false);
    assert.equal(a.ctx.operationStatus(r.id).exists, true);
    assert.equal(a.ctx.operationStatus('r-not-found-12345678', digest).exists, false);
});
test('FAULT-01 Drive creation and Sheets write failure are retryable; flush ambiguity does not duplicate', () => {
    const a = env(),
        d = a.ctx.previewImport([source]).documents[0],
        r = request('import', { sources: [source], hash: d.hash, quantities: ['12'] });
    a.faults.createFile = 1;
    assert.throws(() => a.ctx.mutate(r));
    assert.equal(a.rows.length, 1);
    assert.equal(a.files.size, 0);
    a.faults.setValues = 1;
    assert.throws(() => a.ctx.mutate(r));
    assert.equal(a.rows.length, 1);
    assert.equal(a.files.size, 1);
    a.faults.flush = 1;
    assert.throws(() => a.ctx.mutate(r));
    assert.equal(a.rows.length, 2);
    assert.equal(a.ctx.operationStatus(r.id, r).committed, true);
    assert.equal(a.ctx.mutate(r).lots[0].balance, 1200000);
    assert.equal(a.rows.length, 2);
    assert.equal(a.files.size, 1);
});
test('FAULT-02 checkpoint creation failure cannot turn committed event into failure', () => {
    const a = env();
    for (let i = 0; i < 99; i++) a.ctx.mutate(manual());
    a.faults.createFile = 1;
    const r = manual();
    assert.equal(a.ctx.mutate(r).lots.length, 100);
    a.cache.clear();
    assert.equal(a.ctx.getData().lots.length, 100);
    assert.equal(a.ctx.operationStatus(r.id, r).committed, true);
});
test('FAULT-03 partial original restore can retry without duplicate files or journal', () => {
    const a = env();
    for (const src of [source, source.replace('架空薬A', '架空薬B')]) {
        const d = a.ctx.previewImport([src]).documents[0];
        a.ctx.mutate(request('import', { sources: [src], hash: d.hash, quantities: ['12'] }));
    }
    const raw = a.ctx.exportBackup(),
        b = env();
    b.faults.createFile = 2;
    assert.throws(() => b.ctx.restoreBackup(raw, '空の台帳に復元'));
    assert.equal(b.rows.length, 1);
    assert.equal(b.files.size, 1);
    b.faults.setValues = 1;
    assert.throws(() => b.ctx.restoreBackup(raw, '空の台帳に復元'));
    assert.equal(b.rows.length, 1);
    assert.equal(b.files.size, 2);
    assert.equal(b.ctx.restoreBackup(raw, '空の台帳に復元').lots.length, 2);
    assert.equal(b.rows.length, 3);
    assert.equal(b.files.size, 2);
});

test('INV-11 stale inventory adjustment rejected under lock; retry idempotent', () => {
    const a = env();
    const id = a.ctx.mutate(
        request('manual', { name: '架空薬', unit: '錠', qty: '10', date: a.ctx.getData().today })
    ).lots[0].id;
    const revision = a.ctx.getData().revision;
    const old = request('adjust', {
        lotId: id,
        actual: '10',
        reason: '棚卸し',
        expectedRevision: revision
    });
    a.ctx.mutate(
        request('take', {
            at: new Date().toISOString().slice(0, 19) + 'Z',
            items: [{ lotId: id, status: 'taken', qty: '2' }]
        })
    );
    assert.throws(() => a.ctx.mutate(old), /台帳が更新/);
    assert.equal(a.ctx.getData().lots[0].balance, 800000);
    const fresh = request('adjust', {
        lotId: id,
        actual: '8',
        reason: '棚卸し',
        expectedRevision: a.ctx.getData().revision
    });
    a.ctx.mutate(fresh);
    const rows = a.rows.length;
    a.ctx.mutate(fresh);
    assert.equal(a.rows.length, rows);
    assert.throws(
        () => a.ctx.mutate(request('adjust', { lotId: id, actual: '9', reason: '棚卸し' })),
        /台帳が更新/
    );
});
