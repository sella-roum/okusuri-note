/**
 * Owner-scoped, append-only Sites D1 transport for the unchanged Core event model.
 * No user data is logged; no SQL is constructed from user input.
 *
 * D1 statements in one batch are one transaction. The named CHECK constraint
 * revision_cas turns a CAS miss into a statement failure (not a successful 0-row
 * UPDATE), so all mutations in that batch roll back even on first-write races.
 */
const LOAD_PAGE_MAX = 512;
const LOAD_RESULT_TARGET_BYTES = 15000000; // Conservative vs D1 result 50MB / Worker 128MB.
const MAX_BOUND_BYTES = 1500000; // Below D1's 2,000,000-byte string/row limit.
const MAX_BACKUP_EVENTS = 20000;
const BULK_HASH_GROUP = 512;
const BACKUP_MAX_RAW_BYTES = 24000000; // 8m UTF-16 units * max 3 UTF-8 bytes/unit.
const encoder = new TextEncoder();
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const ID_PATTERN = /^r-[a-zA-Z0-9-]{16,80}$/;

function failStorage() {
    return new Error('保存または読み取り結果を確認できません。通信状態を確認してください。');
}
function conflict() {
    const error = new Error('台帳が更新されました。再確認してください。');
    error.code = 'CONFLICT';
    return error;
}
function classify(error) {
    // Only the explicit database guard is a known non-commit. In particular,
    // a network exception or a missing response could follow a successful commit.
    if (/CHECK constraint failed:\s*revision_cas\b/i.test(String(error?.message ?? '')))
        return conflict();
    return failStorage();
}
function revision(value) {
    if (!Number.isSafeInteger(value) || value < 1 || value >= Number.MAX_SAFE_INTEGER)
        throw failStorage();
    return value;
}
function eventRow(event, seq) {
    if (!event || typeof event.id !== 'string' || !ID_PATTERN.test(event.id) ||
        typeof event.at !== 'string' || event.at.length > 64 ||
        typeof event.type !== 'string' || event.type.length > 32 ||
        typeof event.requestHash !== 'string' || !HASH_PATTERN.test(event.requestHash) ||
        !event.payload || typeof event.payload !== 'object' || Array.isArray(event.payload))
        throw failStorage();
    const payload = JSON.stringify(event.payload);
    if (typeof payload !== 'string' || payload.length > 45000) throw failStorage();
    return [seq, event.id, event.at, event.type, event.requestHash, payload];
}
function originalRows(original) {
    if (!original || !HASH_PATTERN.test(original.hash) || typeof original.source !== 'string' ||
        original.source.length > 200000 || !Array.isArray(original.parts) ||
        original.parts.length < 1 || original.parts.length > 100 ||
        original.parts.some(part => typeof part !== 'string' || part.length > 200000))
        throw failStorage();
    return {
        head: [original.hash, original.source, original.parts.length],
        parts: original.parts.map((text, i) => [original.hash, i + 1, text])
    };
}
/** Build bounded arrays without quadratic JSON reserialization. */
function jsonChunks(rows) {
    const chunks = [];
    let values = [], bytes = 2;
    for (const row of rows) {
        const value = JSON.stringify(row);
        const size = encoder.encode(value).length;
        if (size + 2 > MAX_BOUND_BYTES) throw failStorage();
        if (values.length && bytes + size + 1 > MAX_BOUND_BYTES) {
            chunks.push('[' + values.join(',') + ']');
            values = []; bytes = 2;
        }
        bytes += size + (values.length ? 1 : 0);
        values.push(value);
    }
    if (values.length) chunks.push('[' + values.join(',') + ']');
    return chunks;
}

export class D1Store {
    #db; #owner;
    constructor(db, owner) {
        if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function' ||
            typeof owner !== 'string' || !owner || owner.length > 256)
            throw failStorage();
        this.#db = db;
        this.#owner = owner;
    }
    #statement(sql, ...args) {
        return this.#db.prepare(sql).bind(...args);
    }
    #guard(expected, next) {
        revision(expected); revision(next);
        return [
            this.#statement('INSERT INTO ledger_heads(owner, revision) VALUES (?, 1) ON CONFLICT(owner) DO NOTHING', this.#owner),
            this.#statement('UPDATE ledger_heads SET revision = CASE WHEN revision = ? THEN ? ELSE -1 END WHERE owner = ?', expected, next, this.#owner)
        ];
    }
    async #batch(statements) {
        try {
            const results = await this.#db.batch(statements);
            if (!Array.isArray(results) || results.length !== statements.length ||
                results.some(result => !result?.success))
                throw failStorage();
            return true;
        } catch (error) {
            throw classify(error);
        }
    }
    async #all(statement) {
        try {
            const result = await statement.all();
            if (!result?.success || !Array.isArray(result.results)) throw failStorage();
            return result.results;
        } catch {
            throw failStorage();
        }
    }
    async load() {
        // Snapshot by immutable journal sequence. Any concurrent successful append
        // has a greater sequence and is excluded by the captured revision.
        const head = await this.#all(this.#statement(
            'SELECT h.revision, (SELECT COUNT(*) FROM journal j WHERE j.owner = h.owner) AS actual_count, (SELECT COALESCE(MAX(length(CAST(j.payload_json AS BLOB))),0) FROM journal j WHERE j.owner = h.owner) AS max_payload_bytes FROM ledger_heads h WHERE h.owner = ?',
            this.#owner
        ));
        if (head.length > 1) throw failStorage();
        const captured = head.length ? revision(head[0].revision) : 1;
        if (head.length && head[0].actual_count !== captured - 1) throw failStorage();
        // Measure the worst payload byte size in this immutable snapshot. JSON
        // result serialization can escape ASCII quote/backslash characters;
        // doubling payload bytes plus 1 KiB for the remaining fields is safe.
        // Typical personal ledgers use 512 rows/page; worst-case large rows
        // have a smaller page to bound result memory and D1's response limit.
        const maxBytes = head.length ? head[0].max_payload_bytes : 0;
        if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > 135000)
            throw failStorage();
        const pageSize = Math.max(1,Math.min(LOAD_PAGE_MAX,
            Math.floor(LOAD_RESULT_TARGET_BYTES/(2*maxBytes+1024))));
        const events = [];
        for (let seq = 1; seq < captured; ) {
            const rows = await this.#all(this.#statement(
                'SELECT seq,id,at,type,request_hash,payload_json FROM journal WHERE owner = ? AND seq >= ? AND seq < ? ORDER BY seq LIMIT ?',
                this.#owner, seq, captured, pageSize
            ));
            if (rows.length !== Math.min(pageSize, captured - seq)) throw failStorage();
            for (const row of rows) {
                if (row.seq !== seq++) throw failStorage();
                let payload;
                try { payload = JSON.parse(row.payload_json); }
                catch { throw failStorage(); }
                if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw failStorage();
                events.push({ id: row.id, at: row.at, type: row.type, requestHash: row.request_hash, payload });
            }
        }
        return { events, revision: captured };
    }
    async getOriginal(hash) {
        if (!HASH_PATTERN.test(hash)) throw failStorage();
        const rows = await this.#all(this.#statement('SELECT o.hash,o.source,o.part_count,(SELECT COUNT(*) FROM original_parts p WHERE p.owner = o.owner AND p.hash = o.hash) AS actual_count FROM originals o WHERE o.owner = ? AND o.hash = ?', this.#owner, hash));
        if (!rows.length) return null;
        if (rows.length !== 1) throw failStorage();
        const original = rows[0];
        // Originals are immutable; separate reads cannot observe mixed versions.
        const parts = [];
        if (!Number.isSafeInteger(original.part_count) || original.part_count < 1 || original.part_count > 100 ||
            original.actual_count !== original.part_count) throw failStorage();
        // One source can contain 100 raw parts. Bound each result below the
        // documented D1 50 MB result size, independent of multibyte text.
        for (let seq=1; seq<=original.part_count; ) {
            const page = await this.#all(this.#statement(
                'SELECT part_no,text FROM original_parts WHERE owner = ? AND hash = ? AND part_no >= ? ORDER BY part_no LIMIT 16',
                this.#owner, hash, seq
            ));
            if (page.length !== Math.min(16,original.part_count+1-seq)) throw failStorage();
            for (const part of page) {
                if (part.part_no !== seq++ || typeof part.text !== 'string') throw failStorage();
                parts.push(part.text);
            }
        }
        return { hash: original.hash, source: original.source, parts };
    }
    async #bulkStats(hashes) {
        // Bounded input (<=512 64-hex hashes); all rows remain owner-scoped.
        const stats = await this.#all(this.#statement(
            `WITH wanted(hash) AS (SELECT value FROM json_each(?)),
            hs AS (SELECT COUNT(*) AS n, COALESCE(SUM(length(CAST(o.source AS BLOB))),0) AS bytes,
              COALESCE(SUM(o.part_count),0) AS expected_parts
              FROM wanted w CROSS JOIN originals o ON o.hash = w.hash AND o.owner = ?),
            ps AS (SELECT COUNT(*) AS n, COALESCE(SUM(length(CAST(p.text AS BLOB))),0) AS bytes
              FROM wanted w CROSS JOIN original_parts p ON p.hash = w.hash AND p.owner = ?)
            SELECT hs.n AS heads, hs.bytes AS source_bytes, hs.expected_parts,
              ps.n AS parts, ps.bytes AS part_bytes FROM hs CROSS JOIN ps`,
            JSON.stringify(hashes),this.#owner,this.#owner
        ));
        const x = stats[0];
        if (stats.length !== 1 || !x ||
            [x.heads,x.source_bytes,x.expected_parts,x.parts,x.part_bytes].some(v=>!Number.isSafeInteger(v)||v<0) ||
            x.heads !== hashes.length || x.parts !== x.expected_parts ||
            x.parts < hashes.length || x.parts > hashes.length*100)
            throw failStorage();
        return x;
    }
    async #bulkReadGroup(hashes, stats, result) {
        // Upper bound of the query JSON payload, including escaping and row
        // labels. Divide by actual group size, not worst single row * N.
        const resultBudget = 2*(stats.source_bytes+stats.part_bytes) +
            stats.heads*1024 + stats.parts*256;
        if (resultBudget > LOAD_RESULT_TARGET_BYTES) {
            if (hashes.length === 1) {
                const o = await this.getOriginal(hashes[0]);
                if (!o || result.has(o.hash)) throw failStorage();
                result.set(o.hash,o);
                return;
            }
            const mid=Math.floor(hashes.length/2), left=hashes.slice(0,mid), right=hashes.slice(mid);
            const ls=await this.#bulkStats(left), rs=await this.#bulkStats(right);
            // The requested rows are immutable. A changed aggregate indicates
            // unexpected corruption rather than a permissible mid-read update.
            for (const k of ['heads','source_bytes','expected_parts','parts','part_bytes'])
                if (ls[k]+rs[k] !== stats[k]) throw failStorage();
            await this.#bulkReadGroup(left,ls,result);
            await this.#bulkReadGroup(right,rs,result);
            return;
        }
        const list=JSON.stringify(hashes), expected=new Set(hashes);
        const heads=await this.#all(this.#statement(
            'SELECT hash,source,part_count FROM originals WHERE owner = ? AND hash IN (SELECT value FROM json_each(?)) ORDER BY hash',
            this.#owner,list
        ));
        if (heads.length !== hashes.length) throw failStorage();
        const group = new Map();
        for (const head of heads) {
            if (!expected.has(head.hash) || group.has(head.hash) || result.has(head.hash) ||
                typeof head.source !== 'string' || head.source.length > 200000 ||
                !Number.isSafeInteger(head.part_count) || head.part_count < 1 || head.part_count > 100)
                throw failStorage();
            group.set(head.hash,{ hash:head.hash,source:head.source,part_count:head.part_count,parts:[] });
        }
        const parts=await this.#all(this.#statement(
            'SELECT hash,part_no,text FROM original_parts WHERE owner = ? AND hash IN (SELECT value FROM json_each(?)) ORDER BY hash,part_no',
            this.#owner,list
        ));
        if (parts.length !== stats.parts) throw failStorage();
        for (const part of parts) {
            const o=group.get(part.hash);
            if (!o || typeof part.text !== 'string' || part.text.length > 200000 ||
                part.part_no !== o.parts.length+1 || o.parts.length >= o.part_count)
                throw failStorage();
            o.parts.push(part.text);
        }
        for (const o of group.values()) {
            if (o.parts.length !== o.part_count) throw failStorage();
            result.set(o.hash,{ hash:o.hash,source:o.source,parts:o.parts });
        }
    }
    async getOriginalsBulk(hashes) {
        if (!Array.isArray(hashes) || hashes.length > MAX_BACKUP_EVENTS ||
            hashes.some(hash=>typeof hash !== 'string' || !HASH_PATTERN.test(hash)) ||
            new Set(hashes).size !== hashes.length)
            throw failStorage();
        if (!hashes.length) return [];
        // First measure aggregate raw bytes without materializing them. A
        // UTF-8 raw total >24 MB cannot fit the <=8m UTF-16 portable backup
        // even before JSON serialization or journal-event overhead.
        const groups=[];
        let bytes=0;
        for (let i=0;i<hashes.length;i+=BULK_HASH_GROUP) {
            const group=hashes.slice(i,i+BULK_HASH_GROUP), stats=await this.#bulkStats(group);
            bytes += stats.source_bytes + stats.part_bytes;
            if (!Number.isSafeInteger(bytes) || bytes > BACKUP_MAX_RAW_BYTES) throw failStorage();
            groups.push({hashes:group,stats});
        }
        const result=new Map();
        for (const group of groups) await this.#bulkReadGroup(group.hashes,group.stats,result);
        if (result.size !== hashes.length || hashes.some(hash=>!result.has(hash))) throw failStorage();
        return hashes.map(hash=>result.get(hash));
    }
    async append(event, expectedRevision, originalOrNull = null) {
        revision(expectedRevision);
        const row = eventRow(event, expectedRevision);
        const statements = this.#guard(expectedRevision, expectedRevision + 1);
        if (originalOrNull !== null) {
            // Backend validates existing hash/source/parts and passes null for
            // an existing original. A duplicate insert fails instead of replacing.
            const {head,parts} = originalRows(originalOrNull);
            statements.push(this.#statement('INSERT INTO originals(owner,hash,source,part_count) VALUES (?,?,?,?)', this.#owner, ...head));
            for (const chunk of jsonChunks(parts)) statements.push(this.#insertParts(chunk));
        }
        statements.push(this.#statement('INSERT INTO journal(owner,seq,id,at,type,request_hash,payload_json) VALUES (?,?,?,?,?,?,?)', this.#owner, ...row));
        return this.#batch(statements);
    }
    #insertParts(chunk) {
        return this.#statement(
            "INSERT INTO original_parts(owner,hash,part_no,text) SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]') FROM json_each(?)",
            this.#owner, chunk
        );
    }
    async restore(events, originals, expectedRevision) {
        if (expectedRevision !== 1) throw conflict();
        if (!Array.isArray(events) || events.length > MAX_BACKUP_EVENTS || !Array.isArray(originals))
            throw failStorage();
        // Backend validates the portable backup and enforces the 8m UTF-16 char
        // limit. Use bound JSON chunks to avoid 100 SQL parameters/2 MB strings.
        // All chunks are executed in a SINGLE batch; neither a partial restore nor
        // an unguarded write is allowed. The final head is committed atomically.
        const eventRows = events.map((event,i) => eventRow(event,i+1));
        const originalHeads = [], originalParts = [];
        for (const original of originals) {
            const {head,parts} = originalRows(original);
            originalHeads.push(head);
            originalParts.push(...parts);
        }
        const statements = [
            this.#statement('INSERT INTO ledger_heads(owner, revision) VALUES (?, 1) ON CONFLICT(owner) DO NOTHING', this.#owner),
            this.#statement('UPDATE ledger_heads SET revision = CASE WHEN revision = 1 AND NOT EXISTS (SELECT 1 FROM journal WHERE owner = ?) AND NOT EXISTS (SELECT 1 FROM originals WHERE owner = ?) THEN ? ELSE -1 END WHERE owner = ?', this.#owner, this.#owner, events.length + 1, this.#owner)
        ];
        for (const chunk of jsonChunks(originalHeads)) statements.push(this.#statement(
            "INSERT INTO originals(owner,hash,source,part_count) SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]') FROM json_each(?)",
            this.#owner, chunk
        ));
        for (const chunk of jsonChunks(originalParts)) statements.push(this.#insertParts(chunk));
        for (const chunk of jsonChunks(eventRows)) statements.push(this.#statement(
            "INSERT INTO journal(owner,seq,id,at,type,request_hash,payload_json) SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),json_extract(value,'$[3]'),json_extract(value,'$[4]'),json_extract(value,'$[5]') FROM json_each(?)",
            this.#owner,chunk
        ));
        return this.#batch(statements);
    }
}
export function createStore(db, owner) {
    return new D1Store(db, owner);
}
