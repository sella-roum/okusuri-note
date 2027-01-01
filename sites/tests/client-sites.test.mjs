import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../web/client.js', import.meta.url), 'utf8');
const support = readFileSync(new URL('../web/qr-support.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');

function deferred() {
    let resolve, reject;
    const promise = new Promise((a, b) => { resolve = a; reject = b; });
    return { promise, resolve, reject };
}
function setup(fetcher = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: [] }) })) {
    const events = new Map(), nodes = new Map(), timers = new Map();
    let timerId = 0, cleared = false;
    const node = () => ({
        addEventListener() {}, replaceChildren() {},
        focus() {}, scrollIntoView() {},
        contains() { return false; },
        dataset: {}, hidden: false, disabled: false,
        classList: { contains: () => false }
    });
    const document = {
        title: 'test',
        hidden: false,
        body: { replaceChildren() { cleared = true; } },
        documentElement: { dataset: {} },
        addEventListener(n, f) { events.set(n, f); },
        getElementById(id) { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); },
        createElement() {
            return { ...node(), width: 0, height: 0, getContext: () => ({
                drawImage() {},
                getImageData(_x, _y, w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w*h*4) }; }
            }) };
        }
    };
    const window = {
        isSecureContext: true,
        ZXing: { QRCodeReader: class {}, RGBLuminanceSource: class {} },
        addEventListener(n, f) { events.set(n, f); }
    };
    const navigator = { mediaDevices: { getUserMedia: async () => { throw Error('set stub'); } } };
    const ctx = vm.createContext({
        document, window, navigator,
        fetch: fetcher, TextDecoder, TextEncoder, Uint8Array, Uint8ClampedArray,
        setInterval: () => 0,
        setTimeout(f) { timers.set(++timerId, f); return timerId; },
        clearTimeout(id) { timers.delete(id); },
        Date, JSON,
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    });
    assert.ok(source.endsWith('initialize();\n'));
    vm.runInContext(support, ctx);
    // Only suppress initial asynchronous API fetch; test the actual functions from the Site.
    vm.runInContext(source.slice(0, -'initialize();\n'.length), ctx);
    const ev = (code) => vm.runInContext(code, ctx);
    const cameraPanel = { hidden: true, contains: () => false };
    const cameraVideo = { readyState: 0, videoWidth: 640, videoHeight: 480, srcObject: null,
        pause() {}, async play() {} };
    const cameraStart = { disabled: false, focus() {} };
    const cameraStop = { disabled: true };
    Object.assign(ctx, { cameraPanel, cameraVideo, cameraStart, cameraStop });
    ev(`page = '取り込み'; ready = false; globalThis.lastStatus = []; status = (text, error) => lastStatus.push({text, error}); render = () => { stopLiveCamera(); };`);
    const start = () => ev('startLiveCamera(cameraPanel, cameraVideo, cameraStart, cameraStop)');
    const makeStream = () => {
        const track = { stopped: 0, stop() { this.stopped++; }, addEventListener(n, f) { this[n] = f; } };
        return { track, getTracks: () => [track], getVideoTracks: () => [track] };
    };
    return { ctx, ev, events, timers, cameraPanel, cameraVideo, cameraStart, cameraStop, start, makeStream, get cleared() { return cleared; } };
}
test('HTML uses local external scripts and responsive viewport, no GAS include or inline handlers', () => {
    assert.match(html, /<meta name="viewport"/);
    for (const f of ['qr-decoder.js','qr-support.js','client.js']) assert.ok(html.includes(`src="/${f}"`));
    assert.doesNotMatch(html, /<\?|onclick\s*=/i);
    assert.doesNotMatch(source, /google\.script\.run/);
});
test('RPC contract forwards method and args with same-origin cache bypass', async () => {
    let request;
    const h = setup(async (url, opts) => {
      request = { url, opts };
      return { status: 200, ok: true, json: async () => ({ok:true,result:{revision:7}}) };
    });
    assert.equal((await h.ev("api('getHistory',{offset:5})")).revision, 7);
    assert.equal(request.url, '/api/rpc');
    assert.equal(request.opts.method, 'POST');
    assert.equal(request.opts.credentials, 'same-origin');
    assert.equal(request.opts.cache, 'no-store');
    assert.deepEqual(JSON.parse(request.opts.body), {method:'getHistory',args:[{offset:5}]});
});
test('RPC validation and communication errors are distinct and not authorization denial', async () => {
    const h = setup(async () => ({status:400,ok:false,json:async()=>({ok:false,error:'[REJECTED] 入力不正'})}));
    await assert.rejects(h.ev("api('mutate',{})"), /\[REJECTED\]/);
    assert.equal(h.ev('accessDenied'),false);
    const n = setup(async () => { throw Error('network'); });
    await assert.rejects(n.ev("api('mutate',{})"), /通信エラー/);
    assert.equal(n.ev('accessDenied'),false);
});
test('401/403 and successful null clear the view and permanently block subsequent calls', async () => {
    for (const response of [
        {status:401,ok:false},{status:403,ok:false},
        {status:200,ok:true,json:async()=>null},
        {status:200,ok:true,json:async()=>({ok:true,result:null})},
    ]) {
        let count=0;
        const h=setup(async()=>{count++;return response;});
        h.ev("sources.push('private-test-only')");
        await assert.rejects(h.ev("api('getData')"),/ACCESS_DENIED/);
        assert.ok(h.cleared);
        assert.equal(h.ev('sources.length'),0);
        await assert.rejects(h.ev("api('getData')"),/ACCESS_DENIED/);
        assert.equal(count,1);
    }
});
test('delayed successful API response cannot restore state after denial', async () => {
    const a=deferred(); let count=0;
    const h=setup(async()=> (++count===1 ? a.promise : {status:403,ok:false}));
    const late=h.ev("api('getData')");
    await assert.rejects(h.ev("api('getData')"),/ACCESS_DENIED/);
    a.resolve({status:200,ok:true,json:async()=>({ok:true,result:{private:'dummy'}})});
    await assert.rejects(late,/ACCESS_DENIED/);
    assert.ok(h.cleared);
});
test('explicit camera start requests rear camera without audio and manual stop releases stream', async () => {
    const h=setup(); const stream=h.makeStream(); let request;
    h.ctx.navigator.mediaDevices.getUserMedia=async (c)=>{request=c;return stream;};
    await h.start();
    assert.equal(request.video.facingMode.ideal,'environment');
    assert.equal(request.audio,false);
    assert.equal(h.cameraPanel.hidden,false);
    assert.equal(h.cameraVideo.srcObject,stream);
    h.ev("stopLiveCamera('停止')");
    assert.equal(stream.track.stopped,1);
    assert.equal(h.cameraPanel.hidden,true);
    assert.equal(h.cameraVideo.srcObject,null);
    assert.equal(h.ev('liveCamera'),null);
    assert.equal(h.timers.size,0);
});
test('camera permission denied leaves fallback usable and reports refusal', async () => {
    const h=setup();
    h.ctx.navigator.mediaDevices.getUserMedia=async()=>{throw Object.assign(Error(),{name:'NotAllowedError'});};
    await h.start();
    assert.equal(h.ev('liveCamera'),null);
    assert.equal(h.cameraStart.disabled,false);
    assert.match(h.ev('lastStatus.at(-1).text'), /拒否/);
    assert.equal(h.ev('sources.length'),0);
});
test('permission promise arriving after cancel/navigation is released and cannot restore preview', async () => {
    const h=setup(), d=deferred(), stream=h.makeStream();
    h.ctx.navigator.mediaDevices.getUserMedia=()=>d.promise;
    const pending=h.start();
    h.ev("stopLiveCamera()");
    d.resolve(stream);
    await pending;
    assert.equal(stream.track.stopped,1);
    assert.equal(h.cameraVideo.srcObject,null);
    assert.equal(h.cameraPanel.hidden,true);
    assert.equal(h.ev('liveCamera'),null);
});
test('hide, pagehide and track ended release active camera', async ()=>{
    for (const mode of ['visibilitychange','pagehide','ended']) {
        const h=setup(), stream=h.makeStream();
        h.ctx.navigator.mediaDevices.getUserMedia=async()=>stream;
        await h.start();
        if (mode==='ended') stream.track.ended();
        else {
            if (mode==='visibilitychange') h.ctx.document.hidden=true;
            h.events.get(mode)();
        }
        assert.equal(stream.track.stopped,1);
        assert.equal(h.ev('liveCamera'),null);
    }
});
test('one hit commits staged QR then closes camera; repeated code does not duplicate source', async()=>{
    const h=setup();
    const data='JAHISTC08,1\n5,20270101';
    h.ctx.hitText=data;
    h.ev("zxingRead = async (_r,_p,collector) => ({value: collector.add({text:hitText})});");
    h.cameraVideo.readyState=2;
    let stream=h.makeStream();
    h.ctx.navigator.mediaDevices.getUserMedia=async()=>stream;
    await h.start();
    await new Promise(r=>setImmediate(r));
    assert.equal(h.ev('sources.length'),1);
    assert.equal(h.ev('sources[0]'),data);
    assert.equal(stream.track.stopped,1);
    stream=h.makeStream();
    await h.start();
    await new Promise(r=>setImmediate(r));
    assert.equal(h.ev('sources.length'),1);
    assert.match(h.ev('lastStatus.at(-1).text'),/読み取り済み/);
    assert.equal(stream.track.stopped,1);
});
test('delayed decoder cannot commit after cancel; invalid hit does not mutate source', async()=>{
    const h=setup(), stream=h.makeStream(), d=deferred();
    h.ctx.decoded=d.promise;
    h.ev("zxingRead = async () => await decoded;");
    h.cameraVideo.readyState=2;
    h.ctx.navigator.mediaDevices.getUserMedia=async()=>stream;
    await h.start();
    h.ev('stopLiveCamera()');
    d.resolve({value:'JAHIS dummy'});
    await new Promise(r=>setImmediate(r));
    assert.equal(h.ev('sources.length'),0);
    assert.equal(stream.track.stopped,1);
    h.ev("zxingRead = async () => ({value:''});");
    const next=h.makeStream();
    h.ctx.navigator.mediaDevices.getUserMedia=async()=>next;
    await h.start();
    await new Promise(r=>setImmediate(r));
    assert.equal(h.ev('sources.length'),0);
    assert.match(h.ev('lastStatus.at(-1).text'),/読み取りエラー/);
    assert.equal(next.track.stopped,1);
});
test('Structured Append parts survive separate camera sessions, duplicate part does not progress', async()=>{
    const h=setup(); h.cameraVideo.readyState=2;
    const first = [65,66], second = [67,68], parity = [...first,...second].reduce((p,x)=>p^x,0);
    const read = async (index, bytes) => {
        h.ctx.part = {index,total:2,parity,bytes};
        h.ev("zxingRead = async (_r,_p,collector) => ({value: collector.add(part)});");
        const stream=h.makeStream();
        h.ctx.navigator.mediaDevices.getUserMedia=async()=>stream;
        await h.start();
        await new Promise(r=>setImmediate(r));
        assert.equal(stream.track.stopped,1);
    };
    await read(0,first);
    assert.equal(h.ev('sources.length'),0);
    assert.equal(h.ev('qrCollector.pending().received'),1);
    await read(0,first);
    assert.equal(h.ev('qrCollector.pending().received'),1);
    assert.match(h.ev('lastStatus.at(-1).text'),/読み取り済み/);
    await read(1,second);
    assert.equal(h.ev('qrCollector.pending()'),null);
    assert.equal(h.ev('sources[0]'),'ABCD');
    assert.equal(h.ev('sources.length'),1);
});
