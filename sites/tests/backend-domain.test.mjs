import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createBackend } from '../server/backend.mjs';

const source = 'JAHISTC08,1\n5,20261212,1\n11,架空薬局\n51,架空病院\n201,1,架空薬A,3,錠,1,,1\n301,1,毎食後,7,日分,1,1,,1';
const request = (type, payload) => ({ id: 'r-' + randomUUID(), type, payload });
const manual = (extra = {}) => request('manual', { name:'架空薬A',unit:'錠',qty:'10',date:'2026-12-12',usage:'',pharmacy:'', ...extra });
const NOW = Date.parse('2026-12-31T15:00:00.000Z');
function env(ownerKey='dummy-owner', clock=()=>NOW) {
    const events = [], originals = new Map(), faults = {appendBefore:0, appendAfter:0, restoreBefore:0};
    const store = {
        async load() { return {events:structuredClone(events),revision:events.length+1}; },
        async getOriginal(hash) { return originals.has(hash) ? structuredClone(originals.get(hash)) : null; },
        async append(event, revision, original) {
            if (revision !== events.length+1) throw Object.assign(Error('conflict'),{code:'CONFLICT'});
            if (faults.appendBefore-- > 0) throw Error('private dummy DB detail');
            if(original && !originals.has(original.hash)) originals.set(original.hash,structuredClone(original));
            events.push(structuredClone(event));
            if (faults.appendAfter-- > 0) throw Error('private dummy DB detail');
            return true;
        },
        async restore(next, docs, revision) {
            if (events.length || revision !== 1) throw Object.assign(Error('conflict'),{code:'CONFLICT'});
            if (faults.restoreBefore-- > 0) throw Error('private dummy DB detail');
            for (const o of docs) originals.set(o.hash,structuredClone(o));
            events.push(...structuredClone(next));
            return true;
        }
    };
    const b=createBackend({store,ownerKey,clock});
    return {b,store,events,originals,faults,call:(m,...a)=>b.dispatch(m,a)};
}
test('allowed RPC only; no inherited method or dynamic properties', async()=>{
    const a=env();
    for(const m of ['constructor','__proto__','toString','setup','unknown']) await assert.rejects(a.call(m),/未対応/);
    await assert.rejects(a.b.dispatch('getData',{}),/未対応/);
    assert.equal((await a.call('getData')).today,'2027-01-01');
    assert.notEqual((await a.call('getData')).dbKey,(await env('different-owner').call('getData')).dbKey);
});
test('JAHIS preview and source archive canonical hash, duplicate prevention', async()=>{
    const a=env(); const p=await a.call('previewImport',['invalid',source]);
    assert.equal(p.errors.length,1); const d=p.documents[0];
    assert.equal(d.indices[0],1); assert.equal(d.visits[0].items[0].suggested,21);
    const r=request('import',{sources:[source],hash:d.hash,quantities:['12']});
    assert.equal((await a.call('mutate',r)).lots[0].balance,1200000);
    assert.equal(await a.call('getOriginal',d.hash),source);
    assert.equal((await a.call('previewImport',[source])).documents[0].duplicate,true);
    await assert.rejects(a.call('mutate',request('import',r.payload)),/取り込み済み/);
    assert.equal(a.events.length,1);assert.equal(a.originals.size,1);
});
test('JAHIS 911 missing part, bad hash and negative quantity do not write',async()=>{
    const a=env(),d=(await a.call('previewImport',[source])).documents[0];
    const part='JAHISTC08,1\n911,12345678901234,2,1\n5,20261212,1';
    assert.equal((await a.call('previewImport',[part])).pending.length,1);
    for (const p of [{sources:[part],hash:'x',quantities:[]},{sources:[source],hash:'bad',quantities:['1']},{sources:[source],hash:d.hash,quantities:[]},{sources:[source],hash:d.hash,quantities:['-1']}])
        await assert.rejects(a.call('mutate',request('import',p)),/\[REJECTED\]/);
    assert.equal(a.events.length,0);assert.equal(a.originals.size,0);
});
test('manual request cannot overwrite an import-derived lot ID; replay and backup preserved', async()=>{
    const a=env(), d=(await a.call('previewImport',[source])).documents[0];
    const r=request('import',{sources:[source],hash:d.hash,quantities:['12']});
    const before=await a.call('mutate',r);
    assert.equal(before.lots[0].balance,1200000);
    const backup=await a.call('exportBackup');
    await assert.rejects(a.call('mutate',{...manual({name:'架空薬B',qty:'1'}),id:before.lots[0].id}),/\[REJECTED\].*薬剤IDが重複しています/);
    assert.deepEqual(await a.call('getData'),before);
    assert.deepEqual(await a.call('mutate',r),before);
    assert.equal(a.events.length,1);assert.equal(a.originals.size,1);
    assert.equal(await a.call('exportBackup'),backup);
    assert.deepEqual((await env().call('restoreBackup',backup,'空の台帳に復元')).lots,before.lots);
});
test('import-derived lot ID cannot overwrite a manual lot; original and journal untouched', async()=>{
    const a=env(), d=(await a.call('previewImport',[source])).documents[0];
    const r=request('import',{sources:[source],hash:d.hash,quantities:['12']});
    const m={...manual({name:'架空薬B',qty:'7'}),id:r.id+'-0'};
    const before=await a.call('mutate',m), backup=await a.call('exportBackup');
    await assert.rejects(a.call('mutate',r),/\[REJECTED\].*薬剤IDが重複しています/);
    assert.deepEqual(await a.call('getData'),before);
    assert.deepEqual(await a.call('mutate',m),before);
    assert.equal(a.events.length,1);assert.equal(a.originals.size,0);
    assert.equal(await a.call('exportBackup'),backup);
    assert.deepEqual((await env().call('restoreBackup',backup,'空の台帳に復元')).lots,before.lots);
});
test('manual/take/partial undo, original format, exact balances restored',async()=>{
    const a=env(), id=(await a.call('mutate',manual())).lots[0].id;
    const r=request('take',{at:'2020-01-01T00:00:00Z',items:[{lotId:id,status:'taken',qty:'1'},{lotId:id,status:'taken',qty:'2'}]});
    assert.equal((await a.call('mutate',r)).lots[0].balance,700000);
    assert.equal((await a.call('mutate',r)).lots[0].balance,700000);
    assert.equal((await a.call('mutate',request('undo',{target:r.id,indices:[0]}))).lots[0].balance,800000);
    const raw=await a.call('exportBackup'),b=env();
    assert.equal((await b.call('restoreBackup',raw,'空の台帳に復元')).lots[0].balance,800000);
    assert.deepEqual(JSON.parse(await b.call('exportBackup')).events,JSON.parse(raw).events);
    await assert.rejects(b.call('restoreBackup',raw,'空の台帳に復元'),/既存台帳/);
});
test('cancellation and reimport preserves immutable original; reuse integrity check',async()=>{
    const a=env(),d=(await a.call('previewImport',[source])).documents[0],p={sources:[source],hash:d.hash,quantities:['12']};
    await a.call('mutate',request('import',p));await a.call('mutate',request('cancelImport',{hash:d.hash}));
    assert.equal((await a.call('getBook')).length,0);
    assert.equal((await a.call('previewImport',[source])).documents[0].duplicate,false);
    const b=env();await b.call('restoreBackup',await a.call('exportBackup'),'空の台帳に復元');
    assert.equal((await b.call('getData')).lots.length,0);
    assert.equal((await a.call('mutate',request('import',{...p,quantities:['10']}))).lots[0].balance,1000000);
    assert.equal(a.originals.size,1);
    assert.equal(await a.call('getOriginal',d.hash),source);
    a.originals.get(d.hash).parts=['bad'];
    await assert.rejects(a.call('getOriginal',d.hash));
    await assert.rejects(a.call('exportBackup'));
    await a.call('mutate',request('cancelImport',{hash:d.hash}));
    await assert.rejects(a.call('mutate',request('import',p)));
});
test('operationStatus requires same content/hash, same id cannot be reused',async()=>{
    const a=env(),r=manual();await a.call('mutate',r);await a.call('mutate',r);
    const digest=createHash('sha256').update(JSON.stringify([r.type,r.payload])).digest('hex');
    assert.equal((await a.call('operationStatus',r.id,digest)).committed,true);
    assert.equal((await a.call('operationStatus',r.id,r)).committed,true);
    assert.equal((await a.call('operationStatus',r.id,{...r,payload:{...r.payload,qty:'11'}})).committed,false);
    assert.equal((await a.call('operationStatus',r.id)).committed,false);
    await assert.rejects(a.call('mutate',{...r,payload:{...r.payload,qty:'11'}}),/操作IDの再利用/);
    assert.equal(a.events.length,1);
});
test('concurrent duplicate and inventory conflict, no lost update',async()=>{
    const a=env(),r=manual(); const pair=await Promise.all([a.call('mutate',r),a.call('mutate',r)]);
    assert.equal(a.events.length,1); assert.ok(pair.every(v=>v.lots.length===1));
    const id=pair[0].lots[0].id, take=()=>request('take',{at:'2020-01-01T00:00:00Z',items:[{lotId:id,status:'taken',qty:'6'}]});
    const race=await Promise.allSettled([a.call('mutate',take()),a.call('mutate',take())]);
    assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
    assert.equal((await a.call('getData')).lots[0].balance,400000);assert.equal(a.events.length,2);
});
test('stale adjustment rejected; count baseline blocks pre-count usage; idempotent success',async()=>{
    const a=env(),id=(await a.call('mutate',manual())).lots[0].id,revision=(await a.call('getData')).revision;
    const old=request('adjust',{lotId:id,actual:'10',reason:'架空棚卸し',expectedRevision:revision});
    await a.call('mutate',request('take',{at:'2020-01-01T00:00:00Z',items:[{lotId:id,status:'taken',qty:'2'}]}));
    await assert.rejects(a.call('mutate',old),/台帳が更新/);
    const adj=request('adjust',{lotId:id,actual:'8',reason:'架空棚卸し',expectedRevision:(await a.call('getData')).revision});
    const v=await a.call('mutate',adj), count=v.lots[0].basisAt;
    await a.call('mutate',adj); assert.equal(a.events.length,3);
    await assert.rejects(a.call('mutate',request('take',{at:'2026-12-31T14:59:59Z',items:[{lotId:id,status:'taken',qty:'1'}]})),/基準日時/);
    assert.equal((await a.call('mutate',request('take',{at:count,items:[{lotId:id,status:'taken',qty:'2'}]}))).lots[0].balance,600000);
});
test('stale schedule cannot stop an unseen replacement; current revision and replay succeed',async()=>{
    const a=env(), first=(await a.call('mutate',manual())).lots[0].id;
    const secondReq=manual();await a.call('mutate',secondReq);
    const sc=(lotId,time,extra={})=>request('schedule',{lotId,schedule:{mode:'daily',start:'2027-01-01',slots:[{time,qty:'1'}]},...extra});
    // Older client uses no expectedRevision.
    await a.call('mutate',sc(first,'08:00'));
    const staleRev=(await a.call('getData')).revision;
    const stale=sc(secondReq.id,'09:00',{replaceOthers:true,expectedRevision:staleRev});
    // Another tab registers a new lot and changes the active schedule.
    const thirdReq=manual();await a.call('mutate',thirdReq);
    const before=await a.call('mutate',sc(thirdReq.id,'12:00',{replaceOthers:true}));
    const backup=await a.call('exportBackup');
    await assert.rejects(a.call('mutate',stale),/\[REJECTED\].*台帳が更新/);
    assert.deepEqual(await a.call('getData'),before);
    assert.equal(await a.call('exportBackup'),backup);
    const fresh=sc(secondReq.id,'09:00',{replaceOthers:true,expectedRevision:before.revision});
    const after=await a.call('mutate',fresh);
    assert.equal(after.lots.find(l=>l.id===thirdReq.id).schedule.mode,'off');
    assert.equal(after.lots.find(l=>l.id===secondReq.id).schedule.slots[0].time,'09:00');
    assert.deepEqual(await a.call('mutate',fresh),after); // replay checks ID/hash before revision
});
test('stale cancelImport after cancel and reimport is rejected; fresh cancel and replay succeed',async()=>{
    const a=env(), d=(await a.call('previewImport',[source])).documents[0];
    const p={sources:[source],hash:d.hash,quantities:['12']};
    const first=await a.call('mutate',request('import',p));
    const stale=request('cancelImport',{hash:d.hash,expectedRevision:first.revision});
    await a.call('mutate',request('cancelImport',{hash:d.hash})); // older client
    const before=await a.call('mutate',request('import',{...p,quantities:['9']}));
    assert.equal(before.lots[0].balance,900000);
    const backup=await a.call('exportBackup');
    await assert.rejects(a.call('mutate',stale),/\[REJECTED\].*台帳が更新/);
    assert.deepEqual(await a.call('getData'),before);
    assert.equal(await a.call('exportBackup'),backup);
    const fresh=request('cancelImport',{hash:d.hash,expectedRevision:before.revision});
    const after=await a.call('mutate',fresh);
    assert.equal(after.lots.length,0);
    assert.deepEqual(await a.call('mutate',fresh),after);
});
test('revision-protected schedule rejects a concurrent CAS miss instead of replaying stale input',async()=>{
    const a=env(),before=await a.call('mutate',manual());
    const append=a.store.append;let injected=false;
    a.store.append=async(event,revision,original)=>{
        if (event.type==='schedule'&&!injected) {
            injected=true;
            await a.call('mutate',manual({name:'架空薬B'}));
        }
        return append(event,revision,original);
    };
    const r=request('schedule',{lotId:before.lots[0].id,expectedRevision:before.revision,
        schedule:{mode:'daily',start:'2027-01-01',slots:[{time:'08:00',qty:'1'}]}});
    await assert.rejects(a.call('mutate',r),/\[REJECTED\].*台帳が更新/);
    assert.equal(a.events.length,2);
    assert.ok((await a.call('getData')).lots.every(l=>l.schedule.mode==='off'));
    assert.equal((await a.call('operationStatus',r.id,r)).exists,false);
});
test('multiple lot allocation, undo and backup reconstruction',async()=>{
    const a=env(),id=(await a.call('mutate',manual())).lots[0].id, other=(await a.call('mutate',manual())).lots.find(l=>l.id!==id).id;
    const r=request('take',{at:'2020-01-01T00:00:00Z',items:[{lotId:id,status:'taken',qty:'3',allocations:[{lotId:id,qty:'1'},{lotId:other,qty:'2'}]}]});
    await a.call('mutate',r);const b=env(); const v=await b.call('restoreBackup',await a.call('exportBackup'),'空の台帳に復元');
    assert.equal(v.lots.find(l=>l.id===id).balance,900000);assert.equal(v.lots.find(l=>l.id===other).balance,800000);
    assert.ok((await b.call('mutate',request('undo',{target:r.id}))).lots.every(l=>l.balance===1000000));
});
test('restore malformed events and originals rejected before any write',async()=>{
    const a=env(),id=(await a.call('mutate',manual())).lots[0].id;
    await a.call('mutate',request('schedule',{lotId:id,schedule:{mode:'daily',start:'2027-01-01',slots:[{time:'08:00',qty:'2'}]}}));
    await a.call('mutate',request('take',{at:'2026-12-31T15:00:00Z',items:[{lotId:id,status:'taken',qty:'2',slot:id+'|2027-01-01|08:00'}]}));
    const raw=await a.call('exportBackup');
    for(const corrupt of [b=>b.events[2].payload.items[0].qty=-2,b=>b.events[2].payload.items[0].qty=0,b=>b.events[2].payload.items[0].status='unknown',b=>b.events[2].payload.items[0].qty=1100000,b=>b.events[2].payload.items[0].allocations=[{lotId:id,qty:100000}],b=>b.events.push({...b.events[2],id:request('x',{}).id}),b=>b.events[1].payload.schedule.slots[0].qty=-1,b=>b.events[1].payload.stopLots=['absent'],b=>b.events[0].payload.lot.id='forged',b=>b.events[2].at='2099-01-01T00:00:00.000Z',b=>b.events[2].payload.items[0].void=true]){
        const b=JSON.parse(raw),target=env();corrupt(b);await assert.rejects(target.call('restoreBackup',JSON.stringify(b),'空の台帳に復元'));
        assert.equal(target.events.length,0);assert.equal(target.originals.size,0);
    }
    const d=(await a.call('previewImport',[source])).documents[0];await a.call('mutate',request('import',{sources:[source],hash:d.hash,quantities:['12']}));
    const withOrig=await a.call('exportBackup');
    for(const corrupt of [b=>b.events.at(-1).payload.lots[0].name='偽造',b=>b.originals[0].parts=['invalid'],b=>b.events.at(-1).payload.lots[0].initial=-1]){
        const b=JSON.parse(withOrig),target=env();corrupt(b);await assert.rejects(target.call('restoreBackup',JSON.stringify(b),'空の台帳に復元'));
        assert.equal(target.events.length,0);assert.equal(target.originals.size,0);
    }
});
test('storage failures preserve unknown commit state and hide private errors',async()=>{
    const a=env(),r=manual();a.faults.appendBefore=1;
    await assert.rejects(a.call('mutate',r),e=>!e.message.includes('[REJECTED]')&&!e.message.includes('private dummy'));
    assert.equal((await a.call('operationStatus',r.id,r)).exists,false);
    a.faults.appendAfter=1;
    await assert.rejects(a.call('mutate',r),e=>!e.message.includes('[REJECTED]')&&!e.message.includes('private dummy'));
    assert.equal((await a.call('operationStatus',r.id,r)).committed,true);
    await a.call('mutate',r);assert.equal(a.events.length,1);
});
test('history paginates 50, Japanese day boundaries and rebuild read-only',async()=>{
    const a=env(),id=(await a.call('mutate',manual())).lots[0].id;
    for(let i=0;i<51;i++) await a.call('mutate',request('take',{at:'2020-01-01T00:00:00Z',items:[{lotId:id,status:'taken',qty:'0.1'}]}));
    assert.equal((await a.call('getData')).logs.length,0);
    assert.equal((await a.call('getHistory',{offset:0})).rows.length,50);
    assert.equal((await a.call('getHistory',{offset:50})).rows.length,1);
    assert.equal((await a.call('getHistory',{day:'2020-01-02'})).total,0);
    assert.equal((await a.call('rebuildData')).revision,52+1);
    assert.equal(a.events.length,52);
});
test('backup limits and legacy GAS original ID remapping',async()=>{
    const a=env(),d=(await a.call('previewImport',[source])).documents[0];await a.call('mutate',request('import',{sources:[source],hash:d.hash,quantities:['12']}));
    const b=JSON.parse(await a.call('exportBackup'));b.schema=1;b.events[0].payload.originalId='legacy-drive-id';
    const target=env();assert.equal((await target.call('restoreBackup',JSON.stringify(b),'空の台帳に復元')).lots[0].balance,1200000);
    assert.equal(target.events[0].payload.originalId,d.hash);
    await assert.rejects(env().call('restoreBackup','x'.repeat(8000001),'空の台帳に復元'),/上限/);
});
test('bulk original export preserves fallback bytes and rejects malformed bulk results', async()=>{
    const a=env();
    for(const n of ['架空薬A','架空薬B','架空薬C']) {
        const csv=source.replace('架空薬A',n);
        const d=(await a.call('previewImport',[csv])).documents[0];
        await a.call('mutate',request('import',{sources:[csv],hash:d.hash,quantities:['12']}));
    }
    const baseline=await a.call('exportBackup'), getOne=a.store.getOriginal;
    const good=async(hashes)=>hashes.map(h=>structuredClone(a.originals.get(h))).reverse();
    let bulkCalls=0, singularCalls=0;
    a.store.getOriginal=async(h)=>{singularCalls++;return getOne(h);};
    a.store.getOriginalsBulk=async(hashes)=>{bulkCalls++;return good(hashes);};
    assert.equal(await a.call('exportBackup'),baseline);
    assert.equal(bulkCalls,1);assert.equal(singularCalls,0);
    const badResults=[
        async(h)=> (await good(h)).slice(1),
        async(h)=> { const x=await good(h); x[0]=x[1];return x; },
        async(h)=> { const x=await good(h); x[0].hash='0'.repeat(64);return x; },
        async(h)=> { const x=await good(h); x[0].source='bad';return x; },
        async(h)=> { const x=await good(h); x[0].parts=['bad'];return x; },
        async(h)=> { const x=await good(h); x.push(x[0]);return x; },
        async()=>{throw Error('private dummy DB detail');}
    ];
    for(const bad of badResults) {
        a.store.getOriginalsBulk=bad;
        await assert.rejects(a.call('exportBackup'),e=>!e.message.includes('private dummy'));
    }
    assert.equal(singularCalls,0);
    assert.equal(a.events.length,3);assert.equal(a.originals.size,3);
});
