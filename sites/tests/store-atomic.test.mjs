import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/store.mjs';
import { createTestDb } from './store-test-d1.mjs';

function event(n, payload = { dummy: '架空A' }, type = 'manual') {
    return {id:'r-' + String(n).padStart(16,'0'), at:'2026-12-31T00:00:00.000Z', type, requestHash:'a'.repeat(64), payload };
}
const original = {
    hash:'b'.repeat(64), source:'架空CSV', parts:['架空パート1','架空パート2']
};
const importEvent = n => event(n,{hash:original.hash,originalId:original.hash},'import');
const isConflict = e => e?.code === 'CONFLICT';

test('D1-01 empty ledger, ordered append, revision and persisted reopen', async () => {
    const dir = mkdtempSync(join(tmpdir(),'okusuri-d1-test-'));
    try {
        const file = join(dir,'dummy.sqlite');
        let db = createTestDb(file);
        let store = createStore(db,'owner-A');
        assert.deepEqual(await store.load(),{events:[],revision:1});
        const first = event(1), second = event(2);
        assert.equal(await store.append(first,1),true);
        assert.equal(await store.append(second,2),true);
        db.close();
        db = createTestDb(file);
        store = createStore(db,'owner-A');
        assert.deepEqual(await store.load(),{events:[first,second],revision:3});
        db.close();
    } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('D1-02 revision race, same owner only one succeeds, no orphan original', async () => {
    const db = createTestDb();
    try {
        const a = createStore(db,'owner'), b = createStore(db,'owner');
        const x = importEvent(1);
        const y = event(2);
        const results = await Promise.allSettled([a.append(x,1,original), b.append(y,1,null)]);
        assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
        const rejected=results.find(r=>r.status==='rejected');
        assert.equal(rejected.reason.code,'CONFLICT');
        const saved=await a.load();
        assert.deepEqual(saved,{events:[x],revision:2});
        assert.deepEqual(await a.getOriginal(original.hash),original);
        assert.equal(await b.getOriginal('c'.repeat(64)),null);
        assert.equal(await b.append(y,2),true);
        assert.deepEqual(await a.load(),{events:[x,y],revision:3});
    } finally { db.close(); }
});

test('D1-03 first-append race where original loses, original rollback and empty-owner stale expected revision', async () => {
    const db=createTestDb();
    try {
        const a=createStore(db,'owner'), b=createStore(db,'owner');
        const results=await Promise.allSettled([a.append(event(1),1),b.append(importEvent(2),1,original)]);
        assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
        assert.equal(results[1].reason?.code,'CONFLICT');
        assert.equal(await a.getOriginal(original.hash),null);
        await assert.rejects(createStore(db,'new-owner').append(event(9),8),isConflict);
        assert.deepEqual(await createStore(db,'new-owner').load(),{events:[],revision:1});
        assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM ledger_heads WHERE owner = ?').get('new-owner').n,0);
    } finally { db.close(); }
});

test('D1-04 all owner-scoped reads and writes including same event ID or original hash', async () => {
    const db=createTestDb();
    try {
        const a=createStore(db,'owner-A'), b=createStore(db,"owner-B' OR 1=1 --");
        const e=importEvent(1);
        await a.append(e,1,original);
        assert.deepEqual(await b.load(),{events:[],revision:1});
        assert.equal(await b.getOriginal(original.hash),null);
        const other={...original,source:'架空B',parts:['架空B']};
        await b.append(e,1,other);
        assert.deepEqual(await a.getOriginal(original.hash),original);
        assert.deepEqual(await b.getOriginal(original.hash),other);
        assert.equal((await a.load()).revision,2);
        assert.equal((await b.load()).revision,2);
    } finally { db.close(); }
});

test('D1-05 duplicate event and duplicate original never overwrite or advance', async () => {
    const db=createTestDb();
    try {
        const a=createStore(db,'owner');
        const e=importEvent(1);
        await a.append(e,1,original);
        await assert.rejects(a.append({...e,payload:{counter:1}},2));
        await assert.rejects(a.append(importEvent(2),2,{...original,source:'架空変更'}));
        assert.deepEqual(await a.load(),{events:[e],revision:2});
        assert.deepEqual(await a.getOriginal(original.hash),original);
    } finally { db.close(); }
});

test('D1-06 injected failure after original and parts (before journal) rolls back all', async () => {
    const db=createTestDb();
    try {
        const a=createStore(db,'owner');
        db.failNextBatchAt(4); // guard insert/update, original, parts, journal
        await assert.rejects(a.append(importEvent(1),1,original),e=>e.code!=='CONFLICT');
        assert.deepEqual(await a.load(),{events:[],revision:1});
        assert.equal(await a.getOriginal(original.hash),null);
        assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM original_parts').get().n,0);
        assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM ledger_heads').get().n,0);
        await a.append(importEvent(1),1,original);
        assert.deepEqual(await a.getOriginal(original.hash),original);
    } finally { db.close(); }
});

test('D1-07 response loss after committed batch remains UNKNOWN and recoverable', async () => {
    const db=createTestDb();
    try {
        const a=createStore(db,'owner'); const e=importEvent(1);
        db.loseNextBatchResponse();
        await assert.rejects(a.append(e,1,original), e=>e.code!=='CONFLICT' && !e.message.includes('simulated'));
        assert.deepEqual(await a.load(),{events:[e],revision:2});
        assert.deepEqual(await a.getOriginal(original.hash),original);
        await assert.rejects(a.append(e,1,original),isConflict);
    } finally { db.close(); }
});

test('D1-08 restore into empty owner atomically, existing restore denied, other owner intact', async () => {
    const db=createTestDb();
    try {
        const a=createStore(db,'owner-A'), b=createStore(db,'owner-B');
        const eventA=event(10);
        await a.append(eventA,1);
        const events=[importEvent(1),event(2)];
        assert.equal(await b.restore(events,[original],1),true);
        assert.deepEqual(await b.load(),{events,revision:3});
        assert.deepEqual(await b.getOriginal(original.hash),original);
        await assert.rejects(b.restore([],[],1),isConflict);
        assert.deepEqual(await b.load(),{events,revision:3});
        assert.deepEqual(await a.load(),{events:[eventA],revision:2});
        assert.equal(await a.getOriginal(original.hash),null);
    } finally { db.close(); }
});

test('D1-09 restore rollback after originals and parts; no partial success or revision advance', async () => {
    const db=createTestDb();
    try {
        const a=createStore(db,'owner');
        db.failNextBatchAt(4);
        await assert.rejects(a.restore([importEvent(1),event(2)],[original],1));
        assert.deepEqual(await a.load(),{events:[],revision:1});
        assert.equal(await a.getOriginal(original.hash),null);
        assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM original_parts').get().n,0);
        // SQL UNIQUE failure is also transactional and doesn't update prior state.
        await assert.rejects(a.restore([event(1),event(1)],[original],1));
        assert.equal(await a.getOriginal(original.hash),null);
        assert.deepEqual(await a.load(),{events:[],revision:1});
    } finally { db.close(); }
});

test('D1-10 competing restore/append serialized, stale snapshots rejected', async () => {
    const db=createTestDb();
    try {
        const a=createStore(db,'owner');
        const events=[importEvent(1),event(2)];
        const results=await Promise.allSettled([a.restore(events,[original],1),a.append(event(3),1)]);
        assert.equal(results[0].status,'fulfilled');
        assert.equal(results[1].reason.code,'CONFLICT');
        assert.deepEqual(await a.load(),{events,revision:3});
    } finally { db.close(); }
});

test('D1-11 paged load captures immutable sequence despite concurrent owner append', async () => {
    const db=createTestDb();
    try {
        const a=createStore(db,'owner'); const events=Array.from({length:600},(_,i)=>event(i));
        await a.restore(events,[],1);
        const later=event(777);
        db.afterNextRead(async sql => {
            assert.match(sql,/SELECT h\.revision/);
            await a.append(later,601);
        });
        assert.deepEqual(await a.load(),{events,revision:601});
        assert.deepEqual(await a.load(),{events:[...events,later],revision:602});
    } finally { db.close(); }
});

test('D1-12 restore 20,000 events near 8m UTF-16 backup limit, chunked binds/atomic, exact readback', async () => {
    const db=createTestDb();
    try {
        const a=createStore(db,'owner');
        const events=Array.from({length:20000},(_,i)=>event(i,{dummy:'あ'.repeat(180)}));
        const pack={schema:2,exportedAt:'2027-01-01T00:00:00Z',events,originals:[]};
        const size=JSON.stringify(pack).length;
        assert.ok(size>7000000 && size<=8000000, 'fixture backup size: '+size);

        await a.restore(events,[],1);
        assert.deepEqual(await a.load(),{events,revision:20001});
        assert.equal(db.stats.batchCalls,1);
        assert.ok(db.stats.largestBatch>3, 'expected multiple SQL chunks');
        assert.ok(db.stats.maxBoundBytes<=1500000);
        assert.ok(db.stats.maxSqlBytes<100000 && db.stats.maxBinds<=100);
        assert.ok(db.stats.queries - db.stats.largestBatch <= 41, '20k typical events <= 41 reads');
    } finally { db.close(); }
});

test('D1-13 original with many multibyte parts, source and raw chunk readback', async () => {
    const db=createTestDb();
    try {
        const a=createStore(db,'owner');
        const large={hash:'d'.repeat(64),source:'架'.repeat(200000),parts:Array.from({length:20},(_,i)=>String(i).padEnd(200000,'空'))};
        await a.append(event(1,{hash:large.hash,originalId:large.hash},'import'),1,large);
        assert.deepEqual(await a.getOriginal(large.hash),large);
        assert.ok(db.stats.maxBoundBytes<2000000);
        assert.equal(db.stats.batchCalls,1);
    } finally { db.close(); }
});

test('D1-14 corruption/missing persisted part is rejected and does not return partial original', async () => {
    const db=createTestDb();
    try {
        const a=createStore(db,'owner');
        await a.append(importEvent(1),1,original);
        db.sqlite.prepare('DELETE FROM original_parts WHERE owner = ? AND hash = ? AND part_no = 1').run('owner',original.hash);
        await assert.rejects(a.getOriginal(original.hash));
        db.sqlite.prepare('DELETE FROM journal WHERE owner = ?').run('owner');
        await assert.rejects(a.load());
    } finally { db.close(); }
});

test('D1-15 adaptive page shrinks for large multibyte payloads', async () => {
    const db=createTestDb();
    try {
        const a=createStore(db,'owner');
        // A single maximal-size payload must shrink the safe per-page bound;
        // remaining events are small dummy records to keep test resource use low.
        const events=Array.from({length:600},(_,i)=>event(i, {dummy:i===0?'架'.repeat(44980):'空'}));
        await a.restore(events,[],1);
        const before=db.stats.queries;
        assert.deepEqual(await a.load(),{events,revision:601});
        assert.ok(db.stats.queries-before > 3,'large payload should shrink below 512 rows/page');
        assert.ok(db.stats.queries-before < 30);
    } finally { db.close(); }
});

test('D1-16 bulk originals exact requested owner/hash subset, empty/missing/duplicate rejected', async () => {
    const db=createTestDb();
    try {
        const a=createStore(db,'owner-A'), b=createStore(db,'owner-B');
        const other={hash:'c'.repeat(64),source:'架空別',parts:['空1','空2']};
        await a.restore([importEvent(1),event(2,{hash:other.hash,originalId:other.hash},'import')],[original,other],1);
        await b.append(importEvent(1),1,{...original,source:'架空B',parts:['架空B']});
        assert.deepEqual(await a.getOriginalsBulk([]),[]);
        assert.deepEqual(await a.getOriginalsBulk([other.hash]),[other]);
        assert.deepEqual(await a.getOriginalsBulk([other.hash,original.hash]),[other,original]);
        assert.deepEqual(await b.getOriginalsBulk([original.hash]),[{...original,source:'架空B',parts:['架空B']}]);
        await assert.rejects(b.getOriginalsBulk([original.hash,other.hash]));
        await assert.rejects(a.getOriginalsBulk([original.hash,original.hash]));
        await assert.rejects(a.getOriginalsBulk(['invalid']));
    } finally { db.close(); }
});

test('D1-17 bulk export storage boundary 20,000 distinct small originals, bounded calls and binds', async () => {
    const db=createTestDb();
    try {
        const a=createStore(db,'owner');
        const records=Array.from({length:20000},(_,i)=>({
            hash:i.toString(16).padStart(64,'0'),source:'架空',parts:['架空']
        }));
        const events=records.map((o,i)=>event(i,{hash:o.hash,originalId:o.hash},'import'));
        await a.restore(events,records,1);
        const before=db.stats.queries;
        assert.deepEqual(await a.load(),{events,revision:20001});
        assert.deepEqual(await a.getOriginalsBulk(records.map(o=>o.hash)),records);
        assert.ok(db.stats.queries-before <= 161, 'load <=41 plus bulk <=120 read calls');
        assert.ok(db.stats.maxBoundBytes <= 1500000);
    } finally { db.close(); }
});

test('D1-18 bulk size-based splitting and single original paged fallback', async () => {
    const db=createTestDb();
    try {
        const a=createStore(db,'owner');
        const records=Array.from({length:2},(_,i)=>({
            hash:(i+1).toString(16).repeat(64),source:'空'.repeat(200000),
            parts:Array.from({length:8},(_,j)=>String(j).padEnd(200000,'架'))
        }));
        const events=records.map((o,i)=>event(i,{hash:o.hash,originalId:o.hash},'import'));
        await a.restore(events,records,1);
        let before=db.stats.queries;
        assert.deepEqual(await a.getOriginalsBulk(records.map(o=>o.hash)),records);
        assert.ok(db.stats.queries-before > 3, 'oversize group should split');
        const large={hash:'c'.repeat(64),source:'空'.repeat(200000),parts:Array.from({length:20},(_,j)=>String(j).padEnd(200000,'架'))};
        await a.append(event(3,{hash:large.hash,originalId:large.hash},'import'),3,large);
        before=db.stats.queries;
        assert.deepEqual(await a.getOriginalsBulk([large.hash]),[large]);
        assert.ok(db.stats.queries-before >= 4, 'single oversize original uses paged path');
    } finally { db.close(); }
});

test('D1-19 bulk rejects corrupt same-count parts and definitely oversized raw backup preflight', async () => {
    const db=createTestDb();
    try {
        const a=createStore(db,'owner');
        await a.append(importEvent(1),1,original);
        db.sqlite.prepare('UPDATE original_parts SET part_no = 3 WHERE owner = ? AND hash = ? AND part_no = 1').run('owner',original.hash);
        await assert.rejects(a.getOriginalsBulk([original.hash]));
        const large={hash:'d'.repeat(64),source:'架'.repeat(200000),parts:Array.from({length:40},(_,j)=>String(j).padEnd(200000,'空'))};
        await a.append(event(2,{hash:large.hash,originalId:large.hash},'import'),2,large);
        const before=db.stats.queries;
        await assert.rejects(a.getOriginalsBulk([large.hash]));
        assert.equal(db.stats.queries-before,1,'preflight must not materialize definitely oversized backup');
    } finally { db.close(); }
});
