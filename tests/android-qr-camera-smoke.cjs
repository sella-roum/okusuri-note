'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const { html, BRIDGE } = require('./browser-common');
const { createBackend } = require('./browser-backend');

const logDir = process.env.QR_AUDIT_DIR || 'artifacts/android-camera-audit';
fs.mkdirSync(logDir, { recursive: true });
const summary = {};
const target = 'http://127.0.0.1:4188';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const adb = (args, encoding = 'utf8') => execFileSync('adb', args, { encoding, timeout: 18000 });
const shell = (...args) => adb(['shell', ...args]);
const foreground = () =>
    shell('dumpsys', 'activity', 'activities')
        .split('\n')
        .find((line) => /mResumedActivity|topResumedActivity/.test(line))
        ?.trim() || 'unknown';
function dump() {
    shell('uiautomator', 'dump', '/sdcard/qr-audit.xml');
    return adb(['exec-out', 'cat', '/sdcard/qr-audit.xml']);
}
function tapMatching(xml, wanted) {
    for (const node of xml.matchAll(/<node\b[^>]+>/g)) {
        const fields = ['text', 'content-desc', 'resource-id'].map((field) =>
            new RegExp(field + '="([^"]*)"').exec(node[0])?.[1]?.replaceAll('&amp;', '&')
        );
        const bounds = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node[0]);
        if (bounds && fields.some((s) => s && wanted.test(s))) {
            const [, x1, y1, x2, y2] = bounds.map(Number);
            if (x2 <= x1 || y2 <= y1) continue;
            shell('input', 'tap', String((x1 + x2) >> 1), String((y1 + y2) >> 1));
            return fields;
        }
    }
    return null;
}
function capture(name) {
    try {
        fs.writeFileSync(
            path.join(logDir, name + '.png'),
            adb(['exec-out', 'screencap', '-p'], null)
        );
        fs.writeFileSync(path.join(logDir, name + '.xml'), dump());
    } catch (e) {
        console.log('Capture error:', e.message);
    }
}
const open = () =>
    shell('am', 'start', '-a', 'android.intent.action.VIEW', '-d', target, 'com.android.chrome');

async function browserReady() {
    shell('input', 'keyevent', 'KEYCODE_WAKEUP');
    shell('wm', 'dismiss-keyguard');
    shell('settings', 'put', 'global', 'device_provisioned', '1');
    shell('settings', 'put', 'secure', 'user_setup_complete', '1');
    adb(['reverse', 'tcp:4188', 'tcp:4188']);
    adb(['forward', 'tcp:9222', 'localabstract:chrome_devtools_remote']);
    open();
    let browser;
    for (let i = 0; i < 24; i++) {
        const v = await fetch('http://127.0.0.1:9222/json/version', {
            signal: AbortSignal.timeout(1200)
        })
            .then(
                (r) => r.json(),
                () => null
            )
            .catch(() => null);
        if (v?.Browser && !browser) {
            summary.chrome = v.Browser;
            browser = await chromium
                .connectOverCDP('http://127.0.0.1:9222', { timeout: 7000 })
                .catch(() => null);
        }
        const page = browser
            ?.contexts()[0]
            ?.pages()
            .find((p) => p.url().startsWith(target));
        if (page && (await page.getByRole('heading', { name: '服薬予定' }).isVisible()))
            return { page, browser };
        try {
            const action = tapMatching(
                dump(),
                /^(Accept & continue|Use without (an )?account|Continue without (an )?account|No thanks|Not now|Skip|Got it|Don.t turn on|Continue as guest|com\.android\.chrome:id\/(terms_accept|negative_button|fre_dismiss_button))$/i
            );
            if (action) console.log('Chrome first-run step:', action.find(Boolean));
            else if (i % 4 === 3) open();
        } catch (_) {}
        await sleep(1000);
    }
    throw Error('Chrome did not reach the isolated test page: ' + foreground());
}

function mockServer() {
    const rpc = createBackend(true);
    const wrapped = html(BRIDGE, path.resolve('artifacts/gas-source/src')).replace(
        '<head>',
        '<head><script>window.bridge = async (name,args) => (await fetch("/mock", {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name,args})})).json();</script>'
    );
    return createServer(async (req, res) => {
        if (req.method === 'POST' && req.url === '/mock') {
            let raw = '';
            for await (const part of req) raw += part;
            try {
                const { name, args } = JSON.parse(raw);
                assert(
                    [
                        'getData',
                        'getBook',
                        'getHistory',
                        'operationStatus',
                        'previewImport'
                    ].includes(name)
                );
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(rpc(name, args)));
            } catch (_) {
                res.writeHead(400).end('{}');
            }
            return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' });
        res.end(wrapped);
    });
}

async function enterCamera(page, variant) {
    if (variant) {
        await page.locator('input[type=file]').evaluate((el) => {
            el.accept = 'image/*';
            el.removeAttribute('multiple');
            el.setAttribute('capture', 'environment');
        });
    }
    const opening = page
        .locator('input[type=file]')
        .click({ timeout: 6000 })
        .catch(() => {});
    for (let i = 0; i < 9; i++) {
        try {
            const f = foreground();
            if (/camera(?!.*com\.android\.chrome)/i.test(f)) {
                await opening;
                return true;
            }
            const xml = dump();
            if (
                tapMatching(
                    xml,
                    /^(Camera|Take photo|Take picture|While using the app|Only this time|Allow)$/i
                )
            ) {
                console.log('Chose native camera or granted camera permission to emulator');
            } else if (
                /com\.android\.documentsui|com\.google\.android\.documentsui/.test(f) ||
                /id="[^"]*documentsui/.test(xml)
            ) {
                if (!variant && i >= 2) {
                    capture('02-original-picker');
                    shell('input', 'keyevent', 'KEYCODE_BACK');
                    await opening;
                    return false;
                }
            }
        } catch (e) {
            console.log('Opening camera:', e.message);
        }
        await sleep(500);
    }
    shell('input', 'keyevent', 'KEYCODE_BACK');
    await opening;
    return false;
}

async function shoot(page) {
    capture('03-camera');
    let shutter = false;
    for (let i = 0; i < 8; i++) {
        const xml = dump();
        if (
            tapMatching(
                xml,
                /^(While using the app|Only this time|Allow|Turn on|No thanks|Got it|OK)$/i
            )
        ) {
            await sleep(750);
            continue;
        }
        if (/Take (photo|picture)|shutter|capture_button/i.test(xml)) capture('03-before-shutter');
        if (tapMatching(xml, /Take (photo|picture)|shutter|capture_button/i)) {
            shutter = true;
            break;
        }
        await sleep(600);
    }
    if (!shutter) shell('input', 'keyevent', 'KEYCODE_CAMERA');
    for (let i = 0; i < 14; i++) {
        if (await page.evaluate(() => Boolean(window.auditFile))) return;
        try {
            if (
                tapMatching(
                    dump(),
                    /^(Done|OK|Use photo|Accept|Confirm)$|:id\/(done_button|review_done|btn_done)/i
                )
            )
                console.log('Accepted the camera capture');
        } catch (_) {}
        await sleep(850);
    }
    throw Error('No image file returned from the Android camera activity: ' + foreground());
}

async function run() {
    console.log('Synthetic Android audit:', shell('getprop', 'ro.build.version.release').trim());
    summary.android = shell('getprop', 'ro.build.version.release').trim();
    const server = mockServer();
    server.listen(4188, '127.0.0.1');
    await once(server, 'listening');
    let browser;
    try {
        const ready = await browserReady();
        browser = ready.browser;
        const p = ready.page;
        await p.getByRole('button', { name: 'QR / CSV 取り込み', exact: true }).click();
        await p.getByText(/QR読み取り方式：同梱ZXing/).waitFor();
        await p.evaluate(() => {
            document.addEventListener(
                'change',
                (e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                        window.auditPhoto = f;
                        window.auditFile = { name: f.name, bytes: f.size, type: f.type };
                    }
                },
                true
            );
        });
        capture('01-import');
        summary.originalPickerOpenedCamera = await enterCamera(p, false);
        if (!summary.originalPickerOpenedCamera) {
            console.log(
                'Original picker did not expose a camera. Trying image-only capture as a diagnostic variant.'
            );
            assert(
                await enterCamera(p, true),
                'Neither the original picker nor the image-only variant opened a camera'
            );
        }
        await shoot(p);
        summary.photo = await p.evaluate(() => window.auditFile);
        const actualPhoto = await p.evaluate(
            () =>
                new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(String(reader.result).split(',')[1]);
                    reader.onerror = () => reject(reader.error);
                    reader.readAsDataURL(window.auditPhoto);
                })
        );
        fs.writeFileSync(
            path.join(logDir, 'synthetic-camera-capture.jpg'),
            Buffer.from(actualPhoto, 'base64')
        );
        console.log('Android camera returned:', JSON.stringify(summary.photo));
        await p
            .locator('#status')
            .getByText(/読み取り完了|QRコードを検出|画像を開け|読み取り非対応/)
            .waitFor({ timeout: 25000 });
        summary.importStatus = await p.locator('#status').textContent();
        console.log('Android app result:', summary.importStatus);
        capture('04-result');
        if (summary.importStatus === '読み取り完了：1件') {
            await p.getByRole('button', { name: '解析・確認', exact: true }).click();
            await p.getByText('解析完了', { exact: true }).waitFor({ timeout: 15000 });
            summary.previewReached = true;
            capture('05-preview');
        } else {
            // Same Android Chrome and decoder; only the input changes to the original synthetic file.
            await p.locator('input[type=file]').setInputFiles({
                name: 'synthetic-control.png',
                mimeType: 'image/png',
                buffer: fs.readFileSync('tests/fixtures/qr/utf8.png')
            });
            await p
                .locator('#status')
                .filter({
                    hasText:
                        /読み取り完了|synthetic-control\.png: .*QR|synthetic-control\.png: .*画像を開け/
                })
                .waitFor({ timeout: 25000 });
            summary.originalFileControlStatus = await p.locator('#status').textContent();
            console.log('Original synthetic file control:', summary.originalFileControlStatus);
            capture('05-original-file-control');
        }
        assert.equal(summary.importStatus, '読み取り完了：1件');
        assert(summary.previewReached);
        assert(
            summary.originalPickerOpenedCamera,
            'QR decoding worked only through the image-only camera variant; original picker did not expose a camera'
        );
    } finally {
        await browser?.close().catch(() => {});
        server.close();
    }
}
run()
    .catch((e) => {
        summary.error = e.message;
        console.error(e);
        capture('failure');
        process.exitCode = 1;
    })
    .finally(() => {
        fs.writeFileSync(path.join(logDir, 'summary.json'), JSON.stringify(summary, null, 2));
        console.log('Android camera audit summary:', JSON.stringify(summary));
    });
