/**
 * Sites port of source-main src/Code.js (a3dc74260d3024a3a74fdc187ee4ea6f3f1d73bb).
 * The authenticated Worker chooses an owner-scoped storage implementation before
 * constructing this backend. Every write uses the store's revision CAS.
 */
import Core from './core.mjs';

const BACKUP_MAX_CHARS = 8000000;
const BACKUP_MAX_EVENTS = 20000;
const EVENT_MAX_CHARS = 45000;
const ID_PATTERN = /^r-[a-zA-Z0-9-]{16,80}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const TYPES = new Set(['import', 'manual', 'schedule', 'take', 'undo', 'adjust', 'cancelImport']);
const MAX_CONFLICT_ATTEMPTS = 4;

async function hash(value) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, '0')).join('');
}
const day = at => new Date(Date.parse(at) + 9 * 3600000).toISOString().slice(0, 10);
const rejected = message => new Error('[REJECTED] ' + message);
const isConflict = e => e?.code === 'CONFLICT';
const genericStoreError = () => new Error('保存または読み取り結果を確認できません。通信状態を確認してください。');
function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function checkSources(sources) {
    if (!Array.isArray(sources) || !sources.length || sources.length > 100)
        throw new Error('1〜100件を選択してください');
    if (sources.some(source => typeof source !== 'string'))
        throw new Error('CSVデータが不正です');
}
function checkBackupSize(raw, events) {
    if (typeof raw !== 'string' || raw.length > BACKUP_MAX_CHARS ||
        (events && events.length > BACKUP_MAX_EVENTS))
        throw new Error('アプリで復元できるバックアップ上限（800万文字・2万操作）を超えています。台帳と原本を別途保全してください。');
}
async function prepare(sources) {
    checkSources(sources);
    const a = Core.assemble(sources);
    const documents = [];
    for (const d of a.complete) {
        documents.push({
            hash: await hash(d.source),
            ...Core.parse(d.source),
            source: d.source,
            originals: d.originals
        });
    }
    return { pending: a.pending, documents };
}
async function validateOriginal(o, expectedHash) {
    if (!o || o.hash !== expectedHash || typeof o.source !== 'string' ||
        !HASH_PATTERN.test(expectedHash) || await hash(o.source) !== expectedHash ||
        !Array.isArray(o.parts) || o.parts.some(x => typeof x !== 'string'))
        throw new Error('原本の整合性エラー');
    Core.parse(o.source);
    const a = Core.assemble(o.parts);
    if (a.pending.length || a.complete.length !== 1 || a.complete[0].source !== o.source)
        throw new Error('原本分割情報が不整合です');
    return o;
}

/** Validate a portable GAS or Sites backup before any persistent write. */
async function validateBackup(b, now) {
    const ids = new Set(), originals = new Map();
    for (const o of b.originals) {
        if (!o || originals.has(o.hash)) throw new Error('原本の整合性エラー');
        await validateOriginal(o, o.hash);
        originals.set(o.hash, o);
    }
    for (const e of b.events) {
        if (!e || !ID_PATTERN.test(e.id) || ids.has(e.id) ||
            !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(e.at) ||
            !Number.isFinite(Date.parse(e.at)) ||
            !HASH_PATTERN.test(e.requestHash) || !TYPES.has(e.type) ||
            !isRecord(e.payload) || JSON.stringify(e.payload).length > EVENT_MAX_CHARS)
            throw new Error('台帳イベントが不正です');
        if ((e.type === 'take' && Array.isArray(e.payload.items) &&
                e.payload.items.some(i => i && Object.prototype.hasOwnProperty.call(i, 'void'))) ||
            (e.type === 'import' && Object.prototype.hasOwnProperty.call(e.payload, 'cancelled')))
            throw new Error('旧版のバックアップに原本変更が含まれています。元の台帳を更新版で再出力してください');
        Core.timestamp(e.at.replace(/\.\d{3}Z$/, 'Z'));
        if (Date.parse(e.at) > now + 60000) throw new Error('未来の台帳イベントは復元できません');
        ids.add(e.id);
        if (e.type === 'import' && !originals.has(e.payload.hash))
            throw new Error('原本が不足しています');
    }
    const usedOriginals = new Set(b.events.filter(e => e.type === 'import').map(e => e.payload.hash));
    if (originals.size !== usedOriginals.size) throw new Error('未参照の原本が含まれています');
    let replay = Core.state([]);
    for (const e of b.events) {
        Core.validateEvent(e, replay, originals.get(e.payload.hash));
        replay = Core.state([e], replay, true);
    }
    for (const l of Object.values(replay.lots)) {
        if (!Number.isSafeInteger(l.balance) || l.balance < 0 ||
            !Number.isSafeInteger(l.initial) || l.initial < 0 || !l.name || !l.unit)
            throw new Error('復元後の薬剤在庫が不正です');
    }
    return originals;
}

export function createBackend({ store, ownerKey, clock = () => Date.now() }) {
    if (!store || !['load', 'getOriginal', 'append', 'restore'].every(k => typeof store[k] === 'function') ||
        typeof ownerKey !== 'string' || !ownerKey.length || typeof clock !== 'function')
        throw new Error('サーバー設定が不正です');
    const now = () => new Date(clock());
    const today = () => day(now().toISOString());

    async function load() {
        try {
            const x = await store.load();
            if (!x || !Array.isArray(x.events) || !Number.isSafeInteger(x.revision) ||
                x.revision !== x.events.length + 1)
                throw Error('bad snapshot');
            return { events: x.events, revision: x.revision, state: Core.state(x.events) };
        } catch (_) {
            // Never expose storage exceptions or persisted source data to the browser.
            throw genericStoreError();
        }
    }
    async function originalOrNull(key) {
        let o;
        try { o = await store.getOriginal(key); }
        catch (_) { throw genericStoreError(); }
        return o;
    }
    async function view(s, revision) {
        const date = today(), usedSlots = Object.create(null), ids = new Set();
        for (const [slot, id] of Object.entries(s.usedSlots))
            if (slot.split('|')[1] === date) {
                usedSlots[slot] = id;
                ids.add(id);
            }
        return {
            lots: Object.values(s.lots),
            imports: [],
            logs: Object.values(s.logs).filter(x => ids.has(x.id) || day(x.at) === date),
            adjustments: [],
            usedSlots,
            today: date,
            revision,
            dbKey: await hash(ownerKey)
        };
    }
    async function getData() {
        const x = await load();
        return view(x.state, x.revision);
    }
    async function operationStatus(id, request) {
        const x = await load(), saved = x.state.requests[id];
        const matches = !!saved && !!request &&
            (typeof request === 'string'
                ? saved.requestHash === request
                : request.id === id && saved.requestHash ===
                    await hash(JSON.stringify([request.type, request.payload || {}])));
        return {
            committed: matches,
            exists: !!saved,
            requestHash: saved ? saved.requestHash : null,
            data: await view(x.state, x.revision)
        };
    }
    async function getBook() {
        return Object.values((await load()).state.imports)
            .filter(x => !x.cancelled)
            .map(x => ({ hash: x.hash, version: x.version, visits: x.visits }));
    }
    async function getHistory(query) {
        const x = await load(), s = x.state, q = query || {}, offset = Number(q.offset || 0);
        if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('ページ番号が不正です');
        if (q.day) Core.date(q.day);
        const rows = [
            ...Object.values(s.logs).map(r => ({ ...r, kind: 'log', when: r.at })),
            ...s.adjustments.map(r => ({ ...r, kind: 'adjust', when: r.at }))
        ].filter(r => !q.day || day(r.when) === q.day)
            .sort((a, b) => Date.parse(b.when) - Date.parse(a.when) || b.id.localeCompare(a.id));
        return { rows: rows.slice(offset, offset + 50), total: rows.length, revision: x.revision };
    }
    async function previewImport(sources) {
        checkSources(sources);
        const groups = new Map(), errors = [], pending = [], documents = [];
        for (let index = 0; index < sources.length; index++) {
            try {
                const rows = Core.csv(sources[index]), part = rows.find(r => r[0] === '911');
                const key = part ? 'part:' + part[1] : 'single:' + await hash(Core.encode(rows));
                if (!groups.has(key)) groups.set(key, []);
                groups.get(key).push(index);
            } catch (e) {
                errors.push({ indices: [index], message: e.message });
            }
        }
        const s = (await load()).state;
        for (const indices of groups.values()) {
            try {
                const p = await prepare(indices.map(i => sources[i]));
                pending.push(...p.pending);
                for (const d of p.documents) {
                    const { source, originals, ...rest } = d;
                    documents.push({
                        ...rest,
                        indices: originals.map(x => indices.find(i => sources[i] === x)),
                        duplicate: !!s.imports[d.hash] && !s.imports[d.hash].cancelled
                    });
                }
            } catch (e) {
                errors.push({ indices, message: e.message });
            }
        }
        return { pending, documents, errors };
    }
    async function mutate(req) {
        if (!req || typeof req.id !== 'string' || !ID_PATTERN.test(req.id) || typeof req.type !== 'string')
            throw rejected('操作ID不正');
        const p = req.payload || {};
        if (!isRecord(p)) throw rejected('操作内容が不正です');
        const requestHash = await hash(JSON.stringify([req.type, p]));
        for (let attempt = 0; attempt < MAX_CONFLICT_ATTEMPTS; attempt++) {
            const loaded = await load(), s = loaded.state;
            const old = s.requests[req.id];
            if (old) {
                if (old.requestHash !== requestHash) throw rejected('操作IDの再利用');
                return view(s, loaded.revision);
            }
            let payload, original = null;
            const operationAt = now().toISOString();
            try {
                if (req.type === 'adjust' && p.expectedRevision !== loaded.revision)
                    throw new Error('他の操作で台帳が更新されました。閉じて更新し、実残数を数え直してください。');
                // New dialogs submit the revision of the data they displayed.
                // Retain compatibility with older clients that omit the field.
                // The idempotency check above runs first; on a CAS miss this
                // check runs again before any command is prepared or retried.
                if (['schedule', 'cancelImport'].includes(req.type) &&
                    Object.hasOwn(p, 'expectedRevision') && p.expectedRevision !== loaded.revision)
                    throw new Error('他の操作で台帳が更新されました。最新の内容を確認して再試行してください。');
                const basis = {};
                if (['import', 'manual'].includes(req.type) && p.basisAt !== undefined) {
                    basis.basisAt = Core.timestamp(p.basisAt);
                    if (Date.parse(basis.basisAt) > Date.parse(operationAt) + 60000)
                        throw new Error('在庫基準日時が未来です');
                }
                if (req.type === 'import') {
                    const prep = await prepare(p.sources);
                    if (prep.pending.length || prep.documents.length !== 1)
                        throw new Error('完全な調剤データを1件ずつ確定してください');
                    const d = prep.documents[0];
                    if (d.hash !== p.hash) throw new Error('プレビューと原本が一致しません');
                    if (s.imports[d.hash] && !s.imports[d.hash].cancelled)
                        throw new Error('取り込み済みのデータです');
                    if (!Array.isArray(p.quantities)) throw new Error('在庫数量を確認してください');
                    const lots = [];
                    let i = 0;
                    d.visits.forEach((v, vi) => v.items.forEach(m => {
                        if (i >= p.quantities.length) throw new Error('数量が不足しています');
                        const initial = Core.units(p.quantities[i]);
                        if (!m.unit) throw new Error('単位不明：手動登録してください');
                        const id = req.id + '-' + i;
                        if (Object.hasOwn(s.lots, id)) throw new Error('薬剤IDが重複しています');
                        lots.push({ ...m, id, importHash: d.hash, date: v.date,
                            pharmacy: v.pharmacy, visitIndex: vi, initial, ...basis });
                        i++;
                    }));
                    if (i !== p.quantities.length) throw new Error('数量件数が一致しません');
                    const visits = d.visits.map(v => ({
                        date: v.date, pharmacy: v.pharmacy, hospital: v.hospital
                    }));
                    payload = { hash: d.hash, version: d.version, visits, lots, originalId: d.hash };
                    if (JSON.stringify({ ...payload, originalId: '' }).length > 44000)
                        throw new Error('調剤データが保存上限を超えています');
                    const existing = await originalOrNull(d.hash);
                    if (existing) {
                        if ((await validateOriginal(existing, d.hash)).source !== d.source)
                            throw new Error('原本が不整合です');
                    } else {
                        original = { hash: d.hash, source: d.source, parts: d.originals };
                    }
                } else if (req.type === 'manual') {
                    // Request IDs and derived import lot IDs share the same lot
                    // namespace. A fresh request must not overwrite an existing lot.
                    if (Object.hasOwn(s.lots, req.id)) throw new Error('薬剤IDが重複しています');
                    const name = Core.text(p.name), unit = Core.text(p.unit, 30);
                    if (!name || !unit) throw new Error('名称・単位は必須です');
                    payload = { lot: {
                        id: req.id, name, unit, date: Core.date(p.date), initial: Core.units(p.qty),
                        usage: Core.text(p.usage), code: '', codeType: '', pharmacy: Core.text(p.pharmacy),
                        hospital: '', doctor: '', importHash: '', ...basis
                    } };
                } else {
                    payload = Core.command(req.type, p, s, operationAt);
                }
                if (JSON.stringify(payload).length > EVENT_MAX_CHARS)
                    throw new Error('1操作の保存容量を超えました。小分けにしてください');
            } catch (e) {
                // Preparation has not changed either the journal or its originals.
                throw rejected(e.message);
            }
            const event = { id: req.id, at: operationAt, type: req.type, requestHash, payload };
            try {
                const committed = await store.append(event, loaded.revision, original);
                if (committed === false) continue;
            } catch (e) {
                if (isConflict(e)) continue;
                // A network failure may have happened after the atomic commit.
                // The client resolves this by operationStatus using id + hash.
                throw genericStoreError();
            }
            const next = Core.state([event], s);
            return view(next, loaded.revision + 1);
        }
        throw rejected('他の操作で台帳が更新されました。最新の内容を確認して再試行してください。');
    }
    async function getOriginal(key) {
        if (typeof key !== 'string' || !HASH_PATTERN.test(key)) throw new Error('原本がありません');
        const s = (await load()).state;
        if (!s.imports[key]) throw new Error('原本がありません');
        return (await validateOriginal(await originalOrNull(key), key)).source;
    }
    async function exportBackup() {
        const { events, state: s } = await load();
        checkBackupSize('', events);
        if (events.some(e => JSON.stringify(e.payload).length > EVENT_MAX_CHARS))
            throw new Error('台帳に復元上限を超える操作があります');
        const originals = [];
        const hashes = Object.values(s.imports).map(d => d.hash);
        if (typeof store.getOriginalsBulk === 'function' && hashes.length) {
            let rows;
            try { rows = await store.getOriginalsBulk(hashes); }
            catch (_) { throw genericStoreError(); }
            if (!Array.isArray(rows) || rows.length !== hashes.length)
                throw new Error('原本の整合性エラー');
            // Preserve the export order; reject missing, duplicate and unknown rows.
            const byHash = new Map();
            const expected = new Set(hashes);
            for (const row of rows) {
                if (!row || !expected.has(row.hash) || byHash.has(row.hash))
                    throw new Error('原本の整合性エラー');
                byHash.set(row.hash, row);
            }
            for (const h of hashes)
                originals.push(await validateOriginal(byHash.get(h), h));
        } else {
            for (const h of hashes)
                originals.push(await validateOriginal(await originalOrNull(h), h));
        }
        const raw = JSON.stringify({ schema: 2, exportedAt: now().toISOString(), events, originals });
        checkBackupSize(raw, events);
        try { await validateBackup(JSON.parse(raw), +now()); }
        catch (e) {
            throw new Error('復元可能性を確認できません。台帳と原本を別途保全してください：' + e.message);
        }
        return raw;
    }
    async function rebuildData() {
        return getData();
    }
    async function restoreBackup(raw, confirmation) {
        if (confirmation !== '空の台帳に復元') throw new Error('確認文字列が必要です');
        checkBackupSize(raw);
        const b = JSON.parse(raw);
        if (!b || ![1, 2].includes(b.schema) || !Array.isArray(b.events) || !Array.isArray(b.originals))
            throw new Error('バックアップ形式または件数が不正です');
        checkBackupSize(raw, b.events);
        const loaded = await load();
        if (loaded.revision !== 1)
            throw new Error('既存台帳には復元できません。空の別台帳を使用してください');
        const originals = await validateBackup(b, +now());
        // Legacy Drive IDs are remapped to the normalized document hash.
        const events = b.events.map(e => e.type === 'import'
            ? { ...e, payload: { ...e.payload, originalId: e.payload.hash } } : e);
        try {
            const committed = await store.restore(events, Array.from(originals.values()), loaded.revision);
            if (committed === false) throw Error('conflict');
        } catch (e) {
            if (isConflict(e) || e.message === 'conflict')
                throw new Error('既存台帳には復元できません。空の別台帳を使用してください');
            throw genericStoreError();
        }
        return view(Core.state(events), events.length + 1);
    }

    const methods = Object.freeze({
        getData, operationStatus, getBook, getHistory, previewImport, mutate,
        getOriginal, exportBackup, restoreBackup, rebuildData
    });
    return Object.freeze({
        async dispatch(method, args = []) {
            if (typeof method !== 'string' || !Object.hasOwn(methods, method) ||
                !Array.isArray(args) || args.length > 2)
                throw new Error('未対応の操作です');
            return methods[method](...args);
        }
    });
}
