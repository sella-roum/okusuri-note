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
    let timerId = 0, cleared = false, now = Date.now();
    class ClockDate extends Date {
        constructor(...args) { super(...(args.length ? args : [now])); }
        static now() { return now; }
    }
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
        addEventListener(n, f) { events.set(n, f); },
        scrollTo() {}
    };
    const navigator = { mediaDevices: { getUserMedia: async () => { throw Error('set stub'); } } };
    const ctx = vm.createContext({
        document, window, navigator,
        fetch: fetcher, TextDecoder, TextEncoder, Uint8Array, Uint8ClampedArray,
        setInterval: () => 0,
        setTimeout(f, delay = 0) { timers.set(++timerId, { f, at: now + Number(delay) }); return timerId; },
        clearTimeout(id) { timers.delete(id); },
        Date: ClockDate, JSON,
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
    const progressNode = { textContent: '' }, draftControls = [{ disabled: false }, { disabled: true }];
    const draftArea = { hidden: false, querySelectorAll: () => draftControls };
    const otherControls = [{ disabled: false }, { disabled: true }];
    Object.assign(ctx, { cameraPanel, cameraVideo, cameraStart, cameraStop, progressNode, draftArea, otherControls });
    ev(`page = '取り込み'; ready = false; globalThis.lastStatus = []; status = (text, error) => lastStatus.push({text, error}); render = () => { stopLiveCamera(); };`);
    const start = () => ev('startLiveCamera(cameraPanel, cameraVideo, cameraStart, cameraStop)');
    const startWithControls = () => ev('startLiveCamera(cameraPanel, cameraVideo, cameraStart, cameraStop, progressNode, draftArea, otherControls)');
    const makeStream = () => {
        const track = { stopped: 0, stop() { this.stopped++; }, addEventListener(n, f) { this[n] = f; } };
        return { track, getTracks: () => [track], getVideoTracks: () => [track] };
    };
    const settle = () => new Promise(r => setImmediate(r));
    const advance = async (ms) => {
        const end = now + ms;
        for (let attempts = 0; ; attempts++) {
            assert.ok(attempts < 2000, 'timer scheduler failed to progress');
            const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
            if (!due) break;
            now = due[1].at;
            timers.delete(due[0]);
            // Do not await a pending permission/decode; timers must still run.
            due[1].f();
            await settle();
        }
        now = end;
        await settle();
    };
    const nextFrame = async () => {
        const due = [...timers].filter(([, t]) => t.at < now + 60000).sort((a, b) => a[1].at - b[1].at)[0];
        assert.ok(due, 'continuous scan needs a next frame timer');
        await advance(due[1].at - now);
    };
    return { ctx, ev, events, timers, cameraPanel, cameraVideo, cameraStart, cameraStop, start, startWithControls, progressNode, draftArea, draftControls, otherControls, makeStream, settle, advance, nextFrame, get cleared() { return cleared; } };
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
    for (const mode of ['visibilitychange','pagehide','ended','navigate']) {
        const h=setup(), stream=h.makeStream();
        h.ctx.navigator.mediaDevices.getUserMedia=async()=>stream;
        await h.start();
        if (mode==='ended') stream.track.ended();
        else if (mode==='navigate') h.ev("navigate('在庫')");
        else {
            if (mode==='visibilitychange') h.ctx.document.hidden=true;
            h.events.get(mode)();
        }
        assert.equal(stream.track.stopped,1);
        assert.equal(h.ev('liveCamera'),null);
    }
});
test('continuous camera adds independent QR codes in one stream and ignores repeated code', async()=>{
    const h=setup(), stream=h.makeStream();
    const first='JAHISTC08,1\n5,20270101', second='JAHISTC08,1\n5,20270102';
    let requests=0;
    h.ctx.hitText=first;
    h.ev("zxingRead = async (_r,_p,collector) => ({value: collector.add({text:hitText})});");
    h.cameraVideo.readyState=2;
    h.ctx.navigator.mediaDevices.getUserMedia=async()=>{requests++;return stream;};
    await h.start();
    await h.settle();
    assert.equal(h.ev('sources.length'),1);
    assert.equal(h.ev('sources[0]'),first);
    assert.equal(stream.track.stopped,0);
    assert.equal(h.cameraPanel.hidden,false);
    const active=h.ev('liveCamera');
    await h.nextFrame();
    assert.equal(h.ev('sources.length'),1);
    assert.equal(h.ev('liveCamera'),active);
    assert.match(h.ev('lastStatus.at(-1).text'),/読み取り済み/);
    h.ctx.hitText=second;
    await h.nextFrame();
    assert.equal(h.ev('sources.length'),2);
    assert.equal(h.ev('sources[1]'),second);
    assert.equal(h.ev('liveCamera'),active);
    assert.equal(requests,1);
    h.ev('stopLiveCamera()');
    assert.equal(stream.track.stopped,1);
    assert.equal(h.timers.size,0);
    assert.equal(h.ev('sources.length'),2);
});
test('camera permission and playback timeout, late stream is released', async()=>{
    const h=setup(), d=deferred(), stream=h.makeStream();
    h.ctx.navigator.mediaDevices.getUserMedia=()=>d.promise;
    const pending=h.start();
    await h.advance(59999);
    assert.ok(h.ev('liveCamera'));
    await h.advance(1);
    assert.equal(h.ev('liveCamera'),null);
    assert.equal(h.cameraPanel.hidden,true);
    assert.equal(h.cameraStart.disabled,false);
    assert.match(h.ev('lastStatus.at(-1).text'),/時間|タイムアウト/);
    d.resolve(stream);
    await pending;
    assert.equal(stream.track.stopped,1);
    assert.equal(h.cameraVideo.srcObject,null);
    assert.equal(h.timers.size,0);
    const next=setup(), late=deferred(), nextStream=next.makeStream();
    next.ctx.navigator.mediaDevices.getUserMedia=async()=>nextStream;
    next.cameraVideo.play=()=>late.promise;
    const play=next.start();
    await next.settle();
    await next.advance(60000);
    assert.equal(next.ev('liveCamera'),null);
    assert.equal(nextStream.track.stopped,1);
    late.resolve();
    await play;
    assert.equal(next.cameraVideo.srcObject,null);
    assert.equal(next.timers.size,0);
});
test('no-progress timer survives repeated frames, only new data extends 60 seconds', async()=>{
    const h=setup(), stream=h.makeStream();
    h.cameraVideo.readyState=2;
    h.ctx.hitText='JAHISTC08,1\n5,20270101';
    h.ctx.navigator.mediaDevices.getUserMedia=async()=>stream;
    h.ev("zxingRead = async (_r,_p,collector) => ({value: collector.add({text:hitText})});");
    await h.start(); await h.settle();
    await h.advance(30000);
    assert.equal(h.ev('sources.length'),1);
    assert.ok(h.ev('liveCamera'));
    h.ctx.hitText='JAHISTC08,1\n5,20270102';
    await h.nextFrame();
    assert.equal(h.ev('sources.length'),2);
    // A new QR extended the previous 60 second limit; the duplicate frames do not.
    await h.advance(30000);
    assert.ok(h.ev('liveCamera'));
    await h.advance(30000);
    assert.equal(h.ev('liveCamera'),null);
    assert.equal(stream.track.stopped,1);
    assert.equal(h.ev('sources.length'),2);
    assert.equal(h.timers.size,0);
});
test('no decoded QR reaches timeout and leaves previously staged data untouched', async()=>{
    const h=setup(), stream=h.makeStream();
    h.ev("sources.push('existing'); zxingRead = async () => null;");
    h.cameraVideo.readyState=2;
    h.ctx.navigator.mediaDevices.getUserMedia=async()=>stream;
    await h.start(); await h.settle();
    await h.advance(60000);
    assert.equal(h.ev('liveCamera'),null);
    assert.equal(h.ev('sources.length'),1);
    assert.equal(h.ev('sources[0]'),'existing');
    assert.equal(stream.track.stopped,1);
    assert.equal(h.timers.size,0);
});
test('delayed decoder cannot commit after cancel or contaminate a replacement session', async()=>{
    const h=setup(), stream=h.makeStream(), d=deferred();
    h.ctx.decoded=d.promise;
    h.ev("sources.push('existing'); zxingRead = async () => await decoded;");
    h.cameraVideo.readyState=2;
    h.ctx.navigator.mediaDevices.getUserMedia=async()=>stream;
    await h.start();
    h.ev('stopLiveCamera()');
    assert.equal(stream.track.stopped,1);
    h.ev("zxingRead = async (_r,_p,collector) => ({value:collector.add({text:'new-session'})});");
    const next=h.makeStream();
    h.ctx.navigator.mediaDevices.getUserMedia=async()=>next;
    await h.start(); await h.settle();
    const active=h.ev('liveCamera');
    d.resolve({value:'late-old-session'});
    await h.settle();
    assert.equal(h.ev('sources.length'),2);
    assert.equal(h.ev('sources[0]'),'existing');
    assert.equal(h.ev('sources[1]'),'new-session');
    assert.equal(h.ev('liveCamera'),active);
    assert.equal(next.track.stopped,0);
    h.ev('stopLiveCamera()');
    assert.equal(next.track.stopped,1);
});
test('invalid hit does not mutate previous candidate or staged SA state', async()=>{
    const h=setup(), stream=h.makeStream();
    h.ev("sources.push('existing'); qrCollector.add({index:0,total:2,parity:4,bytes:[65,66]});");
    const before=h.ev('JSON.stringify(qrCollector.pending())');
    h.ev("zxingRead = async (_r,_p,collector) => {collector.add({index:1,total:2,parity:4,bytes:[67,68]});return {value:''};};");
    h.cameraVideo.readyState=2;
    h.ctx.navigator.mediaDevices.getUserMedia=async()=>stream;
    await h.start();
    await h.settle();
    assert.equal(h.ev('sources.length'),1);
    assert.equal(h.ev('sources[0]'),'existing');
    assert.equal(h.ev('JSON.stringify(qrCollector.pending())'),before);
    assert.match(h.ev('lastStatus.at(-1).text'),/読み取りエラー/);
    assert.equal(stream.track.stopped,0);
    assert.ok(h.ev('liveCamera'));
    // A valid next frame must complete the pre-existing group, using the original state.
    h.ev("zxingRead = async (_r,_p,collector) => ({value:collector.add({index:1,total:2,parity:4,bytes:[67,68]})});");
    await h.nextFrame();
    assert.equal(h.ev('sources.length'),2);
    assert.equal(h.ev('sources[1]'),'ABCD');
    assert.equal(h.ev('qrCollector.pending()'),null);
    assert.equal(stream.track.stopped,0);
    h.ev('stopLiveCamera()');
    assert.equal(stream.track.stopped,1);
});
test('Structured Append reversed order and repeat are handled in one session', async()=>{
    const h=setup(), stream=h.makeStream();
    h.cameraVideo.readyState=2;
    const first = [65,66], second = [67,68], parity = [...first,...second].reduce((p,x)=>p^x,0);
    h.ctx.part={index:1,total:2,parity,bytes:second};
    h.ev("zxingRead = async (_r,_p,collector) => ({value:collector.add(part)});");
    h.ctx.navigator.mediaDevices.getUserMedia=async()=>stream;
    await h.start(); await h.settle();
    assert.equal(h.ev('sources.length'),0);
    assert.equal(h.ev('qrCollector.pending().received'),1);
    assert.equal(h.ev('qrCollector.pending().missing[0]'),1);
    await h.nextFrame();
    assert.equal(h.ev('qrCollector.pending().received'),1);
    assert.equal(h.ev('sources.length'),0);
    assert.match(h.ev('lastStatus.at(-1).text'),/読み取り済み/);
    h.ctx.part={index:0,total:2,parity,bytes:first};
    await h.nextFrame();
    assert.equal(h.ev('qrCollector.pending()'),null);
    assert.equal(h.ev('sources[0]'),'ABCD');
    assert.equal(h.ev('sources.length'),1);
    await h.nextFrame();
    assert.equal(h.ev('sources.length'),1);
    assert.equal(stream.track.stopped,0);
    h.ev('stopLiveCamera()');
    assert.equal(stream.track.stopped,1);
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
        await h.settle();
        assert.equal(stream.track.stopped,0);
        h.ev('stopLiveCamera()');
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

test('active scan isolates the draft controls, restores them on stop', async()=>{
    const h=setup(), stream=h.makeStream();
    h.ctx.navigator.mediaDevices.getUserMedia=async()=>stream;
    await h.startWithControls();
    assert.equal(h.draftArea.hidden,true);
    assert.equal(h.cameraStart.disabled,true);
    assert.equal(h.cameraStop.disabled,false);
    assert.deepEqual(h.otherControls.map(c=>c.disabled),[true,true]);
    assert.deepEqual(h.draftControls.map(c=>c.disabled),[true,true]);
    assert.match(h.progressNode.textContent,/取り込み候補 0 件/);
    h.ev('stopLiveCamera()');
    assert.equal(h.draftArea.hidden,false);
    assert.equal(h.cameraStop.disabled,true);
    assert.equal(h.cameraStart.disabled,false);
    assert.deepEqual(h.otherControls.map(c=>c.disabled),[false,true]);
    assert.deepEqual(h.draftControls.map(c=>c.disabled),[false,true]);
    assert.equal(stream.track.stopped,1);
});
test('authorization denial releases live camera and delayed decoder cannot restore private state',async()=>{
    const h=setup(async()=>({status:403,ok:false})), stream=h.makeStream(), d=deferred();
    h.ctx.decoded=d.promise;
    h.ev("sources.push('existing'); zxingRead = async () => await decoded;");
    h.cameraVideo.readyState=2;
    h.ctx.navigator.mediaDevices.getUserMedia=async()=>stream;
    await h.start();
    await assert.rejects(h.ev("api('getData')"),/ACCESS_DENIED/);
    assert.equal(stream.track.stopped,1);
    assert.equal(h.ev('liveCamera'),null);
    assert.equal(h.ev('sources.length'),0);
    d.resolve({value:'late'});
    await h.settle();
    assert.equal(h.ev('sources.length'),0);
    assert.equal(h.timers.size,0);
});
