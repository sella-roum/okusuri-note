// Real Android Chrome in an emulator. Never run against a deployed origin.
// Native getUserMedia is tested with the emulator camera; a separate canvas
// MediaStream test gives deterministic QR frames to the *real* ZXing decoder.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
const origin = 'http://127.0.0.1:4173';
const output = new URL('../test-results/android/', import.meta.url);
const { writeFile } = await import('node:fs/promises');
async function until(fn, description, timeout = 30000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
        const result = await fn();
        if (result) return result;
        await delay(300);
    }
    throw Error('Timed out: ' + description);
}
let ws;
async function target() {
    return until(
        async () => {
            try {
                const res = await fetch('http://127.0.0.1:9222/json/list', {
                    signal: AbortSignal.timeout(3000)
                });
                const tabs = await res.json();
                const page = tabs.find(
                    (t) =>
                        t.type === 'page' &&
                        t.url.startsWith(origin + '/') &&
                        t.webSocketDebuggerUrl
                );
                return page?.webSocketDebuggerUrl?.replace(/^ws:\/\/[^/]+/, 'ws://127.0.0.1:9222');
            } catch {
                return false;
            }
        },
        'Android Chrome local preview tab',
        90000
    );
}
const tab = await target();
ws = new WebSocket(tab);
let serial = 0;
const pending = new Map();
ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (!pending.has(message.id)) return;
    const { resolve, reject, timer } = pending.get(message.id);
    pending.delete(message.id);
    clearTimeout(timer);
    if (message.error) reject(Error(message.error.message));
    else resolve(message.result);
});
await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('CDP socket timeout')), 10000);
    ws.addEventListener(
        'open',
        () => {
            clearTimeout(timer);
            resolve();
        },
        { once: true }
    );
    ws.addEventListener(
        'error',
        () => {
            clearTimeout(timer);
            reject(Error('CDP socket failed'));
        },
        { once: true }
    );
});
function cdp(method, params = {}) {
    return new Promise((resolve, reject) => {
        const id = ++serial;
        const timer = setTimeout(() => {
            pending.delete(id);
            reject(Error('CDP timed out: ' + method));
        }, 15000);
        pending.set(id, { resolve, reject, timer });
        ws.send(JSON.stringify({ id, method, params }));
    });
}
async function evaluate(expression) {
    const res = await cdp('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true
    });
    if (res.exceptionDetails) throw Error('Page evaluation failed: ' + res.exceptionDetails.text);
    return res.result.value;
}
const button = (label) =>
    `[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')===${JSON.stringify(label)} || b.textContent.trim()===${JSON.stringify(label)})`;
async function tap(expr) {
    const p = await evaluate(
        `(()=>{const b=${expr};if(!b || b.disabled)return null;b.scrollIntoView({block:'center',behavior:'instant'});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`
    );
    assert.ok(p, 'Enabled button expected: ' + expr);
    await cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
    await cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
async function text(selector, expected) {
    await until(
        () =>
            evaluate(
                `document.querySelector(${JSON.stringify(selector)})?.textContent.includes(${JSON.stringify(expected)})`
            ),
        expected
    );
}
async function shot(name) {
    let image;
    try {
        const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
        image = Buffer.from(data, 'base64');
    } catch {
        image = execFileSync('adb', ['exec-out', 'screencap', '-p'], {
            maxBuffer: 20 * 1024 * 1024
        });
    }
    await writeFile(new URL(name + '.png', output), image);
}
const count = (n) => text('#page', '取り込み候補 ' + n + ' 件');
const status = (str) => text('#status', str);
const sel = (s) => `document.querySelector(${JSON.stringify(s)})`;
async function file(name) {
    await evaluate(
        "document.querySelector('#status').textContent='QA image selection pending';true"
    );
    const { root } = await cdp('DOM.getDocument');
    const { nodeId } = await cdp('DOM.querySelector', {
        nodeId: root.nodeId,
        selector: 'input[aria-label="QR画像・CSVファイル"]'
    });
    assert.ok(nodeId, 'Image input present');
    // This bypasses Android's picker, but the selected file is really read
    // from Android storage by Chrome and decoded by the production client.
    await cdp('DOM.setFileInputFiles', {
        nodeId,
        files: ['/sdcard/Download/sites-qr-tests/' + name]
    });
}
async function clearCandidates() {
    // Accept the native confirm only when Chrome reports it open. CDP input
    // delivery can remain blocked on the dialog, so issue independently.
    const tapping = tap(button('全クリア'));
    await until(
        async () => {
            try {
                await cdp('Page.handleJavaScriptDialog', { accept: true });
                return true;
            } catch {
                return false;
            }
        },
        'clear confirmation',
        10000
    );
    await tapping;
    await count(0);
}
async function noOverflow() {
    const dimensions = await evaluate(
        '({width:innerWidth,scroll:document.documentElement.scrollWidth,height:innerHeight})'
    );
    assert.ok(
        dimensions.scroll <= dimensions.width + 1,
        'Horizontal overflow: ' + JSON.stringify(dimensions)
    );
    return dimensions;
}
async function stop() {
    await tap(sel('#importLiveStop'));
    await until(
        () =>
            evaluate(
                "document.querySelector('video').srcObject===null && document.querySelector('.cameraPanel').hidden"
            ),
        'camera release'
    );
    assert.equal(await evaluate("window.qaTracks.every(t=>t.readyState==='ended')"), true);
}
async function supplyFrame(name) {
    const data = (
        await readFile(new URL('../../tests/fixtures/qr/' + name, import.meta.url))
    ).toString('base64');
    await evaluate(`window.qaFrame='data:image/png;base64,${data}'; true`);
}
try {
    await cdp('Page.enable');
    await cdp('Runtime.enable');
    await text('#nav', 'お薬手帳');
    const info = await evaluate(
        '({ua:navigator.userAgent,secure:isSecureContext,touch:navigator.maxTouchPoints})'
    );
    assert.match(info.ua, /Android.*Chrome\//);
    assert.ok(info.secure && info.touch > 0, 'Expected Android secure loopback and touch');
    console.log('Android Chrome detected; secure loopback; touch available');
    const portrait = await noOverflow();
    assert.ok(portrait.width < portrait.height);
    await tap(button('お薬手帳'));
    await tap(button('QR / CSV 取り込み'));
    await count(0);
    await noOverflow();
    await shot('portrait-before-qr');
    await file('utf8.png');
    await count(1);
    await status('読み取り完了：1件');
    await file('utf8.png');
    await status('読み取り完了：1件');
    await count(1);
    await file('second.png');
    await count(2);
    await status('読み取り完了：2件');
    await tap(button('解析・確認'));
    await status('解析完了');
    await text('#page', '架空錠A');
    await shot('qr-preview');
    await clearCandidates();
    await file('sa_utf_8_2.png');
    await status('QR連結 1 / 2');
    await count(0);
    assert.equal(await evaluate(button('解析・確認') + '?.disabled'), true);
    await file('sa_utf_8_2.png');
    await status('QR連結 1 / 2');
    await count(0);
    await file('sa_utf_8_1.png');
    await status('読み取り完了：1件');
    await count(1);
    await tap(button('解析・確認'));
    await status('解析完了');
    await text('#page', '架空錠A');
    await clearCandidates();
    await file('shift_jis.png');
    await status('読み取り完了：1件');
    await tap(button('解析・確認'));
    await status('解析完了');
    await text('#page', '架空錠A');
    await clearCandidates();
    console.log(
        'PASS Android image input: decode, duplicate, next, analysis, clear, out-of-order structured append, Shift_JIS'
    );

    // Test real browser API/native camera stream with virtual emulator hardware.
    await evaluate(`window.qaTracks=[];window.qaConstraints=[];
      window.qaNative=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia=async c=>{window.qaConstraints.push(c);
        const s=await window.qaNative(c);window.qaTracks.push(...s.getTracks());return s;};true`);
    await tap(sel('#importLiveCamera'));
    await status('QRコードを映してください');
    await until(
        () =>
            evaluate(
                "document.querySelector('video').videoWidth>0 && !!document.querySelector('video').srcObject"
            ),
        'native emulator camera stream'
    );
    assert.equal(
        await evaluate('window.qaConstraints.at(-1).video.facingMode.ideal'),
        'environment'
    );
    await shot('emulator-camera');
    await stop();
    await tap(sel('#importLiveCamera'));
    await status('QRコードを映してください');
    await until(
        () =>
            evaluate(
                "document.querySelector('video').videoWidth>0 && !!document.querySelector('video').srcObject"
            ),
        'native camera restart'
    );
    await tap(button('今日'));
    assert.equal(
        await evaluate(
            "window.qaTracks.length>=2 && window.qaTracks.every(t=>t.readyState==='ended')"
        ),
        true
    );
    console.log(
        'PASS native Android Chrome getUserMedia with emulator hardware: start, stop, restart, navigation release'
    );

    await tap(button('お薬手帳'));
    await tap(button('QR / CSV 取り込み'));
    // Deterministic media stream injection. Not a physical/optical camera test.
    await evaluate(
        `navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException('test only','NotAllowedError')};true`
    );
    await tap(sel('#importLiveCamera'));
    await status('カメラの利用が拒否されました');
    assert.equal(
        await evaluate(
            "document.querySelector('.cameraPanel').hidden && !document.querySelector('#importLiveCamera').disabled"
        ),
        true
    );
    await supplyFrame('utf8.png');
    await evaluate(`navigator.mediaDevices.getUserMedia=async()=>{const img=new Image();img.src=window.qaFrame;await img.decode();
      const canvas=document.createElement('canvas');canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;
      const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);
      const stream=canvas.captureStream(5);const track=stream.getVideoTracks()[0];window.qaTracks.push(track);
      const timer=setInterval(()=>{if(track.readyState==='ended'){clearInterval(timer);return;}ctx.drawImage(img,0,0);},100);
      return stream;};true`);
    await tap(sel('#importLiveCamera'));
    await count(1);
    await status('読み取り完了：1件');
    assert.equal(await evaluate("window.qaTracks.every(t=>t.readyState==='ended')"), true);
    await tap(sel('#importLiveCamera'));
    await status('読み取り済みのQRです');
    await count(1);
    await supplyFrame('second.png');
    await tap(sel('#importLiveCamera'));
    await count(2);
    await status('読み取り完了：2件');
    assert.equal(await evaluate("window.qaTracks.every(t=>t.readyState==='ended')"), true);
    await clearCandidates();
    await evaluate('navigator.mediaDevices.getUserMedia=window.qaNative;true');
    console.log(
        'PASS simulated denial and deterministic canvas camera QR frames: decode, duplicate, next, auto-release'
    );
    execFileSync('adb', ['shell', 'settings', 'put', 'system', 'user_rotation', '1']);
    await until(() => evaluate('innerWidth>innerHeight'), 'landscape rotation');
    await noOverflow();
    await shot('landscape');
    execFileSync('adb', ['shell', 'settings', 'put', 'system', 'user_rotation', '0']);
    await until(() => evaluate('innerWidth<innerHeight'), 'portrait rotation');
    await noOverflow();
    console.log('PASS Android native viewport portrait/landscape, no horizontal overflow');
    console.log(
        'NOT TESTED: physical phone optical camera, native picker, actual OS/browser permission dialog, production auth/storage; iOS Safari.'
    );
} finally {
    ws.close();
}
