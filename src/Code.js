/** GAS entrypoints. Deploy as owner, access only yourself. */
function normalizeEmail_(value) {
    if (typeof value !== 'string') return '';
    const email = value.trim().toLowerCase();
    const [local, domain, extra] = email.split('@');
    if (!local || !domain || extra !== undefined || email.length > 254 || local.length > 64)
        return '';
    if (!/^[a-z0-9_%+-]+(?:\.[a-z0-9_%+-]+)*$/.test(local)) return '';
    const labels = domain.split('.');
    if (labels.length < 2) return '';
    return labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
        ? email
        : '';
}

/** Check the Google-authenticated caller, never a client argument or effective user. */
function allowedEmail_() {
    try {
        const active = normalizeEmail_(Session.getActiveUser().getEmail());
        if (!active) return '';
        const raw = PropertiesService.getScriptProperties().getProperty('ALLOWED_EMAILS');
        if (typeof raw !== 'string' || !raw.trim()) return '';
        const entries = raw.split(',').map(normalizeEmail_);
        if (entries.some((email) => !email)) return '';
        return entries.includes(active) ? active : '';
    } catch (_) {
        // Identity or configuration failure is always a denial.
        return '';
    }
}

function canSetup_() {
    try {
        const active = allowedEmail_();
        return !!active && active === normalizeEmail_(Session.getEffectiveUser().getEmail());
    } catch (_) {
        return false;
    }
}
function doGet() {
    if (!allowedEmail_()) return HtmlService.createHtmlOutput('');
    return HtmlService.createTemplateFromFile('Index')
        .evaluate()
        .setTitle('お薬手帳')
        .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
function include_(name) {
    return HtmlService.createHtmlOutputFromFile(name).getContent();
}
/** Run once in the GAS editor. Creates private storage in My Drive. */
function setup() {
    if (!canSetup_()) return null;
    const lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
        const props = PropertiesService.getScriptProperties();
        if (props.getProperty('DB_ID')) return '既に初期化済み';
        const folder = DriveApp.createFolder(
            'お薬手帳 ' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyyMMdd-HHmmss')
        );
        const originals = folder.createFolder('originals');
        const db = SpreadsheetApp.create('お薬手帳データベース');
        DriveApp.getFileById(db.getId()).moveTo(folder);
        const sh = db.getSheets()[0];
        sh.setName('Journal');
        sh.getRange(1, 1, 1, 5).setValues([['id', 'at', 'type', 'requestHash', 'payloadJson']]);
        sh.setFrozenRows(1);
        sh.getRange('A:E').setNumberFormat('@');
        props.setProperties({
            DB_ID: db.getId(),
            ROOT_ID: folder.getId(),
            ORIGINALS_ID: originals.getId()
        });
        return '初期化完了';
    } finally {
        lock.releaseLock();
    }
}
let configMemo_;
function config_() {
    if (configMemo_) return configMemo_;
    const p = PropertiesService.getScriptProperties().getProperties();
    if (!p.DB_ID || !p.ORIGINALS_ID) throw new Error('先にGASエディタからsetupを実行してください');
    return (configMemo_ = p);
}
function hash_(s) {
    return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
        .map((x) => ('0' + ((x + 256) % 256).toString(16)).slice(-2))
        .join('');
}
function journal_() {
    return SpreadsheetApp.openById(config_().DB_ID).getSheetByName('Journal');
}
function read_(sh = journal_(), from = 2, end = sh.getLastRow()) {
    if (end < from) return [];
    return sh
        .getRange(from, 1, end - from + 1, 5)
        .getValues()
        .map((r) => {
            if (!r[0] || !r[4]) throw new Error('台帳が破損しています');
            return {
                id: String(r[0]),
                at: String(r[1]),
                type: String(r[2]),
                requestHash: String(r[3]),
                payload: JSON.parse(r[4])
            };
        });
}
/** Fixed cache keys, one current generation per database. Never authoritative. */
function cacheKey_() {
    return 'journal-model:basis2:' + config_().DB_ID;
}
function cacheWrite_(revision, state) {
    try {
        const cache = CacheService.getScriptCache(),
            key = cacheKey_();
        const json = JSON.stringify(state);
        const chunks = [];
        // 20,000 UTF-16 code units stay below the 100 KB per-key limit.
        if (json.length <= 2000000) {
            for (let i = 0; i < json.length;) {
                let end = Math.min(i + 20000, json.length);
                if (end < json.length && /[\uD800-\uDBFF]/.test(json[end - 1])) end--;
                chunks.push(json.slice(i, end));
                i = end;
            }
        }
        // Invalidate manifest first. A partial write is always a cache miss.
        cache.put(key, '', 600);
        if (!chunks.length) return;
        const values = {};
        chunks.forEach((chunk, i) => {
            values[key + ':' + i] = revision + ':' + chunk;
        });
        cache.putAll(values, 600);
        cache.put(key, JSON.stringify({ revision, count: chunks.length }), 600);
    } catch (_) {
        /* Cache failure never changes commit success. */
    }
}
function load_(warmCache = true) {
    const sh = journal_(),
        revision = sh.getLastRow();
    try {
        const cache = CacheService.getScriptCache(),
            key = cacheKey_();
        const meta = JSON.parse(cache.get(key) || 'null');
        if (
            meta &&
            meta.revision === revision &&
            Number.isInteger(meta.count) &&
            meta.count > 0 &&
            meta.count <= 101
        ) {
            const keys = Array.from({ length: meta.count }, (_, i) => key + ':' + i);
            const values = cache.getAll(keys);
            if (
                keys.every(
                    (k) => typeof values[k] === 'string' && values[k].startsWith(revision + ':')
                )
            ) {
                return {
                    sh,
                    revision,
                    state: Core.state(
                        [],
                        JSON.parse(
                            keys.map((k) => values[k].slice(String(revision).length + 1)).join('')
                        )
                    )
                };
            }
        }
    } catch (_) {
        /* Cache miss. */
    }
    const checkpoint = readCheckpoint_(sh, revision);
    const state = checkpoint
        ? Core.state(read_(sh, checkpoint.revision + 1, revision), checkpoint.state)
        : Core.state(read_(sh, 2, revision));
    if (warmCache) cacheWrite_(revision, state);
    return { sh, revision, state };
}
/** A private, derived checkpoint every 100 commits. Invalid/missing data falls back to Journal. */
function readCheckpoint_(sh, revision) {
    try {
        const props = PropertiesService.getScriptProperties(),
            raw = props.getProperty('CHECKPOINT');
        if (!raw) return null;
        const meta = JSON.parse(raw);
        if (
            meta.model !== 2 ||
            meta.db !== config_().DB_ID ||
            meta.revision < 2 ||
            meta.revision > revision ||
            revision - meta.revision > 1000
        )
            return null;
        const anchor = sh.getRange(meta.revision, 1, 1, 5).getValues()[0];
        if (hash_(JSON.stringify(anchor.map(String))) !== meta.anchor) return null;
        const json = DriveApp.getFileById(meta.fileId).getBlob().getDataAsString('UTF-8');
        if (hash_(json) !== meta.hash) return null;
        const state = JSON.parse(json);
        if (
            !state.lots ||
            !state.requests ||
            !state.logs ||
            !state.imports ||
            !state.usedSlots ||
            !Array.isArray(state.adjustments)
        )
            return null;
        return { revision: meta.revision, state };
    } catch (_) {
        return null;
    }
}
function checkpointWrite_(sh, revision, state, force = false) {
    if (!force && (revision - 1) % 100 !== 0) return;
    try {
        const props = PropertiesService.getScriptProperties(),
            json = JSON.stringify(state);
        if (json.length > 8000000) return;
        const old = props.getProperty('CHECKPOINT'),
            anchor = sh.getRange(revision, 1, 1, 5).getValues()[0];
        const folder = DriveApp.getFolderById(config_().ORIGINALS_ID),
            file = folder.createFile('checkpoint-' + revision + '.json', json, MimeType.PLAIN_TEXT);
        props.setProperty(
            'CHECKPOINT',
            JSON.stringify({
                model: 2,
                db: config_().DB_ID,
                revision,
                fileId: file.getId(),
                hash: hash_(json),
                anchor: hash_(JSON.stringify(anchor.map(String)))
            })
        );
        if (old)
            try {
                DriveApp.getFileById(JSON.parse(old).fileId).setTrashed(true);
            } catch (_) {}
    } catch (_) {
        /* derived data; Journal is committed regardless */
    }
}
function locked_(fn) {
    const lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
        return fn();
    } finally {
        lock.releaseLock();
    }
}
function today_() {
    return Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
}
function day_(at) {
    return new Date(Date.parse(at) + 9 * 3600000).toISOString().slice(0, 10);
}
function view_(s, revision) {
    const today = today_(),
        usedSlots = Object.create(null),
        ids = new Set();
    for (const [slot, id] of Object.entries(s.usedSlots))
        if (slot.split('|')[1] === today) {
            usedSlots[slot] = id;
            ids.add(id);
        }
    const logs = Object.values(s.logs).filter((x) => ids.has(x.id) || day_(x.at) === today);
    return {
        lots: Object.values(s.lots),
        imports: [],
        logs,
        adjustments: [],
        usedSlots,
        today,
        revision,
        dbKey: hash_(config_().DB_ID)
    };
}
function getData() {
    if (!allowedEmail_()) return null;
    return locked_(() => {
        const x = load_();
        return view_(x.state, x.revision);
    });
}
function operationStatus(id, request) {
    if (!allowedEmail_()) return null;
    return locked_(() => {
        const x = load_(),
            saved = x.state.requests[id];
        const matches =
            !!saved &&
            !!request &&
            (typeof request === 'string'
                ? saved.requestHash === request
                : request.id === id &&
                  saved.requestHash ===
                      hash_(JSON.stringify([request.type, request.payload || {}])));
        return {
            committed: matches,
            exists: !!saved,
            requestHash: saved ? saved.requestHash : null,
            data: view_(x.state, x.revision)
        };
    });
}
function getBook() {
    if (!allowedEmail_()) return null;
    return locked_(() =>
        Object.values(load_().state.imports)
            .filter((x) => !x.cancelled)
            .map((x) => ({ hash: x.hash, version: x.version, visits: x.visits }))
    );
}
function getHistory(query) {
    if (!allowedEmail_()) return null;
    return locked_(() => {
        const x = load_(),
            s = x.state,
            q = query || {},
            offset = Number(q.offset || 0);
        if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('ページ番号が不正です');
        if (q.day) Core.date(q.day);
        const rows = [
            ...Object.values(s.logs).map((r) => ({ ...r, kind: 'log', when: r.at })),
            ...s.adjustments.map((r) => ({ ...r, kind: 'adjust', when: r.at }))
        ]
            .filter((r) => !q.day || day_(r.when) === q.day)
            .sort((a, b) => Date.parse(b.when) - Date.parse(a.when) || b.id.localeCompare(a.id));
        return { rows: rows.slice(offset, offset + 50), total: rows.length, revision: x.revision };
    });
}
function prepare_(sources) {
    const a = Core.assemble(sources);
    return {
        pending: a.pending,
        documents: a.complete.map((d) => ({
            hash: hash_(d.source),
            ...Core.parse(d.source),
            source: d.source,
            originals: d.originals
        }))
    };
}
function previewImport(sources) {
    if (!allowedEmail_()) return null;
    if (!Array.isArray(sources) || !sources.length || sources.length > 100)
        throw new Error('1〜100件を選択してください');
    const groups = new Map(),
        errors = [],
        pending = [],
        documents = [];
    sources.forEach((raw, index) => {
        try {
            const rows = Core.csv(raw),
                part = rows.find((r) => r[0] === '911');
            const key = part ? 'part:' + part[1] : 'single:' + hash_(Core.encode(rows));
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(index);
        } catch (e) {
            errors.push({ indices: [index], message: e.message });
        }
    });
    return locked_(() => {
        const s = load_().state;
        for (const indices of groups.values())
            try {
                const p = prepare_(indices.map((i) => sources[i]));
                pending.push(...p.pending);
                for (const d of p.documents) {
                    const { source, originals, ...rest } = d;
                    documents.push({
                        ...rest,
                        indices: originals.map((x) => indices.find((i) => sources[i] === x)),
                        duplicate: !!s.imports[d.hash] && !s.imports[d.hash].cancelled
                    });
                }
            } catch (e) {
                errors.push({ indices, message: e.message });
            }
        return { pending, documents, errors };
    });
}
function append_(
    id,
    type,
    requestHash,
    payload,
    sh = journal_(),
    revision = sh.getLastRow(),
    at = new Date().toISOString()
) {
    const json = JSON.stringify(payload);
    if (json.length > 45000) throw new Error('1操作の保存容量を超えました。小分けにしてください');
    if (typeof sh.getMaxRows === 'function' && revision >= sh.getMaxRows())
        sh.insertRowsAfter(sh.getMaxRows(), 1000);
    sh.getRange(revision + 1, 1, 1, 5).setValues([[id, at, type, requestHash, json]]);
    SpreadsheetApp.flush();
    return { id, at, type, requestHash, payload };
}
/** Every write is serialized and idempotent. A single row is the logical commit. */
function mutate(req) {
    if (!allowedEmail_()) return null;
    if (!req || !/^r-[a-zA-Z0-9-]{16,80}$/.test(req.id) || typeof req.type !== 'string')
        throw new Error('操作ID不正');
    const p = req.payload || {};
    const requestHash = hash_(JSON.stringify([req.type, p]));
    return locked_(() => {
        const loaded = load_(false),
            s = loaded.state;
        const old = s.requests[req.id];
        if (old) {
            if (old.requestHash !== requestHash) throw new Error('操作IDの再利用');
            return view_(s, loaded.revision);
        }
        let payload;
        const operationAt = new Date().toISOString();
        try {
            if (req.type === 'adjust' && p.expectedRevision !== loaded.revision)
                throw new Error(
                    '他の操作で台帳が更新されました。閉じて更新し、実残数を数え直してください。'
                );
            const basis = {};
            if (['import', 'manual'].includes(req.type) && p.basisAt !== undefined) {
                basis.basisAt = Core.timestamp(p.basisAt);
                if (Date.parse(basis.basisAt) > Date.now() + 60000)
                    throw new Error('在庫基準日時が未来です');
            }
            if (req.type === 'import') {
                const prep = prepare_(p.sources);
                if (prep.pending.length || prep.documents.length !== 1)
                    throw new Error('完全な調剤データを1件ずつ確定してください');
                const d = prep.documents[0];
                if (d.hash !== p.hash) throw new Error('プレビューと原本が一致しません');
                if (s.imports[d.hash] && !s.imports[d.hash].cancelled)
                    throw new Error('取り込み済みのデータです');
                if (!Array.isArray(p.quantities)) throw new Error('在庫数量を確認してください');
                const lots = [];
                let i = 0;
                d.visits.forEach((v, vi) =>
                    v.items.forEach((m) => {
                        if (i >= p.quantities.length) throw new Error('数量が不足しています');
                        const initial = Core.units(p.quantities[i]);
                        if (!m.unit) throw new Error('単位不明：手動登録してください');
                        lots.push({
                            ...m,
                            id: req.id + '-' + i,
                            importHash: d.hash,
                            date: v.date,
                            pharmacy: v.pharmacy,
                            visitIndex: vi,
                            initial,
                            ...basis
                        });
                        i++;
                    })
                );
                if (i !== p.quantities.length) throw new Error('数量件数が一致しません');
                const visits = d.visits.map((v) => ({
                    date: v.date,
                    pharmacy: v.pharmacy,
                    hospital: v.hospital
                }));
                payload = { hash: d.hash, version: d.version, visits, lots, originalId: '' };
                if (JSON.stringify(payload).length > 44000)
                    throw new Error('調剤データが保存上限を超えています');
                const folder = DriveApp.getFolderById(config_().ORIGINALS_ID);
                const filename = d.hash + '.json';
                const existing = folder.getFilesByName(filename);
                const raw = JSON.stringify({ hash: d.hash, source: d.source, parts: d.originals });
                let f;
                if (existing.hasNext()) {
                    f = existing.next();
                    if (
                        validateOriginal_(JSON.parse(f.getBlob().getDataAsString('UTF-8')), d.hash)
                            .source !== d.source
                    )
                        throw new Error('原本が不整合です');
                } else f = folder.createFile(filename, raw, MimeType.PLAIN_TEXT);
                payload.originalId = f.getId();
            } else if (req.type === 'manual') {
                const name = Core.text(p.name),
                    unit = Core.text(p.unit, 30);
                if (!name || !unit) throw new Error('名称・単位は必須です');
                payload = {
                    lot: {
                        id: req.id,
                        name,
                        unit,
                        date: Core.date(p.date),
                        initial: Core.units(p.qty),
                        usage: Core.text(p.usage),
                        code: '',
                        codeType: '',
                        pharmacy: Core.text(p.pharmacy),
                        hospital: '',
                        doctor: '',
                        importHash: '',
                        ...basis
                    }
                };
            } else payload = Core.command(req.type, p, s, operationAt);
        } catch (e) {
            // Nothing has been appended; validation or original preparation failed.
            throw new Error('[REJECTED] ' + e.message);
        }
        const event = append_(
            req.id,
            req.type,
            requestHash,
            payload,
            loaded.sh,
            loaded.revision,
            operationAt
        );
        const next = Core.state([event], s);
        cacheWrite_(loaded.revision + 1, next);
        checkpointWrite_(loaded.sh, loaded.revision + 1, next);
        return view_(next, loaded.revision + 1);
    });
}
function validateOriginal_(o, hash) {
    if (
        !o ||
        o.hash !== hash ||
        typeof o.source !== 'string' ||
        hash_(o.source) !== hash ||
        !Array.isArray(o.parts)
    )
        throw new Error('原本の整合性エラー');
    Core.parse(o.source);
    const a = Core.assemble(o.parts);
    if (a.pending.length || a.complete.length !== 1 || a.complete[0].source !== o.source)
        throw new Error('原本分割情報が不整合です');
    return o;
}
function getOriginal(hash) {
    if (!allowedEmail_()) return null;
    return locked_(() => {
        const s = load_().state;
        const d = s.imports[hash];
        if (!d) throw new Error('原本がありません');
        return validateOriginal_(
            JSON.parse(DriveApp.getFileById(d.originalId).getBlob().getDataAsString('UTF-8')),
            hash
        ).source;
    });
}
const BACKUP_MAX_CHARS = 8000000,
    BACKUP_MAX_EVENTS = 20000,
    EVENT_MAX_CHARS = 45000;
function checkBackupSize_(raw, events) {
    if (
        typeof raw !== 'string' ||
        raw.length > BACKUP_MAX_CHARS ||
        (events && events.length > BACKUP_MAX_EVENTS)
    )
        throw new Error(
            'アプリで復元できるバックアップ上限（800万文字・2万操作）を超えています。台帳と原本フォルダをDriveで別途保全してください。'
        );
}
function exportBackup() {
    if (!allowedEmail_()) return null;
    return locked_(() => {
        const events = read_();
        checkBackupSize_('', events);
        if (events.some((e) => JSON.stringify(e.payload).length > EVENT_MAX_CHARS))
            throw new Error('台帳に復元上限を超える操作があります');
        const s = Core.state(events);
        const raw = JSON.stringify({
            schema: 2,
            exportedAt: new Date().toISOString(),
            events,
            originals: Object.values(s.imports).map((d) =>
                validateOriginal_(
                    JSON.parse(
                        DriveApp.getFileById(d.originalId).getBlob().getDataAsString('UTF-8')
                    ),
                    d.hash
                )
            )
        });
        checkBackupSize_(raw, events);
        try {
            validateBackup_(JSON.parse(raw));
        } catch (e) {
            throw new Error(
                '復元可能性を確認できません。台帳と原本をDriveで保全してください：' + e.message
            );
        }
        return raw;
    });
}
/** Rebuild derived state from Journal; no event changes. */
function rebuildData() {
    if (!allowedEmail_()) return null;
    return locked_(() => {
        const sh = journal_(),
            revision = sh.getLastRow(),
            state = Core.state(read_(sh, 2, revision));
        PropertiesService.getScriptProperties().setProperty('CHECKPOINT', '');
        cacheWrite_(revision, state);
        return view_(state, revision);
    });
}
/** Validate all persisted events and original sources before export or restore. */
function validateBackup_(b) {
    const ids = new Set(),
        originals = new Map();
    for (const o of b.originals) {
        if (!o || originals.has(o.hash)) throw new Error('原本の整合性エラー');
        validateOriginal_(o, o.hash);
        originals.set(o.hash, o);
    }
    for (const e of b.events) {
        if (
            !e ||
            !/^r-[a-zA-Z0-9-]{16,80}$/.test(e.id) ||
            ids.has(e.id) ||
            !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(e.at) ||
            !Number.isFinite(Date.parse(e.at)) ||
            !/^[0-9a-f]{64}$/.test(e.requestHash) ||
            !['import', 'manual', 'schedule', 'take', 'undo', 'adjust', 'cancelImport'].includes(
                e.type
            ) ||
            !e.payload ||
            typeof e.payload !== 'object' ||
            JSON.stringify(e.payload).length > EVENT_MAX_CHARS
        )
            throw new Error('台帳イベントが不正です');
        if (
            (e.type === 'take' &&
                e.payload.items?.some((i) => Object.prototype.hasOwnProperty.call(i, 'void'))) ||
            (e.type === 'import' && Object.prototype.hasOwnProperty.call(e.payload, 'cancelled'))
        )
            throw new Error(
                '旧版のバックアップに原本変更が含まれています。元の台帳を更新版で再出力してください'
            );
        Core.timestamp(e.at.replace(/\.\d{3}Z$/, 'Z'));
        if (Date.parse(e.at) > Date.now() + 60000)
            throw new Error('未来の台帳イベントは復元できません');
        ids.add(e.id);
        if (e.type === 'import' && !originals.has(e.payload.hash))
            throw new Error('原本が不足しています');
    }
    // Validate in journal order before any Drive or Sheet write. The local
    // replay model is owned exclusively by this restore, so avoid copying
    // the entire history for each event.
    const usedOriginals = new Set(
        b.events.filter((e) => e.type === 'import').map((e) => e.payload.hash)
    );
    if (originals.size !== usedOriginals.size) throw new Error('未参照の原本が含まれています');
    let replay = Core.state([]);
    for (const e of b.events) {
        Core.validateEvent(e, replay, originals.get(e.payload.hash));
        replay = Core.state([e], replay, true);
    }
    for (const l of Object.values(replay.lots)) {
        if (
            !Number.isSafeInteger(l.balance) ||
            l.balance < 0 ||
            !Number.isSafeInteger(l.initial) ||
            l.initial < 0 ||
            !l.name ||
            !l.unit
        )
            throw new Error('復元後の薬剤在庫が不正です');
    }
    return originals;
}
/** Restore only into an empty Journal. Never overwrite an existing database. */
function restoreBackup(raw, confirmation) {
    if (!allowedEmail_()) return null;
    if (confirmation !== '空の台帳に復元') throw new Error('確認文字列が必要です');
    checkBackupSize_(raw);
    const b = JSON.parse(raw);
    if (!b || ![1, 2].includes(b.schema) || !Array.isArray(b.events) || !Array.isArray(b.originals))
        throw new Error('バックアップ形式または件数が不正です');
    checkBackupSize_(raw, b.events);
    return locked_(() => {
        const sh = journal_();
        if (sh.getLastRow() !== 1)
            throw new Error('既存台帳には復元できません。新規GASプロジェクトを初期化してください');
        const originals = validateBackup_(b);
        const folder = DriveApp.getFolderById(config_().ORIGINALS_ID),
            fileIds = new Map();
        for (const [hash, o] of originals) {
            const name = hash + '.json',
                existing = folder.getFilesByName(name);
            let f;
            if (existing.hasNext()) {
                f = existing.next();
                if (
                    validateOriginal_(JSON.parse(f.getBlob().getDataAsString('UTF-8')), hash)
                        .source !== o.source
                )
                    throw new Error('原本が不整合です');
            } else f = folder.createFile(name, JSON.stringify(o), MimeType.PLAIN_TEXT);
            fileIds.set(hash, f.getId());
        }
        // Replay does not modify the source events. Remap Drive IDs only.
        const events = b.events;
        for (const e of events)
            if (e.type === 'import') e.payload.originalId = fileIds.get(e.payload.hash);
        if (events.length) {
            const rows = events.map((e) => [
                e.id,
                e.at,
                e.type,
                e.requestHash,
                JSON.stringify(e.payload)
            ]);
            if (rows.some((r) => r[4].length > EVENT_MAX_CHARS))
                throw new Error('復元時のイベントサイズ上限を超えています');
            if (typeof sh.getMaxRows === 'function' && sh.getMaxRows() < rows.length + 1)
                sh.insertRowsAfter(sh.getMaxRows(), rows.length + 1 - sh.getMaxRows());
            sh.getRange(2, 1, rows.length, 5).setValues(rows);
            SpreadsheetApp.flush();
        }
        const state = Core.state(events);
        cacheWrite_(events.length + 1, state);
        if (events.length >= 100) checkpointWrite_(sh, events.length + 1, state, true);
        return view_(state, events.length + 1);
    });
}
