'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/Core');
const sample = [
    'JAHISTC08,1',
    '5,R081212,1',
    '11,架空薬局,13,4,1234567,,,1',
    '51,架空病院,13,1,1234567,1',
    '201,1,架空錠A 5mg,3,錠,2,123456789,1',
    '301,1,毎食後,7,日分,1,1,,1',
    '201,2,架空錠B,0.5,錠,1,,1',
    '301,2,必要時,10,回分,3,1,,1',
    '201,3,架空軟膏,5,g,1,,1',
    '301,3,塗布,1,調剤,5,1,,1'
].join('\r\n');
const parts = [
    'JAHISTC08,1\n911,12345678901234,2,1\n' + sample.split('\r\n').slice(1, 5).join('\n'),
    'JAHISTC08,1\n911,12345678901234,2,2\n' + sample.split('\r\n').slice(5).join('\n')
];
const now = '2026-12-12T15:00:00+09:00';
const lid = 'r-1234567890123456789';
const e = (id, type, payload, at = now) => ({ id, type, payload, at });
const initial = e('init', 'manual', {
    lot: { id: lid, name: '架空薬A', unit: '錠', initial: C.units('21') }
});
const sch = e('sc', 'schedule', {
    lotId: lid,
    schedule: C.schedule({
        mode: 'daily',
        start: '2026-12-12',
        end: '2026-12-19',
        slots: [{ time: '08:00', qty: '1', label: '朝食後' }]
    })
});
const slot = lid + '|2026-12-12|08:00';
const take = (qty = '1', status = 'taken') => ({
    at: '2026-12-12T08:23:00+09:00',
    items: [{ lotId: lid, slot, status, qty }]
});
test('CSV BOM CRLF quoted comma escaped quote', () =>
    assert.deepEqual(C.csv('\uFEFFa,"b,c","d""e"\r\nx,"y\nz"'), [
        ['a', 'b,c', 'd"e'],
        ['x', 'y\nz']
    ]));
test('malformed CSV rejected', () => {
    for (const x of ['a,"b', 'a,"b"x', 'a,\uFFFD']) assert.throws(() => C.csv(x));
});
test('JAHIS 08, date, RP quantity and form', () => {
    const v = C.parse(sample);
    assert.equal(v.visits[0].date, '2026-12-12');
    assert.deepEqual(
        v.visits[0].items.map((m) => m.suggested),
        [21, 5, 5]
    );
});
test('daily, as needed, total, unknown quantities', () => {
    assert.equal(C.suggest('0.25', '1', '7', '日分'), 1.75);
    assert.equal(C.suggest('2', '6', '3', '日分'), 6);
    assert.equal(C.suggest('2', '7', '3', '回分'), 6);
    assert.equal(C.suggest('5', '2', '1', '調剤'), 5);
    assert.equal(C.suggest('1', '8', '1', '調剤'), null);
    assert.equal(C.suggest('1', '1', '7', '回分'), null);
    assert.equal(C.suggest('1', '1', '', '日分'), null);
});
test('old header accepted, unknown version rejected', () => {
    assert.equal(C.parse(sample.replace('08,1', '07,1')).version, 'JAHISTC07');
    assert.throws(() => C.parse(sample.replace('08,1', '09,1')));
    assert.throws(() => C.parse(sample.replace('08,1', '08,2')));
});
test('duplicate independent payload canonicalizes', () =>
    assert.equal(C.assemble([sample, sample.replace(/\r\n/g, '\n')]).complete.length, 1));
test('911 complete reverse order and duplicate', () => {
    const a = C.assemble([parts[1], parts[0], parts[0]]);
    assert.equal(a.pending.length, 0);
    assert.equal(a.complete.length, 1);
    assert.equal(C.parse(a.complete[0].source).visits[0].items.length, 3);
});
test('911 missing not committed', () =>
    assert.deepEqual(C.assemble([parts[1]]).pending, [
        { id: '12345678901234', received: 1, total: 2, missing: [1] }
    ]));
test('911 conflicting parts fail', () =>
    assert.throws(() => C.assemble([parts[0], parts[0].replace('架空薬局', '別薬局')])));
test('911 inconsistent totals fail', () =>
    assert.throws(() => C.assemble([parts[0], parts[1].replace(',2,2', ',3,2')])));
test('911 mixed independent records not combined', () => {
    const a = C.assemble([parts[0], sample]);
    assert.equal(a.complete.length, 1);
    assert.equal(a.pending.length, 1);
});
test('invalid date and unmatched RP rejected', () => {
    assert.throws(() => C.parse(sample.replace('R081212', '20260230')));
    assert.throws(() => C.parse(sample.replace('301,1', '301,9')));
});
test('multi-visit reused RP scoped', () => {
    const v = C.parse(sample + '\n' + sample.split('\r\n').slice(1).join('\n'));
    assert.equal(v.visits.length, 2);
    assert.equal(v.visits[1].items.length, 3);
});
test('decimal quantity exactness', () => {
    assert.equal(C.units('0.12345'), 12345);
    assert.throws(() => C.units('0.000001'));
    assert.throws(() => C.units('-1'));
    assert.throws(() => C.units('1e2'));
});
test('schedule invalid date, duplicate time, zero quantity', () => {
    assert.throws(() =>
        C.schedule({ mode: 'daily', start: '2026-02-30', slots: [{ time: '08:00', qty: '1' }] })
    );
    assert.throws(() =>
        C.schedule({
            mode: 'daily',
            start: '2026-12-12',
            slots: [
                { time: '08:00', qty: '1' },
                { time: '08:00', qty: '2' }
            ]
        })
    );
    assert.throws(() =>
        C.schedule({ mode: 'daily', start: '2026-12-12', slots: [{ time: '08:00', qty: '0' }] })
    );
});
test('take reduces stock by actual quantity, records timestamp', () => {
    const p = C.command('take', take('0.5'), C.state([initial, sch]), now);
    const s = C.state([initial, sch, e('t', 'take', p)]);
    assert.equal(s.lots[lid].balance, C.units('20.5'));
    assert.equal(s.logs.t.at, take().at);
    assert.equal(s.usedSlots[slot], 't');
});
test('missed and skipped leave stock unchanged', () => {
    for (const status of ['missed', 'skipped']) {
        const p = C.command('take', take('1', status), C.state([initial, sch]), now);
        assert.equal(C.state([initial, sch, e('t', 'take', p)]).lots[lid].balance, C.units('21'));
    }
});
test('INV-01 duplicate slot, overdraw, future timestamp rejected', () => {
    const p = C.command('take', take(), C.state([initial, sch]), now);
    assert.throws(() => C.command('take', take(), C.state([initial, sch, e('t', 'take', p)]), now));
    assert.throws(() => C.command('take', take('22'), C.state([initial, sch]), now));
    assert.throws(() =>
        C.command(
            'take',
            { ...take(), at: '2026-12-13T08:00:00+09:00' },
            C.state([initial, sch]),
            now
        )
    );
});
test('batch overdraw checked across items', () => {
    const p = {
        at: take().at,
        items: [
            { lotId: lid, status: 'taken', qty: '11' },
            { lotId: lid, status: 'taken', qty: '11' }
        ]
    };
    assert.throws(() => C.command('take', p, C.state([initial]), now));
});
test('INV-03 undo restores stock and releases slot', () => {
    const p = C.command('take', take(), C.state([initial, sch]), now);
    const events = [initial, sch, e('t', 'take', p)];
    const u = C.command('undo', { target: 't' }, C.state(events), now);
    const s = C.state([...events, e('u', 'undo', u)]);
    assert.equal(s.lots[lid].balance, C.units('21'));
    assert.equal(s.usedSlots[slot], undefined);
    assert.equal(s.logs.t.void, true);
    assert.throws(() => C.command('undo', { target: 't' }, s, now));
});
test('stock count and reason', () => {
    const p = C.command(
        'adjust',
        { lotId: lid, actual: '18.25', reason: '棚卸し' },
        C.state([initial]),
        now
    );
    assert.equal(C.state([initial, e('a', 'adjust', p)]).lots[lid].balance, C.units('18.25'));
    assert.throws(() =>
        C.command('adjust', { lotId: lid, actual: '0', reason: '' }, C.state([initial]), now)
    );
});
test('undo after stock count blocked', () => {
    const p = C.command('take', take(), C.state([initial, sch]), now);
    const events = [
        initial,
        sch,
        e('t', 'take', p),
        e(
            'a',
            'adjust',
            { lotId: lid, delta: -100000, reason: '棚卸し' },
            '2026-12-12T16:00:00+09:00'
        )
    ];
    assert.throws(() => C.command('undo', { target: 't' }, C.state(events), now));
});
test('unscheduled as-needed take works, prototype id rejected', () => {
    const p = { at: take().at, items: [{ lotId: lid, status: 'taken', qty: '2' }] };
    assert.equal(C.command('take', p, C.state([initial]), now).items[0].qty, 200000);
    assert.throws(() =>
        C.command(
            'take',
            { ...p, items: [{ lotId: '__proto__', status: 'taken', qty: '1' }] },
            C.state([initial]),
            now
        )
    );
});

test('overlapping same drug schedules rejected unless explicit replacement', () => {
    const other = e('other', 'manual', { lot: { ...initial.payload.lot, id: 'other-lot' } });
    const st = C.state([initial, sch, other]);
    const cmd = {
        lotId: 'other-lot',
        schedule: { mode: 'daily', start: '2026-12-12', slots: [{ time: '08:00', qty: '1' }] }
    };
    assert.throws(() => C.command('schedule', cmd, st, now));
    const payload = C.command('schedule', { ...cmd, replaceOthers: true }, st, now);
    assert.deepEqual(payload.stopLots, [lid]);
    const result = C.state([e('replace', 'schedule', payload)], st);
    assert.equal(result.lots[lid].schedule.mode, 'off');
});
test('planned drug may consume explicitly chosen same-drug lot; duplicate cross-lot slot blocked', () => {
    const other = e('other', 'manual', { lot: { ...initial.payload.lot, id: 'other-lot' } });
    const st = C.state([initial, sch, other]);
    const p = C.command(
        'take',
        { ...take(), items: [{ ...take().items[0], lotId: 'other-lot' }] },
        st,
        now
    );
    const after = C.state([e('taken', 'take', p)], st);
    assert.equal(after.lots['other-lot'].balance, C.units('20'));
    assert.equal(after.lots[lid].balance, C.units('21'));
    assert.throws(() => C.command('take', take(), after, now));
});
test('partial undo only restores selected item and never restores twice', () => {
    const st = C.state([initial]);
    const payload = C.command(
        'take',
        {
            at: take().at,
            items: [
                { lotId: lid, status: 'taken', qty: '1' },
                { lotId: lid, status: 'taken', qty: '2' }
            ]
        },
        st,
        now
    );
    const after = C.state([e('t', 'take', payload)], st);
    const undo = C.command('undo', { target: 't', indices: [0] }, after, now);
    const result = C.state([e('u', 'undo', undo)], after);
    assert.equal(result.lots[lid].balance, C.units('19'));
    assert.equal(result.logs.t.void, false);
    assert.throws(() => C.command('undo', { target: 't', indices: [0] }, result, now));
});

test('replay does not modify original events or previous model on undo', () => {
    const base = C.state([initial, sch]);
    const events = [initial, sch, e('t', 'take', C.command('take', take(), base, now))];
    const prior = C.state(events),
        before = JSON.stringify(prior),
        undo = C.command('undo', { target: 't' }, prior, now);
    const all = [...events, e('u', 'undo', undo)],
        original = JSON.stringify(all);
    assert.equal(C.state(all).lots[lid].balance, C.units('21'));
    assert.equal(JSON.stringify(all), original);
    assert.equal(C.state([all.at(-1)], prior).lots[lid].balance, C.units('21'));
    assert.equal(JSON.stringify(prior), before);
});
test('INV-02 explicit multiple-lot consumption is one logical record with atomic stock and undo', () => {
    const other = e('other', 'manual', {
        lot: { ...initial.payload.lot, id: 'other-lot', initial: C.units('1') }
    });
    const st = C.state([initial, sch, other]);
    const item = {
        ...take('2').items[0],
        allocations: [
            { lotId: 'other-lot', qty: '1' },
            { lotId: lid, qty: '1' }
        ]
    };
    const payload = C.command('take', { at: take().at, items: [item] }, st, now);
    const after = C.state([e('t', 'take', payload)], st);
    assert.equal(after.lots['other-lot'].balance, 0);
    assert.equal(after.lots[lid].balance, C.units('20'));
    assert.equal(after.logs.t.items.length, 1);
    assert.throws(() => C.command('take', take(), after, now));
    const restored = C.state(
        [e('u', 'undo', C.command('undo', { target: 't' }, after, now))],
        after
    );
    assert.equal(restored.lots['other-lot'].balance, C.units('1'));
    assert.equal(restored.lots[lid].balance, C.units('21'));
    assert.equal(restored.usedSlots[slot], undefined);
    for (const allocations of [
        [{ lotId: lid, qty: '1' }],
        [{ lotId: 'other-lot', qty: '2' }],
        [
            { lotId: lid, qty: '1' },
            { lotId: lid, qty: '1' }
        ],
        [
            { lotId: lid, qty: '-1' },
            { lotId: 'other-lot', qty: '3' }
        ]
    ]) {
        assert.throws(() =>
            C.command('take', { at: take().at, items: [{ ...item, allocations }] }, st, now)
        );
    }
    const different = e('different', 'manual', {
        lot: { ...initial.payload.lot, id: 'different-lot', name: '別薬' }
    });
    assert.throws(() =>
        C.command(
            'take',
            {
                at: take().at,
                items: [{ ...item, allocations: [{ lotId: 'different-lot', qty: '2' }] }]
            },
            C.state([initial, sch, different]),
            now
        )
    );
    const counted = C.state(
        [
            e(
                'a',
                'adjust',
                { lotId: 'other-lot', delta: 0, reason: '棚卸し' },
                '2026-12-12T16:00:00+09:00'
            )
        ],
        after
    );
    assert.throws(() => C.command('undo', { target: 't' }, counted, now));
});

test('zero and smallest positive dose, exact stock and excess boundaries', () => {
    const st = C.state([initial, sch]);
    for (const q of ['0', '-1', '0.000001', '21.00001'])
        assert.throws(() => C.command('take', take(q), st, now));
    for (const q of ['0.00001', '21'])
        assert.equal(C.command('take', take(q), st, now).items[0].qty, C.units(q));
});
test('future slot and future replacement cannot silently stop current schedule', () => {
    const st = C.state([
        initial,
        sch,
        e('other', 'manual', { lot: { ...initial.payload.lot, id: 'other-lot' } })
    ]);
    const p = take();
    p.items[0].slot = lid + '|2026-12-13|08:00';
    assert.throws(() => C.command('take', p, st, now), /未来/);
    assert.throws(
        () =>
            C.command(
                'schedule',
                {
                    lotId: 'other-lot',
                    replaceOthers: true,
                    schedule: {
                        mode: 'daily',
                        start: '2026-12-13',
                        slots: [{ time: '08:00', qty: '1' }]
                    }
                },
                st,
                now
            ),
        /未来/
    );
});

test('INV-05 latest count rejects earlier consumption, accepts equal second and later; independent lot', () => {
    const other = {
        ...initial,
        id: 'init-other',
        payload: { lot: { ...initial.payload.lot, id: 'other' } }
    };
    const base = C.state([initial, other]);
    const count1 = e(
        'count1',
        'adjust',
        { lotId: lid, delta: -1100000, reason: '棚卸し' },
        '2026-12-10T00:00:23Z'
    );
    const first = C.state([count1], base);
    const count2 = e(
        'count2',
        'adjust',
        C.command(
            'adjust',
            { lotId: lid, actual: '8', reason: '棚卸し' },
            first,
            '2026-12-12T00:00:55Z'
        ),
        '2026-12-12T00:00:55Z'
    );
    const s = C.state([count2], first);
    assert.equal(first.lots[lid].basisAt, '2026-12-10T00:00:00Z');
    assert.equal(s.lots[lid].basisAt, '2026-12-12T00:00:55Z');
    const payload = (at, lotId = lid) => ({ at, items: [{ lotId, status: 'taken', qty: '2' }] });
    for (const at of [
        '2026-12-09T23:59:59Z',
        '2026-12-11T00:00:00Z',
        '2026-12-11T23:59:59Z',
        '2026-12-12T00:00:54Z'
    ])
        assert.throws(() => C.command('take', payload(at), s, now), /基準日時/);
    for (const at of ['2026-12-12T00:00:55Z', '2026-12-12T00:01:00Z'])
        assert.equal(
            C.state([e('t', 'take', C.command('take', payload(at), s, now))], s).lots[lid].balance,
            600000
        );
    assert.doesNotThrow(() => C.command('take', payload('2026-12-11T00:00:00Z', 'other'), s, now));
    assert.throws(
        () =>
            C.command(
                'take',
                {
                    at: '2026-12-11T00:00:00Z',
                    items: [
                        {
                            lotId: 'other',
                            status: 'taken',
                            qty: '2',
                            allocations: [
                                { lotId: 'other', qty: '1' },
                                { lotId: lid, qty: '1' }
                            ]
                        }
                    ]
                },
                s,
                now
            ),
        /基準日時/
    );
    assert.equal(s.lots[lid].balance, 800000);
    assert.equal(s.lots.other.balance, 2100000);
});
