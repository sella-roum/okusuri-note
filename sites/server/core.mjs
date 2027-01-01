/** Pure domain logic, shared with Node tests. No Google service dependencies. */
var Core = (() => {
    'use strict';
    const fail = (m) => {
        throw new Error(m);
    };
    const norm = (s) =>
        String(s ?? '')
            .normalize('NFKC')
            .trim();
    const clean = (s) =>
        String(s ?? '')
            .replace(/^\uFEFF/, '')
            .replace(/\r\n?/g, '\n')
            .replace(/\n+$/, '');
    const text = (v, max = 200) => {
        const s = String(v ?? '').trim();
        if (s.length > max) fail('文字数上限を超えています');
        return s;
    };
    // Integer fixed-point quantity, five fractional digits (JAHIS dose precision).
    function units(v, signed = false) {
        const s = norm(v);
        if (!/^-?\d{1,9}(?:\.\d{1,5})?$/.test(s)) fail('数量は小数5桁以内で入力してください');
        const n = Math.round(Number(s) * 100000);
        if (!Number.isSafeInteger(n) || (!signed && n < 0)) fail('数量が不正です');
        return n;
    }
    const amount = (n) => n / 100000;
    function date(s) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) fail('日付が不正です');
        const d = new Date(s + 'T00:00:00Z');
        if (!Number.isFinite(+d) || d.toISOString().slice(0, 10) !== s) fail('日付が不正です');
        return s;
    }
    function jahisDate(v) {
        let s = norm(v);
        const m = /^([MTSHR])([0-9]{2})(\d{2})(\d{2})$/i.exec(s);
        if (m)
            s =
                String(
                    { M: 1867, T: 1911, S: 1925, H: 1988, R: 2018 }[m[1].toUpperCase()] +
                        Number(m[2])
                ) +
                m[3] +
                m[4];
        if (!/^\d{8}$/.test(s)) fail('調剤日を解釈できません');
        return date(s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6));
    }
    function timestamp(s) {
        if (
            !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d)$/.test(s) ||
            !Number.isFinite(Date.parse(s))
        )
            fail('服用日時が不正です');
        date(s.slice(0, 10));
        if (
            Number(s.slice(11, 13)) > 23 ||
            Number(s.slice(14, 16)) > 59 ||
            (s[16] === ':' && Number(s.slice(17, 19)) > 59)
        )
            fail('時刻が不正です');
        return s;
    }
    /** CSV with quoted fields, embedded newlines and escaped double quotes. */
    function csv(source) {
        const s = clean(source);
        if (s.length > 200000 || s.includes('\uFFFD') || s.includes('\0'))
            fail('文字化けまたはサイズ超過');
        const rows = [];
        let row = [],
            field = '',
            q = false,
            closed = false;
        const push = () => {
            row.push(field);
            field = '';
            closed = false;
        };
        const end = () => {
            push();
            if (row.some((x) => x !== '')) rows.push(row);
            row = [];
        };
        for (let i = 0; i < s.length; i++) {
            const c = s[i];
            if (q) {
                if (c === '"') {
                    if (s[i + 1] === '"') {
                        field += '"';
                        i++;
                    } else {
                        q = false;
                        closed = true;
                    }
                } else field += c;
            } else if (c === ',') push();
            else if (c === '\n') end();
            else if (closed) fail('CSVの引用符が不正です');
            else if (c === '"' && field === '') q = true;
            else if (c === '"') fail('CSVの引用符が不正です');
            else field += c;
        }
        if (q) fail('CSVの引用符が閉じていません');
        end();
        return rows;
    }
    const encode = (rows) =>
        rows
            .map((r) =>
                r.map((v) => (/[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v)).join(',')
            )
            .join('\n');
    const header = (r) => /^JAHISTC\d{2}$/.test(r[0]);
    /** Group complete independent data and JAHIS 911 parts; never commit incomplete groups. */
    function assemble(inputs) {
        if (!Array.isArray(inputs) || !inputs.length || inputs.length > 100)
            fail('1〜100件のデータを選択してください');
        const groups = new Map(),
            complete = [],
            seen = new Set();
        for (const raw of inputs) {
            const rows = csv(raw);
            if (!rows.length) fail('空データ');
            const canonical = encode(rows);
            if (seen.has(canonical)) continue;
            seen.add(canonical);
            const parts = rows.filter((r) => r[0] === '911');
            if (parts.length === 0) {
                if (!header(rows[0]))
                    fail('JAHISヘッダーがありません。QR連結または文字コードを確認してください');
                complete.push({ source: canonical, originals: [raw] });
                continue;
            }
            if (parts.length !== 1) fail('分割制御レコードが複数あります');
            const [, id, totalS, seqS] = parts[0];
            const total = Number(totalS),
                seq = Number(seqS);
            if (
                !/^\d{14}$/.test(id) ||
                !/^\d{1,3}$/.test(totalS) ||
                !/^\d{1,3}$/.test(seqS) ||
                total < 2 ||
                total > 999 ||
                seq < 1 ||
                seq > total
            )
                fail('分割制御レコードが不正です');
            let g = groups.get(id);
            if (!g) {
                g = { total, parts: new Map() };
                groups.set(id, g);
            }
            if (g.total !== total) fail('分割数が一致しません');
            if (g.parts.has(seq)) fail('同じ連番に異なるデータがあります');
            g.parts.set(seq, { rows: rows.filter((r) => r[0] !== '911'), raw });
        }
        const pending = [];
        for (const [id, g] of groups) {
            if (g.parts.size !== g.total) {
                pending.push({
                    id,
                    received: g.parts.size,
                    total: g.total,
                    missing: Array.from({ length: g.total }, (_, i) => i + 1).filter(
                        (i) => !g.parts.has(i)
                    )
                });
                continue;
            }
            const ordered = Array.from({ length: g.total }, (_, i) => g.parts.get(i + 1));
            const heads = ordered.flatMap((p) => p.rows.filter(header));
            if (!heads.length || heads.some((h) => encode([h]) !== encode([heads[0]])))
                fail('分割ヘッダーが不整合です');
            const body = ordered.flatMap((p) => p.rows.filter((r) => !header(r)));
            complete.push({
                source: encode([heads[0], ...body]),
                originals: ordered.map((p) => p.raw)
            });
        }
        return { complete, pending };
    }
    function suggest(dose, form, count, countUnit) {
        try {
            const n = units(dose);
            if (n <= 0) return null;
            const c = norm(count),
                u = norm(countUnit);
            if (
                (['1', '6', '7'].includes(form) && u === '日分') ||
                (['3', '6', '7'].includes(form) && u === '回分')
            ) {
                if (!/^\d{1,3}$/.test(c) || Number(c) < 1) return null;
                return amount(n * Number(c));
            }
            if (['2', '4', '5', '9', '10'].includes(form) && u === '調剤' && c === '1')
                return amount(n);
            return null;
        } catch (e) {
            return null;
        }
    }
    /** Extract dispensing groups. Unhandled records remain in the archived source. */
    function parse(source) {
        const rows = csv(source);
        if (
            !rows.length ||
            !header(rows[0]) ||
            rows.slice(1).some(header) ||
            rows.some((r) => r[0] === '911')
        )
            fail('未復元または不正なJAHISデータ');
        const version = rows[0][0];
        if (!/^JAHISTC0[1-8]$/.test(version) || rows[0][1] !== '1')
            fail('医療機関発行の対応JAHISデータのみ取り込めます');
        const visits = [];
        let visit = null,
            doctor = '',
            scope = 0;
        const need = () => {
            if (!visit) fail('調剤日より前に調剤レコードがあります');
        };
        for (const r of rows.slice(1)) {
            switch (r[0]) {
                case '5':
                    visit = {
                        date: jahisDate(r[1]),
                        pharmacy: '',
                        hospital: '',
                        items: [],
                        groups: new Map()
                    };
                    visits.push(visit);
                    doctor = '';
                    scope = 0;
                    break;
                case '11':
                    need();
                    visit.pharmacy = r[1] || '';
                    break;
                case '51':
                    need();
                    visit.hospital = r[1] || '';
                    doctor = '';
                    scope++;
                    break;
                case '55':
                    need();
                    doctor = r[1] || '';
                    scope++;
                    break;
                case '201':
                case '301': {
                    need();
                    if (!/^\d{1,3}$/.test(r[1]) || Number(r[1]) < 1) fail('RP番号が不正です');
                    const key = scope + ':' + Number(r[1]);
                    if (!visit.groups.has(key)) visit.groups.set(key, { meds: [], usage: null });
                    const g = visit.groups.get(key);
                    if (r[0] === '201') {
                        if (!r[2]) fail('薬剤名がありません');
                        g.meds.push({
                            name: r[2],
                            dose: r[3] || '',
                            unit: r[4] || '',
                            codeType: r[5] || '',
                            code: r[6] || '',
                            doctor,
                            hospital: visit.hospital,
                            rp: r[1]
                        });
                    } else {
                        if (g.usage) fail('同一RPの用法が重複しています');
                        g.usage = r;
                    }
                    break;
                }
            }
        }
        for (const v of visits) {
            for (const g of v.groups.values()) {
                if (!g.meds.length || !g.usage) fail('薬剤と用法の対応が不完全です');
                const r = g.usage;
                for (const m of g.meds)
                    v.items.push({
                        ...m,
                        usage: r[2] || '',
                        count: r[3] || '',
                        countUnit: r[4] || '',
                        form: r[5] || '',
                        suggested: suggest(m.dose, r[5], r[3], r[4])
                    });
            }
            delete v.groups;
        }
        if (!visits.length || !visits.some((v) => v.items.length))
            fail('取り込み対象の調剤薬がありません');
        return { version, visits };
    }
    function schedule(v) {
        if (!v || v.mode === 'off') return { mode: 'off', slots: [] };
        if (v.mode !== 'daily') fail('予定種別が不正です');
        const start = date(v.start),
            end = v.end ? date(v.end) : '';
        if (end && end < start) fail('終了日が開始日より前です');
        if (!Array.isArray(v.slots) || !v.slots.length || v.slots.length > 12)
            fail('予定を1〜12件入力してください');
        const slots = v.slots.map((s) => {
            const time = text(s.time, 5);
            if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) fail('予定時刻が不正です');
            const qty = units(s.qty);
            if (qty <= 0) fail('予定量は正数にしてください');
            return { time, label: text(s.label, 40) || time, qty };
        });
        if (new Set(slots.map((s) => s.time)).size !== slots.length)
            fail('予定時刻が重複しています');
        return { mode: 'daily', start, end, slots };
    }
    // Each consumption item has one logical status and optional explicit lot allocations.
    const consumption = (item) => item.allocations || [{ lotId: item.lotId, qty: item.qty }];
    /** Replay immutable journal into a read model. */
    function state(events, previous, owned = false) {
        const safe = (x) => (owned && x ? x : Object.assign(Object.create(null), x || {}));
        const lots = safe(previous?.lots),
            imports = safe(previous?.imports),
            logs = safe(previous?.logs),
            usedSlots = safe(previous?.usedSlots),
            requests = safe(previous?.requests),
            adjustments =
                owned && previous ? previous.adjustments : [...(previous?.adjustments || [])];
        const editLot = (id) => (lots[id] = { ...lots[id] });
        // Request index retains hashes only; source payload is already in the journal.
        for (const e of events) {
            requests[e.id] = { requestHash: e.requestHash };
            const p = e.payload;
            switch (e.type) {
                case 'import':
                    imports[p.hash] = { ...p };
                    for (const l of p.lots)
                        lots[l.id] = {
                            ...l,
                            balance: l.initial,
                            schedule: { mode: 'off', slots: [] }
                        };
                    break;
                case 'cancelImport':
                    imports[p.hash] = { ...imports[p.hash], cancelled: true };
                    for (const id of p.lotIds) delete lots[id];
                    break;
                case 'manual':
                    lots[p.lot.id] = {
                        ...p.lot,
                        balance: p.lot.initial,
                        schedule: { mode: 'off', slots: [] }
                    };
                    break;
                case 'schedule':
                    if (p.stopLots)
                        for (const id of p.stopLots)
                            editLot(id).schedule = { mode: 'off', slots: [] };
                    editLot(p.lotId).schedule = p.schedule;
                    break;
                case 'take':
                    for (const item of p.items) {
                        if (item.status === 'taken')
                            for (const a of consumption(item)) editLot(a.lotId).balance -= a.qty;
                        if (item.slot) usedSlots[item.slot] = e.id;
                    }
                    logs[e.id] = {
                        ...p,
                        items: p.items.map((i) => ({ ...i })),
                        id: e.id,
                        created: e.at,
                        void: false
                    };
                    break;
                case 'undo': {
                    const l = (logs[p.target] = {
                        ...logs[p.target],
                        items: logs[p.target].items.map((i) => ({ ...i }))
                    });
                    for (const [index, i] of l.items.entries()) {
                        if (i.void || (p.indices && !p.indices.includes(index))) continue;
                        i.void = true;
                        if (i.status === 'taken')
                            for (const a of consumption(i)) editLot(a.lotId).balance += a.qty;
                        if (i.slot) delete usedSlots[i.slot];
                    }
                    l.void = l.items.every((i) => i.void);
                    break;
                }
                case 'adjust':
                    {
                        const l = editLot(p.lotId);
                        l.balance += p.delta;
                        // Legacy counts used minute-precision forms; new counts store seconds.
                        const counted = p.basisAt
                            ? Date.parse(p.basisAt)
                            : Math.floor(Date.parse(e.at) / 60000) * 60000;
                        l.basisAt = new Date(
                            Math.max(counted, l.basisAt ? Date.parse(l.basisAt) : counted)
                        )
                            .toISOString()
                            .replace('.000Z', 'Z');
                    }
                    adjustments.push({ ...p, id: e.id, at: e.at });
                    break;
                default:
                    fail('未知のイベント');
            }
        }
        return { lots, imports, logs, usedSlots, requests, adjustments };
    }
    function command(type, p, s, now) {
        const lot = (id) => s.lots[id] || fail('薬剤が存在しません');
        switch (type) {
            case 'cancelImport': {
                const d = s.imports[p.hash];
                if (!d || d.cancelled) fail('取り消せる調剤がありません');
                const lotIds = d.lots.map((l) => l.id),
                    ids = new Set(lotIds);
                if (
                    Object.values(s.logs).some((r) =>
                        r.items.some(
                            (i) =>
                                ids.has(i.lotId) ||
                                consumption(i).some((a) => ids.has(a.lotId)) ||
                                ids.has((i.slot || '').split('|')[0])
                        )
                    ) ||
                    s.adjustments.some((a) => ids.has(a.lotId)) ||
                    lotIds.some((id) => s.lots[id].schedule.mode !== 'off')
                )
                    fail('服薬・棚卸し・有効な予定があるため取り込み取消不可');
                return { hash: p.hash, lotIds };
            }
            case 'schedule': {
                const l = lot(p.lotId),
                    sc = schedule(p.schedule);
                const others = Object.values(s.lots).filter(
                    (x) =>
                        x.id !== l.id &&
                        medicationKey(x) === medicationKey(l) &&
                        x.schedule.mode === 'daily' &&
                        sc.mode === 'daily' &&
                        (!x.schedule.end || x.schedule.end >= sc.start) &&
                        (!sc.end || sc.end >= x.schedule.start)
                );
                if (others.length && !p.replaceOthers)
                    fail('同一薬剤に重複する予定があります。旧予定の停止を確認してください');
                if (
                    others.length &&
                    sc.start > new Date(Date.parse(now) + 9 * 3600000).toISOString().slice(0, 10)
                )
                    fail('未来開始の予定に切り替える場合は開始日に旧予定を停止してください');
                return { lotId: p.lotId, schedule: sc, stopLots: others.map((x) => x.id) };
            }
            case 'take': {
                const at = timestamp(p.at);
                if (Date.parse(at) > Date.parse(now) + 60000) fail('未来の服用は記録できません');
                if (!Array.isArray(p.items) || !p.items.length || p.items.length > 50)
                    fail('服用対象が不正です');
                const balances = Object.create(null),
                    slots = new Set();
                const items = p.items.map((i) => {
                    const l = lot(i.lotId);
                    const status = i.status;
                    if (!['taken', 'skipped', 'missed'].includes(status))
                        fail('服用状態が不正です');
                    const qty = status === 'taken' ? units(i.qty) : 0;
                    if (status === 'taken' && qty <= 0) fail('服用量は正数にしてください');
                    const slot = text(i.slot, 160);
                    if (slot) {
                        const planned = lot(slot.split('|')[0]);
                        if (medicationKey(planned) !== medicationKey(l))
                            fail('予定と服用在庫の薬剤が一致しません');
                        const prefix = planned.id + '|';
                        const [day, time] = slot.slice(prefix.length).split('|');
                        date(day);
                        const todayJst = new Date(Date.parse(now) + 9 * 3600000)
                            .toISOString()
                            .slice(0, 10);
                        if (day > todayJst) fail('未来の予定は記録できません');
                        const sc = planned.schedule;
                        if (
                            sc.mode !== 'daily' ||
                            day < sc.start ||
                            (sc.end && day > sc.end) ||
                            !sc.slots.some((x) => x.time === time) ||
                            slot !== prefix + day + '|' + time
                        )
                            fail('該当する服薬予定がありません');
                        const equivalent = Object.values(s.lots)
                            .filter((x) => medicationKey(x) === medicationKey(planned))
                            .map((x) => x.id + '|' + day + '|' + time);
                        if (equivalent.some((k) => s.usedSlots[k] || slots.has(k)))
                            fail('この薬剤・時刻の予定は記録済みです');
                        slots.add(slot);
                    } else if (status !== 'taken') fail('予定なしの未服用記録はできません');
                    const item = { lotId: l.id, status, qty, slot };
                    if (i.allocations !== undefined && status === 'taken') {
                        if (
                            !Array.isArray(i.allocations) ||
                            !i.allocations.length ||
                            i.allocations.length > 50
                        )
                            fail('在庫内訳が不正です');
                        const seen = new Set();
                        item.allocations = i.allocations.map((a) => {
                            const source = lot(a.lotId),
                                n = units(a.qty);
                            if (
                                seen.has(source.id) ||
                                medicationKey(source) !== medicationKey(l) ||
                                n <= 0
                            )
                                fail('在庫内訳が不正です');
                            seen.add(source.id);
                            return { lotId: source.id, qty: n };
                        });
                        if (item.allocations.reduce((sum, a) => sum + a.qty, 0) !== qty)
                            fail('在庫内訳と服用量が一致しません');
                    }
                    if (status === 'taken')
                        for (const a of consumption(item)) {
                            const source = lot(a.lotId);
                            if (source.basisAt && Date.parse(at) < Date.parse(source.basisAt))
                                fail(
                                    '実在庫の基準日時より前の服薬は記録できません（消費済みの二重減算防止）'
                                );
                            balances[source.id] = (balances[source.id] ?? source.balance) - a.qty;
                            if (balances[source.id] < 0) fail('在庫不足：実残数を確認してください');
                        }
                    return item;
                });
                return { at, items };
            }
            case 'undo': {
                const l = s.logs[p.target];
                if (!l || l.void) fail('取り消し可能な記録がありません');
                const indices =
                    p.indices === undefined
                        ? l.items.map((_, i) => i).filter((i) => !l.items[i].void)
                        : p.indices;
                if (
                    !Array.isArray(indices) ||
                    !indices.length ||
                    new Set(indices).size !== indices.length ||
                    indices.some((i) => !Number.isInteger(i) || !l.items[i] || l.items[i].void)
                )
                    fail('取消対象が不正です');
                if (
                    s.adjustments.some(
                        (a) =>
                            a.at >= l.created &&
                            indices.some(
                                (j) =>
                                    l.items[j].status === 'taken' &&
                                    consumption(l.items[j]).some((x) => x.lotId === a.lotId)
                            )
                    )
                )
                    fail('記録後に棚卸しがあるため取消できません。実残数を維持するための制限です');
                return { target: p.target, indices };
            }
            case 'adjust': {
                const l = lot(p.lotId);
                const actual = units(p.actual);
                const reason = text(p.reason, 200);
                if (!reason) fail('調整理由は必須です');
                return {
                    lotId: l.id,
                    delta: actual - l.balance,
                    reason,
                    basisAt: new Date(Math.floor(Date.parse(now) / 1000) * 1000)
                        .toISOString()
                        .replace('.000Z', 'Z')
                };
            }
            default:
                fail('不正な操作');
        }
    }
    /** Validate persisted commands before applying them; no mutation of the input. */
    function validateEvent(e, s, original) {
        const p = e.payload,
            invalid = () => fail('復元イベントの内容が不正です: ' + e.type);
        const integer = (n, signed = false) => {
            if (!Number.isSafeInteger(n) || (!signed && n < 0) || Math.abs(n) > 99999999999999)
                invalid();
            return String(amount(n));
        };
        const canonical = (x) =>
            Array.isArray(x)
                ? x.map(canonical)
                : x && typeof x === 'object'
                  ? Object.fromEntries(
                        Object.keys(x)
                            .sort()
                            .map((k) => [k, canonical(x[k])])
                    )
                  : x;
        const equal = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
        const checkLot = (l, id) => {
            if (
                !l ||
                l.id !== id ||
                s.lots[id] ||
                !l.name ||
                !l.unit ||
                typeof l.name !== 'string' ||
                typeof l.unit !== 'string'
            )
                invalid();
            date(l.date);
            integer(l.initial);
            if (l.basisAt !== undefined) {
                timestamp(l.basisAt);
                if (Date.parse(l.basisAt) > Date.parse(e.at) + 60000) invalid();
            }
        };
        let expected;
        switch (e.type) {
            case 'manual': {
                const l = p.lot;
                checkLot(l, e.id);
                if (
                    !equal(l, {
                        id: e.id,
                        name: text(l.name),
                        unit: text(l.unit, 30),
                        date: date(l.date),
                        initial: l.initial,
                        usage: text(l.usage),
                        code: '',
                        codeType: '',
                        pharmacy: text(l.pharmacy),
                        hospital: '',
                        doctor: '',
                        importHash: '',
                        ...(l.basisAt !== undefined ? { basisAt: l.basisAt } : {})
                    })
                )
                    invalid();
                if (!equal(p, { lot: l })) invalid();
                return;
            }
            case 'import': {
                if (
                    !original ||
                    (s.imports[p.hash] && !s.imports[p.hash].cancelled) ||
                    typeof p.originalId !== 'string' ||
                    !p.originalId ||
                    !Array.isArray(p.lots)
                )
                    invalid();
                const d = parse(original.source),
                    lots = [];
                d.visits.forEach((v, vi) =>
                    v.items.forEach((m) => {
                        const i = lots.length,
                            l = p.lots[i];
                        checkLot(l, e.id + '-' + i);
                        lots.push({
                            ...m,
                            id: l.id,
                            importHash: p.hash,
                            date: v.date,
                            pharmacy: v.pharmacy,
                            visitIndex: vi,
                            initial: l.initial,
                            ...(l.basisAt !== undefined ? { basisAt: l.basisAt } : {})
                        });
                    })
                );
                expected = {
                    hash: p.hash,
                    version: d.version,
                    visits: d.visits.map((v) => ({
                        date: v.date,
                        pharmacy: v.pharmacy,
                        hospital: v.hospital
                    })),
                    lots,
                    originalId: p.originalId
                };
                break;
            }
            case 'schedule': {
                const sc = p.schedule;
                if (!sc || !['off', 'daily'].includes(sc.mode) || !Array.isArray(sc.slots))
                    invalid();
                expected = command(
                    'schedule',
                    {
                        lotId: p.lotId,
                        replaceOthers: true,
                        schedule: {
                            ...sc,
                            slots: sc.slots.map((x) => ({ ...x, qty: integer(x.qty) }))
                        }
                    },
                    s,
                    e.at
                );
                // Legacy schedule events may omit an empty stopLots list.
                if (p.stopLots === undefined && !expected.stopLots.length) delete expected.stopLots;
                break;
            }
            case 'take': {
                if (!Array.isArray(p.items)) invalid();
                expected = command(
                    'take',
                    {
                        at: p.at,
                        items: p.items.map((i) => ({
                            ...i,
                            qty: integer(i.qty),
                            ...(i.allocations !== undefined
                                ? {
                                      allocations: i.allocations.map((a) => ({
                                          ...a,
                                          qty: integer(a.qty)
                                      }))
                                  }
                                : {})
                        }))
                    },
                    s,
                    e.at
                );
                break;
            }
            case 'undo': {
                expected = command('undo', p, s, e.at);
                if (p.indices === undefined) delete expected.indices;
                break;
            }
            case 'adjust': {
                integer(p.delta, true);
                const l = s.lots[p.lotId];
                if (!l) invalid();
                expected = command(
                    'adjust',
                    { lotId: p.lotId, actual: integer(l.balance + p.delta), reason: p.reason },
                    s,
                    e.at
                );
                if (p.basisAt === undefined) delete expected.basisAt;
                break;
            }
            case 'cancelImport':
                expected = command(e.type, p, s, e.at);
                break;
            default:
                invalid();
        }
        if (!equal(expected, p)) invalid();
    }
    function medicationKey(l) {
        return JSON.stringify([norm(l.codeType), norm(l.code), norm(l.name), norm(l.unit)]);
    }
    return {
        validateEvent,
        medicationKey,
        clean,
        csv,
        encode,
        assemble,
        parse,
        suggest,
        units,
        amount,
        date,
        timestamp,
        text,
        schedule,
        state,
        command
    };
})();
if (typeof module !== 'undefined') module.exports = Core;

export default Core;
