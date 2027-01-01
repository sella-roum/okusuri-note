/**
 * Sites HTTP contract, exercised through the actual built Worker with a local
 * D1-shaped SQLite adapter. All records are synthetic. Managed hosting identity
 * headers are simulated here, never claims about a live login or device.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createTestDb } from './store-test-d1.mjs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const workerPath = process.env.OKUSURI_TEST_WORKER
    ? pathToFileURL(resolve(process.env.OKUSURI_TEST_WORKER))
    : new URL('../dist/server/index.js', import.meta.url);
const { default: worker } = await import(workerPath);
assert.equal(typeof worker.fetch, 'function');

const origin = 'https://okusuri-test.example';
const ownerEmail = 'owner@example.com';
const ownerId = 'synthetic-owner-a';
const source = [
    'JAHISTC08,1',
    '5,20261212,1',
    '11,架空薬局',
    '51,架空病院',
    '201,1,架空薬A,3,錠,1,,1',
    '301,1,毎食後,7,日分,1,1,,1'
].join('\n');
const request = (type, payload) => ({ id: 'r-' + randomUUID(), type, payload });
const instant = () => new Date(Date.now() - 120000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const manual = (today, name = '架空薬A', qty = '10') =>
    request('manual', { name, unit: '錠', qty, date: today, usage: '', pharmacy: '' });
const PUBLIC = [
    'getData','operationStatus','getBook','getHistory','previewImport',
    'mutate','getOriginal','exportBackup','restoreBackup','rebuildData'
];

function newEnv(t, db = createTestDb(), allowlist = ownerEmail) {
    t.after(() => db.close());
    return { DB: db, ALLOWED_EMAILS: allowlist };
}
function req(method, args = [], { email = ownerEmail, id = ownerId, extra = {}, envelope } = {}) {
    const headers = { 'Content-Type':'application/json', 'Origin':origin,
        'Accept':'application/json', ...extra };
    if (email != null) headers['oai-authenticated-user-email'] = email;
    if (id != null) headers['oai-authenticated-user-id'] = id;
    return new Request(origin + '/api/rpc', {method:'POST', headers,
        body:JSON.stringify(envelope ?? {method,args})});
}
const send = (env, method, args = [], options) => worker.fetch(req(method,args,options),env);
async function rpc(env, method, args = [], options) {
    const res = await send(env,method,args,options);
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.ok,true);
    assert.ok(Object.hasOwn(body,'result'));
    return body.result;
}
async function reject(env, method, args = [], options, pattern) {
    const res = await send(env,method,args,options);
    assert.ok(res.status >= 400 && res.status < 500, `expected client rejection, got ${res.status}`);
    const raw = await res.text();
    if (pattern) assert.match(raw,pattern);
}
async function denied(env, method, args = [], options) {
    const res = await send(env,method,args,options);
    assert.ok([401,403].includes(res.status), `denied ${method} response ${res.status}`);
    assert.ok(!(await res.text()).includes('架空薬'));
}
const snapshot = async env => JSON.parse(await rpc(env,'exportBackup'));
const eventSnapshot = async env => {
    const b = await snapshot(env);
    return JSON.stringify({events:b.events,originals:b.originals});
};

test('ACCESS-01/03: every RPC rejects missing/unapproved identity and bad allowlist before DB access', async () => {
    let touched = 0;
    const env = { ALLOWED_EMAILS: ownerEmail, get DB(){touched++;throw Error('db touched')} };
    for (const method of PUBLIC) {
        for (const options of [{email:null,id:null},{email:null},{id:null},{email:'other@example.com'},
            {email:'owner@example.com.evil.test'}, {email:'owner+alias@example.com'}])
            await denied(env,method,[],options);
    }
    for (const invalid of [undefined,'',' ','not-an-email','owner@example.com,','*@example.com']) {
        env.ALLOWED_EMAILS = invalid;
        for (const method of PUBLIC) await denied(env,method);
    }
    assert.equal(touched,0);
});

test('ACCESS-02/04: exact normalized allowlist, revocation, populated ledger denial and recovery', async t => {
    const env = newEnv(t,undefined,' OWNER@example.com , second@example.com ');
    const state = await rpc(env,'getData',[],{email:'OWNER@EXAMPLE.COM'});
    const entry = manual(state.today);
    await rpc(env,'mutate',[entry],{email:'OWNER@EXAMPLE.COM'});
    const before = await eventSnapshot(env);
    const blocked = { ...manual(state.today,'架空薬B'), owner:ownerId };
    const direct = {
        getData:[], operationStatus:[entry.id,entry], getBook:[], getHistory:[{offset:0}],
        previewImport:[[source]], mutate:[blocked], getOriginal:['0'.repeat(64)],
        exportBackup:[], rebuildData:[], restoreBackup:[await rpc(env,'exportBackup'),'空の台帳に復元']
    };
    env.ALLOWED_EMAILS = 'second@example.com';
    for (const method of PUBLIC) await denied(env,method,direct[method]);
    assert.equal((await rpc(env,'getData',[],{email:'SECOND@EXAMPLE.COM',id:'synthetic-b'})).lots.length,0);
    env.ALLOWED_EMAILS = ownerEmail;
    assert.equal(await eventSnapshot(env),before);
    assert.equal((await rpc(env,'mutate',[blocked])).lots.length,2);
});

test('owner isolation: allowed second identity cannot read first owner lot, source, journal or backup', async t => {
    const env = newEnv(t,undefined,'owner@example.com,other@example.com');
    const d=(await rpc(env,'previewImport',[[source]])).documents[0];
    await rpc(env,'mutate',[request('import',{sources:[source],hash:d.hash,quantities:['12']})]);
    const other={email:'other@example.com',id:'synthetic-owner-b'};
    assert.equal((await rpc(env,'getData',[],other)).lots.length,0);
    assert.equal((await rpc(env,'getBook',[],other)).length,0);
    assert.equal((await rpc(env,'getHistory',[{offset:0}],other)).total,0);
    assert.equal(JSON.parse(await rpc(env,'exportBackup',[],other)).events.length,0);
    await reject(env,'getOriginal',[d.hash],other);
    const r=request('take',{at:instant(),items:[{lotId:(await rpc(env,'getData')).lots[0].id,status:'taken',qty:'1'}]});
    await reject(env,'mutate',[r],other);
    // RPC must not trust a user-supplied identity inside the request body.
    const res=await send(env,'getData',[],{...other,envelope:{method:'getData',args:[],owner:ownerId,userId:ownerId}});
    if (res.status===200) assert.equal((await res.json()).result.lots.length,0);
    else assert.ok(res.status>=400&&res.status<500);
    assert.equal((await rpc(env,'getData')).lots[0].balance,1200000);
});

test('HTTP boundary rejects unlisted method/prototype, malformed envelope, GET and cross-origin POST; no-store', async t => {
    const env=newEnv(t);
    for (const method of ['__proto__','constructor','toString','setup','append','load','read_'])
        await reject(env,method);
    for (const envelope of [[],{}, {method:'getData',args:'bad'}, {method:'getData',args:[1,2,3]}])
        await reject(env,undefined,[],{envelope});
    const res=await worker.fetch(new Request(origin+'/api/rpc',{method:'GET',headers:{
        'oai-authenticated-user-id':ownerId,'oai-authenticated-user-email':ownerEmail
    }}),env);
    assert.ok(res.status>=400);
    const badOrigin=await send(env,'getData',[],{extra:{Origin:'https://another.example'}});
    assert.ok(badOrigin.status>=400, 'cross-origin API POST must fail');
    const badJSON=await worker.fetch(new Request(origin+'/api/rpc',{method:'POST',
        headers:{'Content-Type':'application/json',Origin:origin,'oai-authenticated-user-id':ownerId,
            'oai-authenticated-user-email':ownerEmail},body:'{"bad":'}),env);
    assert.ok(badJSON.status>=400 && badJSON.status<500);
    const wrongCT=await send(env,'getData',[],{extra:{'Content-Type':'text/plain'}});
    assert.ok(wrongCT.status>=400 && wrongCT.status<500);
    const good=await send(env,'getData');
    assert.match(good.headers.get('cache-control')??'',/no-store/i);
    assert.equal(good.headers.get('access-control-allow-origin'),null);
    assert.equal((await snapshot(env)).events.length,0);
});

test('import/preview: valid+invalid isolation, 911 pending and reversed order, duplicates, exact stock confirmation and original', async t => {
    const env=newEnv(t);
    const mix=await rpc(env,'previewImport',[['invalid',source]]);
    assert.equal(mix.errors.length,1);
    assert.equal(mix.documents.length,1);
    assert.equal(mix.documents[0].indices[0],1);
    const lines=source.split('\n');
    const p1='JAHISTC08,1\n911,12345678901234,2,1\n'+lines.slice(1,4).join('\n');
    const p2='JAHISTC08,1\n911,12345678901234,2,2\n'+lines.slice(4).join('\n');
    const incomplete=await rpc(env,'previewImport',[[p1]]);
    assert.equal(incomplete.pending.length,1);
    await reject(env,'mutate',[request('import',{sources:[p1],hash:'bad',quantities:[]})]);
    assert.equal((await snapshot(env)).events.length,0);
    const valid=await rpc(env,'previewImport',[[p2,p1,p1]]);
    assert.equal(valid.pending.length,0);
    assert.equal(valid.documents.length,1);
    const doc=valid.documents[0];
    assert.equal(doc.visits[0].items[0].suggested,21);
    for(const [hash,quantities] of [['bad',['1']],[doc.hash,[]],[doc.hash,['-1']]])
        await reject(env,'mutate',[request('import',{sources:[p2,p1],hash,quantities})]);
    assert.equal((await snapshot(env)).events.length,0);
    const entry=request('import',{sources:[p2,p1],hash:doc.hash,quantities:['12']});
    const result=await rpc(env,'mutate',[entry]);
    assert.equal(result.lots[0].balance,1200000);
    assert.equal(await rpc(env,'getOriginal',[doc.hash]),source);
    assert.equal((await rpc(env,'getBook')).length,1);
    assert.equal((await rpc(env,'previewImport',[[source]])).documents[0].duplicate,true);
    await reject(env,'mutate',[request('import',entry.payload)]);
    assert.equal((await snapshot(env)).events.length,1);
    await rpc(env,'mutate',[request('cancelImport',{hash:doc.hash})]);
    assert.equal((await rpc(env,'getData')).lots.length,0);
    assert.equal((await rpc(env,'getBook')).length,0);
    assert.equal((await rpc(env,'previewImport',[[source]])).documents[0].duplicate,false);
    assert.equal((await rpc(env,'mutate',[request('import',{sources:[source],hash:doc.hash,quantities:['10']})])).lots[0].balance,1000000);
});

test('INV-04/10: idempotent retry, same-ID changed payload rejected, matching hash and no false committed status', async t => {
    const env=newEnv(t);
    const today=(await rpc(env,'getData')).today;
    const entry=manual(today);
    await rpc(env,'mutate',[entry]);
    await rpc(env,'mutate',[entry]);
    await reject(env,'mutate',[{...entry,payload:{...entry.payload,qty:'11'}}]);
    assert.equal((await snapshot(env)).events.length,1);
    const digest=createHash('sha256').update(JSON.stringify([entry.type,entry.payload])).digest('hex');
    assert.equal((await rpc(env,'operationStatus',[entry.id,entry])).committed,true);
    assert.equal((await rpc(env,'operationStatus',[entry.id,digest])).committed,true);
    assert.equal((await rpc(env,'operationStatus',[entry.id,{...entry,payload:{...entry.payload,qty:'11'}}])).committed,false);
    const unmatched=await rpc(env,'operationStatus',[entry.id]);
    assert.equal(unmatched.exists,true);
    assert.equal(unmatched.committed,false);
    assert.equal((await rpc(env,'operationStatus',['r-not-found-12345678',digest])).exists,false);
});

test('manual, schedule, quantity limits, actual timestamp, partial cancellation, history, stale count revision', async t => {
    const env=newEnv(t);
    const today=(await rpc(env,'getData')).today;
    const req=manual(today),v=await rpc(env,'mutate',[req]),id=v.lots[0].id;
    assert.equal(v.lots[0].balance,1000000);
    const at=instant();
    await rpc(env,'mutate',[request('schedule',{lotId:id,schedule:{
        mode:'daily',start:today,slots:[{time:'08:00',qty:'2'}]}})]);
    // PRN and actual quantity remain explicit, not coerced by schedule.
    const take=request('take',{at,items:[{lotId:id,status:'taken',qty:'1'},{lotId:id,status:'taken',qty:'2'}]});
    assert.equal((await rpc(env,'mutate',[take])).lots[0].balance,700000);
    const undo=request('undo',{target:take.id,indices:[0]});
    assert.equal((await rpc(env,'mutate',[undo])).lots[0].balance,800000);
    await reject(env,'mutate',[request('take',{at,items:[{lotId:id,status:'taken',qty:'99'}]})]);
    const oldRevision=(await rpc(env,'getData')).revision;
    const stale=request('adjust',{lotId:id,actual:'9',reason:'架空棚卸し',expectedRevision:oldRevision});
    await rpc(env,'mutate',[request('take',{at,items:[{lotId:id,status:'taken',qty:'1'}]})]);
    await reject(env,'mutate',[stale],undefined,/台帳が更新/);
    const fresh=request('adjust',{lotId:id,actual:'7',reason:'架空棚卸し',expectedRevision:(await rpc(env,'getData')).revision});
    const counted=await rpc(env,'mutate',[fresh]);
    assert.equal(counted.lots[0].balance,700000);
    assert.equal((await rpc(env,'mutate',[fresh])).revision,counted.revision);
    await reject(env,'mutate',[request('adjust',{lotId:id,actual:'-1',reason:'架空',expectedRevision:counted.revision})]);
    const history=await rpc(env,'getHistory',[{offset:0}]);
    assert.ok(history.rows.length>=3);
    assert.ok(history.rows.some(r=>r.kind==='adjust'));
    const before=await eventSnapshot(env);
    assert.equal((await rpc(env,'rebuildData')).lots[0].balance,700000);
    assert.equal(await eventSnapshot(env),before);
});

test('backup/restore: schema 2 and legacy schema 1, exact records, originals, no overwrite and tampered event rejection', async t => {
    const src=newEnv(t), today=(await rpc(src,'getData')).today;
    const d=(await rpc(src,'previewImport',[[source]])).documents[0];
    await rpc(src,'mutate',[request('import',{sources:[source],hash:d.hash,quantities:['12']})]);
    const a=await rpc(src,'mutate',[manual(today,'架空薬B')]);
    const id=a.lots.find(x=>x.name==='架空薬B').id;
    await rpc(src,'mutate',[request('schedule',{lotId:id,schedule:{mode:'daily',start:today,slots:[{time:'08:00',qty:'2'}]}})]);
    const at=new Date().toISOString().slice(0,19)+'Z';
    const take=request('take',{at,items:[{lotId:id,status:'taken',qty:'2',slot:id+'|'+today+'|08:00'}]});
    await rpc(src,'mutate',[take]);
    const raw=await rpc(src,'exportBackup'), parsed=JSON.parse(raw);
    assert.equal(parsed.schema,2);
    assert.equal(parsed.originals.length,1);
    const restored=newEnv(t);
    await reject(restored,'restoreBackup',[raw,'誤った確認']);
    assert.equal((await snapshot(restored)).events.length,0);
    await rpc(restored,'restoreBackup',[raw,'空の台帳に復元']);
    assert.equal(await rpc(restored,'getOriginal',[d.hash]),source);
    assert.equal((await rpc(restored,'getData')).lots.find(x=>x.id===id).balance,800000);
    assert.equal(await eventSnapshot(restored),await eventSnapshot(src));
    await reject(restored,'restoreBackup',[raw,'空の台帳に復元']);
    const legacy=newEnv(t);
    await rpc(legacy,'restoreBackup',[JSON.stringify({...parsed,schema:1}),'空の台帳に復元']);
    assert.equal((await rpc(legacy,'getData')).lots.find(x=>x.id===id).balance,800000);
    for (const corrupt of [
        b=>{b.events[3].payload.items[0].qty=-1},
        b=>{b.events[3].payload.items[0].status='unknown'},
        b=>{b.events[3].payload.items[0].qty=999999999},
        b=>{b.events[3].payload.items[0].void=true},
        b=>{b.events[0].payload.lots[0].name='別薬'},
        b=>{b.originals[0].parts=['invalid']},
        b=>{b.events.push({...b.events[3],id:request('x',{}).id})},
        b=>{b.events[3].at='2099-01-01T00:00:00.000Z'}
    ]) {
        const target=newEnv(t), b=structuredClone(parsed); corrupt(b);
        await reject(target,'restoreBackup',[JSON.stringify(b),'空の台帳に復元']);
        const empty=await snapshot(target);
        assert.equal(empty.events.length,0);assert.equal(empty.originals.length,0);
    }
});

test('atomic competing requests: only one exact-stock consumption; same request concurrent retry once', async t => {
    const env=newEnv(t),today=(await rpc(env,'getData')).today;
    const m=manual(today,'架空薬A','1');
    const a=await Promise.all([send(env,'mutate',[m]),send(env,'mutate',[m])]);
    assert.equal(a.every(x=>x.status===200),true);
    const state=await rpc(env,'getData'),id=state.lots[0].id;
    assert.equal(state.lots.length,1);
    const at=instant(),p={at,items:[{lotId:id,status:'taken',qty:'1'}]};
    const pair=await Promise.all([send(env,'mutate',[request('take',p)]),send(env,'mutate',[request('take',p)])]);
    assert.equal(pair.filter(x=>x.status===200).length,1);
    assert.equal(pair.filter(x=>x.status>=400).length,1);
    assert.equal((await rpc(env,'getData')).lots[0].balance,0);
    assert.equal((await snapshot(env)).events.length,2);
});

test('XSS payload is data only on API; security headers on authorized page; no secret in authorized HTML/response', async t => {
    const env=newEnv(t),today=(await rpc(env,'getData')).today;
    const name='<img src=x onerror=alert(1)>安全な架空名';
    await rpc(env,'mutate',[manual(today,name)]);
    assert.equal((await rpc(env,'getData')).lots[0].name,name);
    const resp=await worker.fetch(new Request(origin+'/',{headers:{
        'oai-authenticated-user-id':ownerId,'oai-authenticated-user-email':ownerEmail
    }}),env);
    assert.equal(resp.status,200);
    const html=await resp.text();
    assert.ok(html.includes('お薬手帳'));
    assert.ok(!html.includes(name));
    assert.ok(!html.includes(ownerEmail));
    assert.match(resp.headers.get('content-security-policy')??'',/script-src/);
    assert.match(resp.headers.get('permissions-policy')??'',/camera/);
    // Browser DOM XSS execution is a separate browser test; this is server contract only.
});

test('FAULT-01: atomic source+event rollback on injected D1 statement failure; response-loss recovery and retry', async t => {
    const env=newEnv(t);
    const d=(await rpc(env,'previewImport',[[source]])).documents[0];
    const entry=request('import',{sources:[source],hash:d.hash,quantities:['12']});
    // Fail during transaction, after guard/head writes; neither source nor event may persist.
    env.DB.failNextBatchAt(2);
    const failed=await send(env,'mutate',[entry]);
    assert.ok(failed.status>=400);assert.equal((await snapshot(env)).events.length,0);
    await reject(env,'getOriginal',[d.hash]);
    assert.equal((await rpc(env,'operationStatus',[entry.id,entry])).committed,false);
    // Database commit completed but the adapter cannot deliver the result.
    env.DB.loseNextBatchResponse();
    const lost=await send(env,'mutate',[entry]);
    assert.ok(lost.status>=400);
    assert.equal((await rpc(env,'operationStatus',[entry.id,entry])).committed,true);
    assert.equal((await rpc(env,'mutate',[entry])).lots[0].balance,1200000);
    assert.equal((await snapshot(env)).events.length,1);
    assert.equal((await snapshot(env)).originals.length,1);
    assert.equal(await rpc(env,'getOriginal',[d.hash]),source);
});

test('FAULT-03: empty-ledger backup restore failure rolls back both source and events; exact retry succeeds',async t=>{
    const src=newEnv(t), dest=newEnv(t);
    for(const raw of [source,source.replace('架空薬A','架空薬B')]){
        const d=(await rpc(src,'previewImport',[[raw]])).documents[0];
        await rpc(src,'mutate',[request('import',{sources:[raw],hash:d.hash,quantities:['12']})]);
    }
    const raw=await rpc(src,'exportBackup');
    dest.DB.failNextBatchAt(2);
    assert.ok((await send(dest,'restoreBackup',[raw,'空の台帳に復元'])).status>=400);
    assert.equal((await snapshot(dest)).events.length,0);
    assert.equal((await snapshot(dest)).originals.length,0);
    assert.equal((await rpc(dest,'restoreBackup',[raw,'空の台帳に復元'])).lots.length,2);
    assert.equal(await eventSnapshot(dest),await eventSnapshot(src));
});

test('INV-05A: count basis survives restore, earlier consumption rejected, exact second allowed',async t=>{
    const env=newEnv(t),today=(await rpc(env,'getData')).today;
    const initial=await rpc(env,'mutate',[manual(today)]);
    const id=initial.lots[0].id;
    const adjusted=await rpc(env,'mutate',[request('adjust',{lotId:id,actual:'8',reason:'架空棚卸し',expectedRevision:initial.revision})]);
    const count=adjusted.lots[0].basisAt, earlier=new Date(Date.parse(count)-60000).toISOString().replace('.000Z','Z');
    const take=at=>request('take',{at,items:[{lotId:id,status:'taken',qty:'2'}]});
    const before=await eventSnapshot(env);
    await reject(env,'mutate',[take(earlier)],undefined,/基準日時/);
    assert.equal(await eventSnapshot(env),before);
    assert.equal((await rpc(env,'mutate',[take(count)])).lots[0].balance,600000);
    const restored=newEnv(t);
    await rpc(restored,'restoreBackup',[await rpc(env,'exportBackup'),'空の台帳に復元']);
    assert.equal((await rpc(restored,'getData')).lots[0].basisAt,count);
    await reject(restored,'mutate',[take(earlier)],undefined,/基準日時/);
    assert.equal((await rpc(restored,'getData')).lots[0].balance,600000);
});

test('history paging, slim home, JST date and timestamp',async t=>{
    const env=newEnv(t), today=(await rpc(env,'getData')).today;
    const dayJST=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
    assert.equal(today,dayJST);
    const id=(await rpc(env,'mutate',[manual(today)])).lots[0].id;
    const at='2020-01-01T15:00:00Z'; // JST 2020-01-02 00:00 exactly.
    for(let i=0;i<51;i++){
        await rpc(env,'mutate',[request('take',{at,items:[{lotId:id,status:'taken',qty:'0.1'}]})]);
    }
    assert.equal((await rpc(env,'getData')).logs.length,0);
    assert.equal((await rpc(env,'getHistory',[{offset:0,day:'2020-01-02'}])).rows.length,50);
    assert.equal((await rpc(env,'getHistory',[{offset:50}])).rows.length,1);
    assert.equal((await rpc(env,'getHistory',[{day:'2020-01-01'}])).total,0);
    assert.equal((await rpc(env,'getData')).lots[0].balance,490000);
});

test('INV-02: multiple-lot explicit allocation atomic and exact undo', async t => {
    const env=newEnv(t),today=(await rpc(env,'getData')).today;
    const one=(await rpc(env,'mutate',[manual(today)])).lots[0].id;
    const two=(await rpc(env,'mutate',[manual(today)])).lots.find(x=>x.id!==one).id;
    const at=instant(), entry=request('take',{at,items:[{lotId:one,status:'taken',qty:'3',allocations:[{lotId:one,qty:'1'},{lotId:two,qty:'2'}]}]});
    const after=await rpc(env,'mutate',[entry]);
    assert.equal(after.lots.find(x=>x.id===one).balance,900000);
    assert.equal(after.lots.find(x=>x.id===two).balance,800000);
    const bad=request('take',{at,items:[{lotId:one,status:'taken',qty:'11',allocations:[{lotId:one,qty:'1'},{lotId:two,qty:'10'}]}]});
    const before=await eventSnapshot(env);
    await reject(env,'mutate',[bad]);assert.equal(await eventSnapshot(env),before);
    const restored=newEnv(t);
    await rpc(restored,'restoreBackup',[await rpc(env,'exportBackup'),'空の台帳に復元']);
    assert.ok((await rpc(restored,'mutate',[request('undo',{target:entry.id})])).lots.every(x=>x.balance===1000000));
});

test('durable storage file reopen: model derived, no browser storage required', async t=>{
    const { mkdtemp,rm }=await import('node:fs/promises');
    const { tmpdir }=await import('node:os');
    const { join }=await import('node:path');
    const dir=await mkdtemp(join(tmpdir(),'okusuri-integration-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const filename=join(dir,'ledger.sqlite'),first={DB:createTestDb(filename),ALLOWED_EMAILS:ownerEmail};
    const today=(await rpc(first,'getData')).today;
    const id=(await rpc(first,'mutate',[manual(today)])).lots[0].id;
    await rpc(first,'mutate',[request('take',{at:instant(),items:[{lotId:id,status:'taken',qty:'1'}]})]);
    const expected=await eventSnapshot(first);
    first.DB.close();
    const second={DB:createTestDb(filename),ALLOWED_EMAILS:ownerEmail};
    try{
        assert.equal(await eventSnapshot(second),expected);
        assert.equal((await rpc(second,'getData')).lots[0].balance,900000);
    } finally{second.DB.close()}
});
