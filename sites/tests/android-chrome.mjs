// Real Android Chrome in an emulator. Never run against a deployed origin.
// Native getUserMedia is tested with the emulator camera; a separate canvas
// MediaStream test gives deterministic QR frames to the *real* ZXing decoder.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
    // Before the first app session exists, a fresh Android Chrome profile can
    // show its own notification promotion over the New Tab page and swallow
    // the initial VIEW intent. Dismiss only that exact known optional UI.
    let dismissed = false,
        relaunched = false,
        lastUiAt = 0,
        lastUiXml = '',
        lastTabs = [],
        lastFetchError = '';
    try {
        return await until(
            async () => {
                if (!dismissed && Date.now() - lastUiAt >= 3000) {
                    lastUiAt = Date.now();
                    let tree;
                    try {
                        tree = readUi();
                        lastUiXml = tree.xml;
                    } catch {
                        // UIAutomator can return no root during activity startup.
                    }
                    if (tree && (await dismissChromeNotice(tree))) {
                        dismissed = true;
                        await delay(1200);
                    }
                }
                let tabs;
                try {
                    const res = await fetch('http://127.0.0.1:9222/json/list', {
                        signal: AbortSignal.timeout(3000)
                    });
                    if (!res.ok) throw Error('CDP list HTTP ' + res.status);
                    tabs = await res.json();
                    lastFetchError = '';
                    lastTabs = tabs
                        .filter((t) => t.type === 'page')
                        .map((t) => ({
                            id: t.id,
                            local: t.url.startsWith(origin + '/'),
                            newtab: /^(?:chrome(?:-native)?:\/\/newtab\/?|about:blank)$/.test(t.url)
                        }));
                } catch (error) {
                    lastFetchError = error.message;
                    return false;
                }
                const page = tabs.find(
                    (t) =>
                        t.type === 'page' &&
                        t.url.startsWith(origin + '/') &&
                        t.webSocketDebuggerUrl
                );
                if (page)
                    return page.webSocketDebuggerUrl.replace(
                        /^ws:\/\/[^/]+/,
                        'ws://127.0.0.1:9222'
                    );
                if (dismissed && !relaunched) {
                    // No local target after dismissing known startup prompt:
                    // reissue the exact same local VIEW intent once, before any
                    // test action, and never restore/retry a running app session.
                    relaunched = true;
                    console.log(
                        'Startup: notification promotion dismissed; local target absent, resend local VIEW intent once'
                    );
                    adb(
                        'shell',
                        'am',
                        'start',
                        '-W',
                        '-a',
                        'android.intent.action.VIEW',
                        '-d',
                        origin + '/',
                        '-p',
                        'com.android.chrome'
                    );
                }
                await delay(1000);
                return false;
            },
            'Android Chrome local preview tab',
            90000
        );
    } finally {
        await writeFile(
            new URL('chrome-startup-targets.json', output),
            JSON.stringify({ dismissed, relaunched, lastTabs, lastFetchError }, null, 2)
        );
        if (lastUiXml) await writeFile(new URL('chrome-startup-last.xml', output), lastUiXml);
    }
}
const tab = await target();
const targetId = tab.split('/').at(-1);
const sessionMarker = 'sites-android-qa-' + Date.now();
let targetCrashed = false;
let originalChromePid = '';
ws = new WebSocket(tab);
let serial = 0;
const pending = new Map();
ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.method === 'Inspector.targetCrashed') {
        targetCrashed = true;
        console.error('CDP Inspector.targetCrashed: original Android browser renderer');
    }
    if (message.method === 'Runtime.executionContextsCleared') {
        console.log('CDP execution contexts cleared');
    }
    if (message.method === 'Page.frameNavigated' && !message.params?.frame?.parentId) {
        console.log(
            'CDP top-level navigation: ' +
                String(message.params?.frame?.url || '').startsWith(origin + '/')
        );
    }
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
function cdp(method, params = {}, timeout = 15000) {
    return new Promise((resolve, reject) => {
        const id = ++serial;
        const timer = setTimeout(() => {
            pending.delete(id);
            reject(Error('CDP timed out: ' + method));
        }, timeout);
        pending.set(id, { resolve, reject, timer });
        ws.send(JSON.stringify({ id, method, params }));
    });
}
async function evaluate(expression, timeout = 15000) {
    const res = await cdp(
        'Runtime.evaluate',
        {
            expression,
            returnByValue: true,
            awaitPromise: true
        },
        timeout
    );
    if (res.exceptionDetails) throw Error('Page evaluation failed: ' + res.exceptionDetails.text);
    return res.result.value;
}
// Keep executable page code literal. All selectors, labels, fixture bytes and
// expected values cross CDP as CallArgument values, never as source text.
async function callPage(functionDeclaration, args = [], timeout = 15000) {
    const handle = await cdp('Runtime.evaluate', { expression: 'globalThis' }, timeout);
    if (handle.exceptionDetails || !handle.result?.objectId) {
        throw Error('Page global object unavailable');
    }
    const objectId = handle.result.objectId;
    try {
        const res = await cdp(
            'Runtime.callFunctionOn',
            {
                objectId,
                functionDeclaration,
                arguments: args.map((value) => ({ value })),
                returnByValue: true,
                awaitPromise: true
            },
            timeout
        );
        if (res.exceptionDetails)
            throw Error('Page evaluation failed: ' + res.exceptionDetails.text);
        return res.result.value;
    } finally {
        // Do not strand remote object handles or mask a failing assertion when
        // the original renderer has already become inaccessible.
        try {
            await cdp('Runtime.releaseObject', { objectId }, 3000);
        } catch {}
    }
}
const button = (label) => ({ label });
const sel = (selector) => ({ selector });
async function tap(target) {
    const p = await callPage(
        `function(target){const b=target.selector!==undefined?document.querySelector(target.selector):[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')===target.label||b.textContent.trim()===target.label);if(!b || b.disabled)return null;b.scrollIntoView({block:'center',behavior:'instant'});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};}`,
        [target]
    );
    assert.ok(p, 'Enabled button expected: ' + JSON.stringify(target));
    await cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
    await cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
async function text(selector, expected) {
    await until(
        () =>
            callPage(
                'function(selector, expected){return document.querySelector(selector)?.textContent.includes(expected);}',
                [selector, expected]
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
            maxBuffer: 20 * 1024 * 1024,
            timeout: 15000,
            killSignal: 'SIGKILL'
        });
    }
    await writeFile(new URL(name + '.png', output), image);
}
const count = (n) => text('#page', '取り込み候補 ' + n + ' 件');
const status = (str) => text('#status', str);
const imageSelector = 'input[aria-label="QR画像・CSVファイル"]';
const fixture = (name) => new URL('../../tests/fixtures/qr/' + name, import.meta.url);
function adb(...args) {
    return execFileSync('adb', args, {
        encoding: 'utf8',
        timeout: 15000,
        killSignal: 'SIGKILL',
        maxBuffer: 2 * 1024 * 1024
    });
}
function parseUi(xml) {
    return [...xml.matchAll(/<node\b[^>]*>/g)].map(([node]) => {
        const attr = (key) => node.match(new RegExp('(?:^|\\s)' + key + '="([^"]*)"'))?.[1] ?? '';
        const b = attr('bounds').match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
        return {
            text: attr('text'),
            desc: attr('content-desc'),
            id: attr('resource-id'),
            pkg: attr('package'),
            clazz: attr('class'),
            clickable: attr('clickable') === 'true',
            enabled: attr('enabled') === 'true',
            selected: attr('selected') === 'true' || attr('checked') === 'true',
            scrollable: attr('scrollable') === 'true',
            bounds: b?.slice(1).map(Number)
        };
    });
}
function readUi() {
    const xml = adb(
        'shell',
        'rm -f /sdcard/sites-qa-window.xml && uiautomator dump /sdcard/sites-qa-window.xml >/dev/null && cat /sdcard/sites-qa-window.xml'
    );
    return { xml, nodes: parseUi(xml) };
}
function nativeTap(node) {
    assert.ok(node?.bounds, 'native UI control bounds missing');
    const [x1, y1, x2, y2] = node.bounds;
    assert.ok(x2 > x1 && y2 > y1, 'native UI control must be visible');
    adb(
        'shell',
        'input',
        'tap',
        String(Math.round((x1 + x2) / 2)),
        String(Math.round((y1 + y2) / 2))
    );
}
const labeled = (nodes, names) =>
    nodes.find((n) => names.includes(n.text) || names.includes(n.desc));
function documentCard(nodes, title) {
    if (!title?.bounds) return null;
    const [tx1, ty1, tx2, ty2] = title.bounds;
    // Observed DocumentsUI title is non-clickable; select its actual clickable
    // item_root ancestor whose bounds contain the exact title.
    return (
        nodes.find(
            (n) =>
                n.pkg === title.pkg &&
                /id\/item_root$/.test(n.id) &&
                n.clickable &&
                n.enabled &&
                n.bounds &&
                n.bounds[0] <= tx1 &&
                n.bounds[1] <= ty1 &&
                n.bounds[2] >= tx2 &&
                n.bounds[3] >= ty2
        ) || null
    );
}

function chromeNoticeControl(nodes) {
    // Explicit package + exact known promotion text. Never trigger a generic
    // permission dialog or select Continue / Allow.
    const chrome = nodes.filter((n) => n.pkg === 'com.android.chrome');
    if (
        !chrome.some((n) => (n.text + n.desc).includes('Chrome notifications make things easier'))
    ) {
        return null;
    }
    const control = chrome.find(
        (n) => (n.text === 'No thanks' || n.desc === 'No thanks') && n.enabled && n.bounds
    );
    assert.ok(control, 'Chrome notification promotion shown but dismiss button missing');
    return control;
}

async function dismissChromeNotice(tree) {
    // May execute before CDP target selection. No dependency on initialized
    // CDP state or later lexical declarations.
    if (!tree) {
        try {
            tree = readUi();
        } catch {
            return false;
        }
    }
    const no = chromeNoticeControl(tree.nodes);
    if (!no) return false;
    console.log('Dismiss known Chrome notification promotion: No thanks');
    nativeTap(no);
    await delay(300);
    return true;
}
async function probeDirectFile() {
    // Reproduce the old CDP pathname route in an independent input, not the
    // production form. Separates an inaccessible Android file from QR decoding.
    await evaluate(
        "(()=>{const input=document.createElement('input');input.type='file';input.id='qaPathProbe';input.hidden=true;document.body.append(input);return true;})()"
    );
    const { root } = await cdp('DOM.getDocument');
    const { nodeId } = await cdp('DOM.querySelector', {
        nodeId: root.nodeId,
        selector: '#qaPathProbe'
    });
    let result;
    try {
        await cdp('DOM.setFileInputFiles', {
            nodeId,
            files: ['/sdcard/Download/sites-qr-tests/utf8.png']
        });
        result = await evaluate(
            `(async()=>{const f=document.querySelector('#qaPathProbe').files[0];const result={name:f?.name,size:f?.size};try{const bytes=await f.arrayBuffer();result.readableBytes=bytes.byteLength;result.sha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('');}catch(e){result.readError=e.name;}try{const bitmap=await createImageBitmap(f);result.bitmap=[bitmap.width,bitmap.height];bitmap.close();}catch(e){result.bitmapError=e.name;}document.querySelector('#qaPathProbe').remove();return result;})()`
        );
    } catch (error) {
        result = { cdpError: error.message };
        await evaluate("document.querySelector('#qaPathProbe')?.remove();true");
    }
    const expected = createHash('sha256')
        .update(await readFile(fixture('utf8.png')))
        .digest('hex');
    console.log(
        'CDP pathname probe (dummy only): ' +
            JSON.stringify({ ...result, expectedHashMatches: result.sha256 === expected })
    );
    await writeFile(
        new URL('cdp-path-probe.json', output),
        JSON.stringify({ ...result, expectedHashMatches: result.sha256 === expected }, null, 2)
    );
}
function chromePid() {
    try {
        return adb('shell', 'pidof', 'com.android.chrome').trim();
    } catch {
        return '';
    }
}
function assertOriginalChromeProcess() {
    const actual = chromePid();
    assert.ok(actual, 'Original Android Chrome main process no longer available');
    assert.equal(
        actual,
        originalChromePid,
        'Android Chrome process changed; no session recovery attempted'
    );
}
async function pickerDiagnostics(name) {
    const result = { name, expectedTarget: targetId, targetCrashed };
    try {
        const res = await fetch('http://127.0.0.1:9222/json/list', {
            signal: AbortSignal.timeout(3000)
        });
        result.targets = (await res.json())
            .filter((t) => t.type === 'page')
            .map((t) => ({
                id: t.id,
                local: t.url.startsWith(origin + '/')
            }));
    } catch (error) {
        result.targetsError = error.message;
    }
    result.chromePids = chromePid() || 'unavailable';
    try {
        result.sessionMatches = await callPage(
            'function(marker){return window.qaSessionMarker===marker;}',
            [sessionMarker],
            3000
        );
    } catch (error) {
        result.sessionError = error.message;
    }
    console.log('Native picker session diagnostic: ' + JSON.stringify(result));
    return result;
}
async function file(name) {
    await dismissChromeNotice();
    const before = await pickerDiagnostics(name);
    assert.equal(before.sessionMatches, true, 'Android browser document must remain unchanged');
    assert.equal(before.targetCrashed, false);
    assertOriginalChromeProcess();
    await callPage(
        `function(selector){window.qaSelected=null;window.qaSelectionObserved=false;document.querySelector('#status').textContent='QA native image selection pending';const input=document.querySelector(selector);if(!input)throw Error('Image input missing');input.addEventListener('change',async event=>{const f=event.target.files[0];if(!f)return;window.qaSelectionObserved=true;const result={name:f.name,size:f.size,inputHadValue:!!input.value};const digest=async bytes=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('');try{const firstRead=f.arrayBuffer();result.sha256=await digest(await firstRead);}catch(e){result.readError=e.name;}result.inputClearedBeforeSecondRead=input.value==='';try{result.sha256AfterReset=await digest(await f.arrayBuffer());}catch(e){result.afterResetReadError=e.name;}try{const bitmap=await createImageBitmap(f);result.bitmap=[bitmap.width,bitmap.height];bitmap.close();}catch(e){result.bitmapError=e.name;}window.qaSelected=result;},{capture:true,once:true});return true;}`,
        [imageSelector]
    );
    console.log('Open native Android picker for ' + name);
    await tap(sel(imageSelector));
    let clickedFile = false,
        choseMediaPicker = false,
        choseBrowse = false,
        openedMediaMenu = false,
        searchOpened = false,
        queryTyped = false,
        listViewChosen = false,
        selectionAttempts = 0,
        lastSelectedAt = 0,
        stableCardBounds = '',
        scrolls = 0,
        folderOpened = false,
        rootOpened = false;
    let lastXml = '';
    let chromeUnavailable = 0;
    try {
        await until(
            async () => {
                assertOriginalChromeProcess();
                // Inspect native controls before calling CDP: Android Chrome can be
                // backgrounded while DocumentsUI is in the foreground.
                let tree;
                try {
                    tree = readUi();
                    lastXml = tree.xml;
                } catch {
                    if (clickedFile) {
                        try {
                            if (await evaluate('!!window.qaSelected')) return true;
                        } catch {}
                    }
                    return false;
                }
                const { nodes } = tree;
                const nativeNodes = nodes.filter(
                    (n) =>
                        /documentsui|photopicker|mediaprovider|providers\.media|intentresolver/.test(
                            n.pkg
                        ) ||
                        n.pkg === 'android' ||
                        n.pkg === 'com.android.chrome'
                );
                // Android 15 Chrome's observed chooser offers Camera / Camcorder /
                // Media picker. Choose Media picker, never either Camera action.
                const mediaPicker = labeled(
                    nativeNodes.filter((n) => n.pkg === 'com.android.intentresolver'),
                    ['Media picker']
                );
                if (mediaPicker && !choseMediaPicker && !clickedFile) {
                    console.log('Native picker: Media picker (Android intent resolver)');
                    nativeTap(mediaPicker);
                    choseMediaPicker = true;
                    return false;
                }
                // Android Photo Picker can forward ACTION_GET_CONTENT to DocumentsUI,
                // where original filenames are available. Never choose by thumbnail.
                // https://android.googlesource.com/platform/packages/providers/MediaProvider/+/master/src/com/android/providers/media/photopicker/PhotoPickerActivity.java
                const chooseFiles = labeled(nativeNodes, [
                    'Files',
                    'Browse',
                    'Browse…',
                    'Browse...'
                ]);
                if (chooseFiles && !clickedFile && !choseBrowse) {
                    console.log('Native picker: ' + (chooseFiles.text || chooseFiles.desc));
                    nativeTap(chooseFiles);
                    choseBrowse = true;
                    return false;
                }
                const mediaNodes = nativeNodes.filter((n) =>
                    /photopicker|mediaprovider|providers\.media/.test(n.pkg)
                );
                const mediaMenu = mediaNodes.find(
                    (n) => n.desc === 'More options' || /id\/(?:overflow|menu_more)$/.test(n.id)
                );
                if (mediaMenu && !openedMediaMenu && !choseBrowse && !clickedFile) {
                    console.log('Native picker: open media picker menu');
                    nativeTap(mediaMenu);
                    openedMediaMenu = true;
                    return false;
                }
                // Android DocumentsUI's real document title uses android:id/title
                // (GridDocumentHolder/ListDocumentHolder). Exclude the search
                // input/history text, which can equal the requested filename.
                // https://android.googlesource.com/platform/packages/apps/DocumentsUI/+/752a86c6ca90209f808e042fa15bcf5f8fa5d07a/src/com/android/documentsui/dirlist/GridDocumentHolder.java
                const exact = nativeNodes.find(
                    (n) =>
                        /documentsui/.test(n.pkg) &&
                        /(?:^|:)id\/title$/.test(n.id) &&
                        (n.text === name || n.desc === name)
                );
                const card = documentCard(nativeNodes, exact);
                const cardBounds = card?.bounds.join(',');
                if (card && !clickedFile) {
                    // A new search can present a cached row during transition.
                    // Require the same clickable card geometry on two fresh XML
                    // snapshots before the tap.
                    if (stableCardBounds !== cardBounds) {
                        stableCardBounds = cardBounds;
                        return false;
                    }
                    console.log('Native picker: selecting ' + name + ' by clickable item_root');
                    nativeTap(card);
                    selectionAttempts++;
                    lastSelectedAt = Date.now();
                    clickedFile = true;
                    return false;
                }
                if (clickedFile) {
                    const confirm = nativeNodes.find(
                        (n) =>
                            /documentsui|photopicker|mediaprovider|providers\.media/.test(n.pkg) &&
                            /^(?:Open|Select|Done|Add)(?: \(\d+\))?$/i.test(n.text || n.desc)
                    );
                    if (confirm) {
                        nativeTap(confirm);
                        return false;
                    }
                    // If DocumentsUI remains on the same non-selected card,
                    // the native tap did not complete. Retry only the identical
                    // fixture card, bounded to three taps; never bypass selection.
                    const docsForeground = tree.nodes.some((n) => /documentsui/.test(n.pkg));
                    if (docsForeground) {
                        if (
                            card &&
                            !card.selected &&
                            selectionAttempts < 3 &&
                            Date.now() - lastSelectedAt >= 3000
                        ) {
                            if (stableCardBounds !== cardBounds) {
                                stableCardBounds = cardBounds;
                                return false;
                            }
                            console.log(
                                'Native picker: retry same clickable item_root ' +
                                    name +
                                    ' (attempt ' +
                                    (selectionAttempts + 1) +
                                    ')'
                            );
                            nativeTap(card);
                            selectionAttempts++;
                            lastSelectedAt = Date.now();
                        }
                        return false;
                    }
                    // Only now ask Chrome whether selected File is available.
                    // A background renderer may be temporarily inaccessible.
                    if (targetCrashed)
                        throw Error(
                            'Android Chrome original renderer crashed during native picker'
                        );
                    if (tree.nodes.some((n) => n.pkg === 'com.android.chrome')) {
                        let session;
                        try {
                            session = await callPage(
                                'function(marker){return {matches:window.qaSessionMarker===marker,selected:!!window.qaSelected};}',
                                [sessionMarker],
                                3000
                            );
                        } catch (error) {
                            chromeUnavailable++;
                            console.log('Waiting for Chrome after native picker: ' + error.message);
                            if (chromeUnavailable >= 3) {
                                throw Error(
                                    'Original Android Chrome renderer unavailable after native picker; no session recovery attempted'
                                );
                            }
                            return false;
                        }
                        chromeUnavailable = 0;
                        assert.equal(
                            session.matches,
                            true,
                            'Android Chrome document state was lost after native picker'
                        );
                        if (session.selected) return true;
                    }
                    return false;
                }
                // The prior observed Android DocumentsUI grid contained all
                // nine files, but utf8.png was below the visible portion.
                // Search by exact fixture name (observed Search resource ID)
                // rather than depending on thumbnail count or scroll position.
                const docNodes = nativeNodes.filter((n) => /documentsui/.test(n.pkg));
                const searchField = docNodes.find(
                    (n) =>
                        n.clazz === 'android.widget.EditText' || /id\/search_src_text$/.test(n.id)
                );
                if (searchField && !queryTyped) {
                    searchOpened = true;
                    console.log('Native picker: enter filename search ' + name);
                    nativeTap(searchField);
                    // A later selection can reopen DocumentsUI with its prior
                    // search retained. Clear only actual previously entered
                    // fixture names; never guess what a hint represents.
                    if (/^[a-z0-9_]+\.png$/i.test(searchField.text)) {
                        adb(
                            'shell',
                            'input',
                            'keyevent',
                            '123',
                            ...Array.from({ length: searchField.text.length }, () => '67')
                        );
                    }
                    adb('shell', 'input', 'text', name);
                    adb('shell', 'input', 'keyevent', '66');
                    queryTyped = true;
                    return false;
                }
                const inFixtureFolder =
                    folderOpened ||
                    docNodes.some((n) => n.text === 'sites-qr-tests' && n.id === '');
                const search =
                    docNodes.find((n) => /id\/option_menu_search$/.test(n.id)) ||
                    labeled(docNodes, ['Search']);
                if (inFixtureFolder && search && !searchOpened) {
                    console.log('Native picker: search in fixture folder');
                    nativeTap(search);
                    searchOpened = true;
                    return false;
                }
                // List mode is an alternate filename-preserving view, not an
                // acceptance shortcut. Still require the exact File hash.
                const listView =
                    docNodes.find((n) => /id\/sub_menu_list$/.test(n.id)) ||
                    labeled(docNodes, ['List view']);
                if (inFixtureFolder && !searchOpened && listView && !listViewChosen) {
                    console.log('Native picker: list view');
                    nativeTap(listView);
                    listViewChosen = true;
                    return false;
                }
                const folder = labeled(nativeNodes, ['sites-qr-tests']);
                if (folder && !folderOpened) {
                    console.log('Native picker: open fixture folder');
                    nativeTap(folder);
                    folderOpened = true;
                    return false;
                }
                const downloads = labeled(nativeNodes, ['Downloads', 'Download']);
                if (downloads && !rootOpened) {
                    console.log('Native picker: open Downloads');
                    nativeTap(downloads);
                    rootOpened = true;
                    return false;
                }
                const roots =
                    nativeNodes.find(
                        (n) =>
                            /(?:^|:)id\/(?:roots_toolbar|navigation_button)$/.test(n.id) && n.desc
                    ) ||
                    nativeNodes.find(
                        (n) =>
                            /Show roots|Open navigation drawer/i.test(n.desc) ||
                            /toolbar.*navigation/.test(n.id)
                    );
                if (roots && !rootOpened) {
                    nativeTap(roots);
                    return false;
                }
                const list = nativeNodes.find(
                    (n) => n.scrollable && n.bounds && /documentsui/.test(n.pkg)
                );
                if (list && scrolls < 3 && !searchOpened) {
                    console.log('Native picker: scroll filename list');
                    const [x1, y1, x2, y2] = list.bounds;
                    const x = Math.round((x1 + x2) / 2),
                        start = Math.round(y1 + (y2 - y1) * 0.8),
                        end = Math.round(y1 + (y2 - y1) * 0.2);
                    adb(
                        'shell',
                        'input',
                        'swipe',
                        String(x),
                        String(start),
                        String(x),
                        String(end),
                        '300'
                    );
                    scrolls += 1;
                }
                return false;
            },
            'native Android DocumentsUI selection of ' + name,
            120000
        );
    } catch (error) {
        await writeFile(new URL('native-picker-last.xml', output), lastXml);
        const after = await pickerDiagnostics(name);
        await writeFile(
            new URL('native-picker-session-failure.json', output),
            JSON.stringify({ before, after }, null, 2)
        );
        throw error;
    }
    assert.equal(
        await callPage('function(marker){return window.qaSessionMarker===marker;}', [
            sessionMarker
        ]),
        true,
        'Android original document must survive selection'
    );
    const result = await evaluate('window.qaSelected');
    const bytes = await readFile(fixture(name));
    console.log('Native picker File/bitmap diagnostic: ' + JSON.stringify(result));
    assert.equal(result.name, name, 'Android picker returned unexpected file');
    assert.equal(result.size, bytes.length, 'Android picker File size');
    assert.equal(
        result.sha256,
        createHash('sha256').update(bytes).digest('hex'),
        'Android picker File bytes: ' + JSON.stringify(result)
    );
    assert.equal(
        result.sha256AfterReset,
        createHash('sha256').update(bytes).digest('hex'),
        'Android picker File bytes after input reset'
    );
    assert.ok(
        result.bitmap?.every((d) => d > 0),
        'Android picker bitmap must decode'
    );
    const diagnostic = await evaluate("document.querySelector('#status').textContent");
    console.log(
        'Native picker byte match: ' + name + ' (' + bytes.length + ' bytes), status: ' + diagnostic
    );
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
    const data = (await readFile(fixture(name))).toString('base64');
    await callPage(
        'async function(data){const image=new Image();image.src="data:image/png;base64,"+data;await image.decode();window.qaImage=image;return true;}',
        [data]
    );
}
async function installCanvasCamera() {
    await evaluate(`(()=>{window.qaCameraCalls=0;
      navigator.mediaDevices.getUserMedia=async()=>{window.qaCameraCalls++;
        const canvas=document.createElement('canvas');canvas.width=canvas.height=512;
        const ctx=canvas.getContext('2d');ctx.imageSmoothingEnabled=false;
        const draw=()=>{ctx.fillStyle='#fff';ctx.fillRect(0,0,512,512);const img=window.qaImage;if(img)ctx.drawImage(img,Math.floor((512-img.naturalWidth)/2),Math.floor((512-img.naturalHeight)/2));};
        draw();const stream=canvas.captureStream(5);const track=stream.getVideoTracks()[0];
        window.qaTracks.push(track);window.qaCurrentStream=stream;
        const timer=setInterval(()=>{if(track.readyState==='ended'){clearInterval(timer);return;}draw();},100);
        return stream;};return true;})()`);
}
const liveCount = (n) => text('#liveImportProgress', '取り込み候補 ' + n + ' 件');
async function assertLiveStream(calls) {
    assert.equal(
        await callPage(
            "function(calls){return window.qaCameraCalls===calls&&document.querySelector('video').srcObject===window.qaCurrentStream&&window.qaCurrentStream.getVideoTracks().every(t=>t.readyState==='live')&&!document.querySelector('#importLiveStop').disabled;}",
            [calls]
        ),
        true
    );
}

try {
    await cdp('Page.enable');
    await cdp('Runtime.enable');
    await cdp('Inspector.enable');
    originalChromePid = chromePid();
    assert.ok(/^\d+$/.test(originalChromePid), 'Expected one Android Chrome main process');
    console.log('Android Chrome initial main process: ' + originalChromePid);
    await dismissChromeNotice();
    await text('#nav', 'お薬手帳');
    await callPage('function(marker){window.qaSessionMarker=marker;return true;}', [sessionMarker]);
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
    await dismissChromeNotice();
    try {
        await probeDirectFile();
    } catch (error) {
        console.log('CDP pathname probe could not complete: ' + error.message);
        await writeFile(
            new URL('cdp-path-probe.json', output),
            JSON.stringify({ probeFailure: error.message }, null, 2)
        );
        // The native picker test remains mandatory and unaffected.
        try {
            await evaluate("document.querySelector('#qaPathProbe')?.remove();true");
        } catch {}
    }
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
    assert.equal(
        await callPage(
            "function(label){return [...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')===label||b.textContent.trim()===label)?.disabled;}",
            ['解析・確認']
        ),
        true
    );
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
        'PASS Android native file picker: byte-level input, decode, duplicate, next, analysis, clear, out-of-order structured append, Shift_JIS'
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
    // Continuous synthetic MediaStream: change pixels without re-opening
    // getUserMedia or replacing the MediaStream. Optical capture is separate.
    await supplyFrame('utf8.png');
    await installCanvasCamera();
    await tap(sel('#importLiveCamera'));
    await liveCount(1);
    await assertLiveStream(1);
    await status('読み取り済みのQRです');
    await liveCount(1);
    await assertLiveStream(1);
    await supplyFrame('second.png');
    await liveCount(2);
    await assertLiveStream(1);
    // Stopping is explicit; retain both candidates for analysis.
    await shot('continuous-camera-two-qr');
    await stop();
    await count(2);
    await tap(button('解析・確認'));
    await status('解析完了');
    await text('#page', '架空錠A');
    await text('#page', '架空錠X');
    await clearCandidates();
    // Reverse-order Structured Append in the same stream; duplicate part
    // neither advances nor creates a candidate. Complete before explicit stop.
    await supplyFrame('sa_utf_8_2.png');
    await tap(sel('#importLiveCamera'));
    await text('#liveImportProgress', 'QR連結 1 / 2');
    await liveCount(0);
    await status('読み取り済みのQRです');
    await liveCount(0);
    await assertLiveStream(2);
    await supplyFrame('sa_utf_8_1.png');
    await liveCount(1);
    await assertLiveStream(2);
    await stop();
    await count(1);
    await tap(button('解析・確認'));
    await status('解析完了');
    await text('#page', '架空錠A');
    await clearCandidates();
    // Cancellation during pending getUserMedia: the late stream must be
    // immediately released and cannot update the import candidates.
    await evaluate(`navigator.mediaDevices.getUserMedia=()=>new Promise(resolve=>{window.qaReleaseLate=()=>{const canvas=document.createElement('canvas');canvas.width=canvas.height=32;
       const stream=canvas.captureStream(1);window.qaTracks.push(...stream.getTracks());resolve(stream);};});true`);
    await tap(sel('#importLiveCamera'));
    await until(
        () => evaluate('typeof window.qaReleaseLate==="function"'),
        'pending camera request'
    );
    await tap(sel('#importLiveStop'));
    await evaluate('window.qaReleaseLate();true');
    await until(
        () => evaluate("window.qaTracks.every(t=>t.readyState==='ended')"),
        'late stream release'
    );
    await count(0);
    assert.equal(
        await evaluate(
            "document.querySelector('.cameraPanel').hidden && !document.querySelector('#importLiveCamera').disabled"
        ),
        true
    );
    await evaluate('navigator.mediaDevices.getUserMedia=window.qaNative;true');
    console.log(
        'PASS simulated camera: deny, continuous independent QR and duplicate, reversed SA and duplicate, explicit stop retention/release, pending-request cancel/release'
    );
    // Disposable emulator only: request rotation through WindowManager and
    // require both the native display and real Chrome viewport to rotate.
    // No CDP device emulation; keep exact native no-overflow assertions.
    const windowCmd = (...args) => adb('shell', 'cmd', 'window', ...args).trim();
    const priorUser = windowCmd('user-rotation');
    const priorFixed = windowCmd('fixed-to-user-rotation');
    assert.match(priorUser, /^(?:free|lock [0-3])$/);
    assert.match(priorFixed, /^(?:default|enabled|disabled|enabled_if_no_auto_rotation)$/);
    const display = () => {
        const raw = adb('shell', 'dumpsys', 'window', 'displays');
        const section = raw
            .split(/(?=^\s*Display: mDisplayId=\d+\b)/m)
            .find((part) => /^\s*Display: mDisplayId=0\b/.test(part));
        const match = section?.match(/^\s*mRotation=(\d+)\b/m);
        return { raw, rotation: match ? Number(match[1]) : null };
    };
    const dimensions = () =>
        evaluate(
            '({width:innerWidth,height:innerHeight,screenWidth:screen.width,screenHeight:screen.height,angle:screen.orientation?.angle,type:screen.orientation?.type,visibility:document.visibilityState})'
        );
    async function rotationEvidence(name) {
        const native = display();
        await writeFile(new URL(`rotation-${name}.txt`, output), native.raw);
        const browser = await dimensions();
        const diagnostic = {
            rotation: native.rotation,
            user: windowCmd('user-rotation'),
            fixed: windowCmd('fixed-to-user-rotation'),
            browser
        };
        await writeFile(
            new URL(`rotation-${name}.json`, output),
            JSON.stringify(diagnostic, null, 2)
        );
        console.log('Rotation evidence', name, JSON.stringify(diagnostic));
        return { native, browser };
    }
    async function rotateAndCheck(rotation, name) {
        windowCmd('user-rotation', 'lock', String(rotation));
        await until(async () => {
            const actual = display().rotation;
            if (actual !== rotation) {
                await delay(700);
                return false;
            }
            const v = await dimensions();
            return (
                v.visibility === 'visible' &&
                (rotation === 1 ? v.width > v.height : v.width < v.height)
            );
        }, name + ' actual display and Chrome viewport');
        const { native, browser } = await rotationEvidence(name);
        assert.equal(native.rotation, rotation);
        assert.ok(rotation === 1 ? browser.width > browser.height : browser.width < browser.height);
        await noOverflow();
        await shot(name);
    }
    let rotationFailed = false;
    try {
        let commandHelp;
        try {
            commandHelp = windowCmd('help');
        } catch (error) {
            // Android 15 prints the command reference but exits 255 for help.
            // Reject absent/malformed command help; do not fail on that documented output.
            if (error.status !== 255 || typeof error.stdout !== 'string') throw error;
            commandHelp = error.stdout;
        }
        assert.match(commandHelp, /user-rotation/);
        assert.match(commandHelp, /fixed-to-user-rotation/);
        await writeFile(new URL('window-command-help.txt', output), commandHelp);
        await rotationEvidence('before');
        windowCmd('fixed-to-user-rotation', 'enabled');
        assert.equal(windowCmd('fixed-to-user-rotation'), 'enabled');
        await rotateAndCheck(0, 'initial-portrait');
        await rotateAndCheck(1, 'landscape');
        await rotateAndCheck(0, 'portrait');
        assertOriginalChromeProcess();
    } catch (error) {
        rotationFailed = true;
        try {
            await rotationEvidence('failure');
        } catch (diagError) {
            console.error('Rotation diagnostic failed', diagError.message);
        }
        try {
            await shot('rotation-failure');
        } catch {}
        throw error;
    } finally {
        const errors = [];
        try {
            windowCmd('user-rotation', ...priorUser.split(' '));
        } catch (error) {
            errors.push(error);
        }
        try {
            windowCmd('fixed-to-user-rotation', priorFixed);
        } catch (error) {
            errors.push(error);
        }
        if (errors.length) {
            console.error(
                'Rotation restore failed',
                errors.map((error) => error.message)
            );
            if (!rotationFailed) throw new AggregateError(errors, 'Rotation restore failed');
        }
    }
    console.log('PASS Android native viewport portrait/landscape, no horizontal overflow');
    console.log(
        'NOT TESTED: physical phone optical camera, actual OS/browser camera permission dialog, production auth/storage; iOS Safari.'
    );
} catch (error) {
    try {
        console.error(
            'Final app status:',
            await evaluate("document.querySelector('#status')?.textContent")
        );
        await shot('failure-page');
    } catch {}
    throw error;
} finally {
    // The CI browser target is disposable, but the CDP connection must close
    // before Node exits. Do not let a dead browser strand the entire job.
    console.log('Android browser harness: closing CDP socket');
    if (ws.readyState !== WebSocket.CLOSED) {
        let timer;
        try {
            await new Promise((resolve, reject) => {
                timer = setTimeout(() => reject(Error('CDP close handshake timed out')), 5000);
                ws.addEventListener('close', resolve, { once: true });
                ws.close();
            });
        } catch (error) {
            // Node's WebSocket exposes no force-terminate API. A stuck closing
            // socket is a harness failure, not a test success.
            const { writeSync } = await import('node:fs');
            writeSync(2, error.message + '\n');
            process.exit(1);
        } finally {
            clearTimeout(timer);
        }
    }
    console.log('Android browser harness: CDP socket closed');
}
