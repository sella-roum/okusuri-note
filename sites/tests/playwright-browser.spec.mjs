import { test as base, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { startPreview } from './playwright-preview.mjs';

const fixtures = new URL('../../tests/fixtures/qr/', import.meta.url);
const fixture = (name) => fileURLToPath(new URL(name, fixtures));
const pages = ['今日', 'お薬手帳', '在庫', '服薬履歴', '設定'];
const test = base.extend({
    preview: async ({}, use) => {
        const preview = await startPreview();
        try {
            await use(preview);
        } finally {
            await preview.close();
        }
    }
});

const nav = (page, name) => page.getByRole('navigation').getByRole('button', { name, exact: true });
const status = (page) => page.locator('#status');
const files = (page) => page.getByLabel('QR画像・CSVファイル');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const candidates = (page, count) =>
    expect(page.getByText('取り込み候補 ' + count + ' 件', { exact: true })).toBeVisible();
const stockCard = (page, name) =>
    page.locator('.card').filter({ has: page.getByRole('heading', { name, exact: true }) });
async function open(page, preview) {
    await page.goto(preview.origin);
    await expect(page.getByRole('heading', { name: 'お薬手帳', exact: true })).toBeVisible();
    await expect(nav(page, '今日')).toBeVisible();
}
async function importPage(page) {
    await nav(page, 'お薬手帳').click();
    await button(page, 'QR / CSV 取り込み').click();
    await expect(files(page)).toBeVisible();
}
async function readQr(page, filename, count) {
    await files(page).setInputFiles(fixture(filename));
    await expect(status(page)).toHaveText('読み取り完了：' + count + '件');
    await candidates(page, count);
}
async function noOverflow(page) {
    const bounds = await page.evaluate(() => ({
        visible: document.documentElement.clientWidth,
        document: document.documentElement.scrollWidth,
        body: document.body.scrollWidth,
        dialog: document.querySelector('dialog[open]')?.scrollWidth ?? 0,
        dialogWidth: document.querySelector('dialog[open]')?.clientWidth ?? 0
    }));
    expect(bounds.document).toBeLessThanOrEqual(bounds.visible);
    expect(bounds.body).toBeLessThanOrEqual(bounds.visible);
    expect(bounds.dialog).toBeLessThanOrEqual(bounds.dialogWidth);
}

test('root source QR fixtures retain their pinned bytes', async () => {
    const hashes = {
        'utf8.png': 'cf09e37059987ae51c01b7138d556d9dce74314ff2a1ebec3b6fcb85b6be7d2f',
        'second.png': '616663b1fddbfa550d27a142de70c6044d90bac20f923434affad4d7c2928cff',
        'sa_utf_8_1.png': '849aed522348551f8bfa601a6bb8b7ad8ee8313f85a27629865e3244a14d79a2',
        'sa_utf_8_2.png': '3871ee40793d0ef4b3fd22e327eb43aca192e44aaf34a3fa5cc8a2da9790b467'
    };
    for (const [name, hash] of Object.entries(hashes)) {
        expect(
            createHash('sha256')
                .update(readFileSync(fixture(name)))
                .digest('hex')
        ).toBe(hash);
    }
});

test('real image QR import, dedup, stock, undo and persistence across contexts', async ({
    page,
    browser,
    preview
}) => {
    await open(page, preview);
    await importPage(page);
    await readQr(page, 'utf8.png', 1);
    await readQr(page, 'utf8.png', 1);
    await button(page, '解析・確認').click();
    await expect(status(page)).toHaveText('解析完了');
    await expect(page.getByRole('heading', { name: 'JAHISTC08', exact: true })).toBeVisible();
    await expect(page.getByText('架空錠A 5mg', { exact: true })).toBeVisible();
    await expect(page.getByLabel('確認した実在庫（錠）').nth(0)).toHaveValue('21');
    await expect(page.getByLabel('確認した実在庫（錠）').nth(1)).toHaveValue('5');
    await button(page, 'このデータを登録').click();
    await expect(status(page)).toHaveText('数量と確認欄を確認してください');
    await page
        .getByRole('checkbox', { name: '調剤量・実残数・本人のデータであることを確認した' })
        .check();
    await button(page, 'このデータを登録').click();
    await expect(status(page)).toHaveText('保存しました');
    await nav(page, '在庫').click();
    const a = stockCard(page, '架空錠A 5mg'),
        b = stockCard(page, '架空錠B');
    await expect(a.locator('.big')).toHaveText('21 錠');
    await expect(b.locator('.big')).toHaveText('5 錠');
    // Populated stock and medication dialog on the narrow mobile layout.
    await page.setViewportSize({ width: 320, height: 568 });
    await noOverflow(page);
    await a.getByRole('button', { name: '服用を記録' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await noOverflow(page);
    await dialog.getByLabel('実際の数量（錠）').fill('2');
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect(dialog).not.toBeVisible();
    await expect(a.locator('.big')).toHaveText('19 錠');
    await page.reload();
    await nav(page, '在庫').click();
    await expect(a.locator('.big')).toHaveText('19 錠');
    await nav(page, '服薬履歴').click();
    await expect(page.getByText('架空錠A 5mg ／ 服用 2 錠', { exact: true })).toBeVisible();
    await button(page, 'この薬剤の記録を取り消す').click();
    await expect(dialog.getByRole('heading', { name: '記録を取り消す' })).toBeVisible();
    await dialog.getByRole('button', { name: '閉じる' }).click();
    await expect(button(page, 'この薬剤の記録を取り消す')).toBeVisible();
    await button(page, 'この薬剤の記録を取り消す').click();
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect(dialog).not.toBeVisible();
    await expect(
        page.getByText('架空錠A 5mg ／ 服用 2 錠 ／ 取消済み', { exact: true })
    ).toBeVisible();
    await nav(page, '在庫').click();
    await expect(a.locator('.big')).toHaveText('21 錠');
    await expect(b.locator('.big')).toHaveText('5 錠');
    // A new browser context cannot rely on prior localStorage.
    const context = await browser.newContext({ timezoneId: 'Asia/Tokyo' });
    try {
        const fresh = await context.newPage();
        await open(fresh, preview);
        await nav(fresh, '在庫').click();
        await expect(stockCard(fresh, '架空錠A 5mg').locator('.big')).toHaveText('21 錠');
        await expect(stockCard(fresh, '架空錠B').locator('.big')).toHaveText('5 錠');
    } finally {
        await context.close();
    }
});

test('multiple QR, structured append, cancellation and invalid input', async ({
    page,
    preview
}) => {
    await open(page, preview);
    await importPage(page);
    await files(page).setInputFiles([fixture('utf8.png'), fixture('second.png')]);
    await expect(status(page)).toHaveText('読み取り完了：2件');
    await candidates(page, 2);
    await readQr(page, 'utf8.png', 2);
    await button(page, '解析・確認').click();
    await expect(status(page)).toHaveText('解析完了');
    await expect(button(page, 'このデータを登録')).toHaveCount(2);
    page.once('dialog', (d) => d.dismiss());
    await button(page, '全クリア').click();
    await candidates(page, 2);
    page.once('dialog', (d) => d.accept());
    await button(page, '全クリア').click();
    await candidates(page, 0);
    await expect(button(page, 'このデータを登録')).toHaveCount(0);
    await files(page).setInputFiles(fixture('sa_utf_8_1.png'));
    await expect(status(page)).toContainText('QR連結 1 / 2');
    await candidates(page, 0);
    await expect(button(page, '解析・確認')).toBeDisabled();
    await files(page).setInputFiles(fixture('sa_utf_8_2.png'));
    await expect(status(page)).toHaveText('読み取り完了：1件');
    await candidates(page, 1);
    page.once('dialog', (d) => d.accept());
    await button(page, '全クリア').click();
    await candidates(page, 0);
    await files(page).setInputFiles({
        name: 'invalid.png',
        mimeType: 'image/png',
        buffer: Buffer.from('invalid image fixture')
    });
    await expect(status(page)).toContainText('invalid.png:');
    await candidates(page, 0);
    await nav(page, '在庫').click();
    await expect(page.getByText('該当する在庫はありません。')).toBeVisible();
});

// New SA fixtures are fixed, independently generated matrices with an explicit
// original-data XOR parity. Render actual PNG pixels from the stored modules;
// neither mock QRSupport nor use ZXing results as expected payload.
const saCases = JSON.parse(
    readFileSync(new URL('./sa-modes-fixtures.json', import.meta.url), 'utf8')
).cases;
async function matrixFile(page, rows, filename) {
    expect(rows.length).toBeGreaterThanOrEqual(21);
    expect(rows.every((row) => row.length === rows.length && /^[01]+$/.test(row))).toBe(true);
    const uri = await page.evaluate((modules) => {
        const margin = 4,
            scale = 5,
            n = (modules.length + margin * 2) * scale;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = n;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, n, n);
        ctx.fillStyle = '#000';
        for (let y = 0; y < modules.length; y++)
            for (let x = 0; x < modules.length; x++)
                if (modules[y][x] === '1')
                    ctx.fillRect((x + margin) * scale, (y + margin) * scale, scale, scale);
        return canvas.toDataURL('image/png');
    }, rows);
    return {
        name: filename,
        mimeType: 'image/png',
        buffer: Buffer.from(uri.split(',')[1], 'base64')
    };
}
for (const name of [
    'numeric-only middle QR of JAHIS',
    'mixed Kanji + alphanumeric + byte Shift_JIS JAHIS',
    'multiple byte segments',
    'ECI UTF-8 26',
    'ECI Shift_JIS 20'
]) {
    test('SA mode regression (real PNG): ' + name, async ({ page, preview }) => {
        const fixture = saCases.find((c) => c.name === name);
        expect(fixture?.valid).toBe(true);
        expect(fixture?.parse).toBe(true);
        await open(page, preview);
        await importPage(page);
        const parts = await Promise.all(
            fixture.matrices.map((m, i) => matrixFile(page, m, 'sa-mixed-' + i + '.png'))
        );
        // Receive out of order and duplicate a non-final symbol.
        for (let i = parts.length - 1; i >= 0; i--) {
            await files(page).setInputFiles(parts[i]);
            const received = parts.length - i;
            if (received < parts.length) {
                await expect(status(page)).toContainText(
                    'QR連結 ' + received + ' / ' + parts.length
                );
                await candidates(page, 0);
                await expect(button(page, '解析・確認')).toBeDisabled();
                if (received === 1) {
                    await files(page).setInputFiles(parts[i]);
                    await expect(status(page)).toContainText('QR連結 1 / ' + parts.length);
                    await candidates(page, 0);
                }
            } else {
                await expect(status(page)).toHaveText('読み取り完了：1件');
                await candidates(page, 1);
            }
        }
        // The unmodified application RPC must receive the original CSV text
        // verbatim; preview then proves the server can parse the resulting data.
        const request = page.waitForRequest(
            (r) =>
                r.url() === preview.origin + '/api/rpc' &&
                r.method() === 'POST' &&
                r.postDataJSON().method === 'previewImport'
        );
        await button(page, '解析・確認').click();
        expect((await request).postDataJSON().args).toEqual([[fixture.text]]);
        await expect(status(page)).toHaveText('解析完了');
        await expect(page.getByRole('heading', { name: 'JAHISTC08', exact: true })).toBeVisible();
        await expect(button(page, 'このデータを登録')).toHaveCount(1);
    });
}
test('SA mode regression: invalid mixed-mode parity cannot create candidate', async ({
    page,
    preview
}) => {
    const fixture = saCases.find((c) => c.name === 'wrong group parity');
    expect(fixture?.valid).toBe(false);
    await open(page, preview);
    await importPage(page);
    const parts = await Promise.all(
        fixture.matrices.map((m, i) => matrixFile(page, m, 'sa-invalid-' + i + '.png'))
    );
    await files(page).setInputFiles(parts[0]);
    await expect(status(page)).toContainText('QR連結 1 / 2');
    await files(page).setInputFiles(parts[1]);
    await expect(status(page)).toContainText('QR連結のパリティが一致しません');
    await candidates(page, 0);
    await expect(button(page, '解析・確認')).toBeDisabled();
});

test('live camera permission denial leaves file input and retry usable', async ({
    page,
    preview
}) => {
    await open(page, preview);
    await importPage(page);
    await page.evaluate(() => {
        if (navigator.mediaDevices)
            navigator.mediaDevices.getUserMedia = async () => {
                throw new DOMException('test only', 'NotAllowedError');
            };
    });
    const available = await page.evaluate(() => !!navigator.mediaDevices?.getUserMedia);
    // This is an actual browser capability assertion; no media API means the
    // app must clearly disable live capture and retain the fallback.
    if (available) {
        await page.locator('#importLiveCamera').click();
        await expect(status(page)).toContainText('カメラの利用が拒否されました');
        await expect(page.locator('#importLiveCamera')).toBeEnabled();
    } else await expect(page.locator('#importLiveCamera')).toBeDisabled();
    await expect(files(page)).toBeEnabled();
    await candidates(page, 0);
});

// A genuine browser video pipeline fed by deterministic canvas pixels. This is
// only simulated capture; the Android harness separately calls native
// getUserMedia on virtual hardware and physical phones remain unverified.
test('live camera continuous scan, duplicate, SA reverse order and release (simulated stream)', async ({
    page,
    preview,
    browserName
}) => {
    await open(page, preview);
    await importPage(page);
    const supports = await page.evaluate(() => ({
        media: !!navigator.mediaDevices,
        canvas:
            typeof HTMLCanvasElement.prototype.captureStream === 'function' ||
            typeof HTMLCanvasElement.prototype.mozCaptureStream === 'function',
        generator:
            typeof VideoFrame === 'function' &&
            (typeof VideoTrackGenerator === 'function' ||
                typeof MediaStreamTrackGenerator === 'function')
    }));
    test.skip(
        !supports.media || (!supports.canvas && !supports.generator),
        'No genuine Canvas/VideoFrame MediaStream simulation in ' +
            browserName +
            '; continuous camera NOT VERIFIED in this engine'
    );
    const start = page.locator('#importLiveCamera'),
        stop = page.locator('#importLiveStop');
    const progress = page.locator('#liveImportProgress');
    const imageUrl = (name) =>
        'data:image/png;base64,' + readFileSync(fixture(name)).toString('base64');
    async function frame(name) {
        await page.evaluate(async (url) => {
            const image = new Image();
            image.src = url;
            await image.decode();
            window.qaLive.image = image;
        }, imageUrl(name));
    }
    async function active(calls) {
        expect(
            await page.evaluate(
                (n) =>
                    window.qaLive.calls === n &&
                    document.querySelector('video').srcObject === window.qaLive.stream &&
                    window.qaLive.stream.getVideoTracks().every((t) => t.readyState === 'live') &&
                    !document.querySelector('#importLiveStop').disabled,
                calls
            )
        ).toBe(true);
    }
    async function release() {
        await stop.click();
        await expect(page.locator('.cameraPanel')).toBeHidden();
        await expect(start).toBeEnabled();
        await expect
            .poll(() =>
                page.evaluate(() => window.qaLive.tracks.every((t) => t.readyState === 'ended'))
            )
            .toBe(true);
    }
    async function clear() {
        page.once('dialog', (d) => d.accept());
        await button(page, '全クリア').click();
        await candidates(page, 0);
    }
    // Observe actual playback rejections (without intercepting or altering their outcome).
    page.on('console', (message) => {
        if (message.text().startsWith('QA live stream:')) console.log(message.text());
    });
    await page.evaluate(() => {
        // Keep the WebIDL wrapper alive across WebKit document re-renders/GC.
        // Assigning only navigator.mediaDevices.getUserMedia can otherwise lose
        // the test-only expando on an unreferenced wrapper.
        const qa = (window.qaLive = {
            image: null,
            calls: 0,
            tracks: [],
            stream: null,
            mode: 'grant',
            resolveLate: null,
            media: navigator.mediaDevices
        });
        const play = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = async function () {
            try {
                return await play.call(this);
            } catch (error) {
                console.warn(
                    'QA live stream: play rejected ' +
                        error.name +
                        '; muted=' +
                        this.muted +
                        '; active=' +
                        navigator.userActivation?.isActive
                );
                throw error;
            }
        };
        qa.mockGetUserMedia = qa.media.getUserMedia = async () => {
            if (qa.mode === 'deny') throw new DOMException('test only', 'NotAllowedError');
            qa.calls++;
            console.log(
                'QA live stream: grant #' +
                    qa.calls +
                    '; activation=' +
                    navigator.userActivation?.isActive
            );
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 512;
            const ctx = canvas.getContext('2d');
            ctx.imageSmoothingEnabled = false;
            const draw = () => {
                ctx.fillStyle = '#fff';
                ctx.fillRect(0, 0, 512, 512);
                const image = qa.image;
                if (image)
                    ctx.drawImage(
                        image,
                        Math.floor((512 - image.naturalWidth) / 2),
                        Math.floor((512 - image.naturalHeight) / 2)
                    );
            };
            draw();
            let stream,
                track,
                writer = null,
                pumping = false;
            const capture = canvas.captureStream || canvas.mozCaptureStream;
            if (capture) {
                try {
                    stream = capture.call(canvas, 5);
                    track = stream.getVideoTracks()[0];
                } catch (error) {
                    console.warn('QA live stream: canvas capture rejected ' + error.name);
                    throw error;
                }
            } else {
                // Real VideoFrame-generator fallback, not a fake video object.
                const generator =
                    typeof VideoTrackGenerator === 'function'
                        ? new VideoTrackGenerator()
                        : new MediaStreamTrackGenerator({ kind: 'video' });
                track = generator.track || generator;
                writer = generator.writable.getWriter();
                stream = new MediaStream([track]);
            }
            qa.tracks.push(track);
            qa.stream = stream;
            let timer;
            const tick = async () => {
                if (track.readyState === 'ended') {
                    clearInterval(timer);
                    if (writer) void writer.close().catch(() => {});
                    return;
                }
                draw();
                if (writer && !pumping) {
                    pumping = true;
                    let frame;
                    try {
                        frame = new VideoFrame(canvas, {
                            timestamp: Math.round(performance.now() * 1000)
                        });
                        await writer.write(frame);
                    } catch (error) {
                        if (track.readyState === 'live') qa.generatorError = error.name;
                    } finally {
                        frame?.close();
                        pumping = false;
                    }
                }
            };
            timer = setInterval(() => void tick(), 100);
            void tick();
            if (qa.mode === 'pending')
                await new Promise((resolve) => {
                    qa.resolveLate = resolve;
                });
            return stream;
        };
    });
    async function assertMediaInjected() {
        expect(
            await page.evaluate(
                () =>
                    window.qaLive.media === navigator.mediaDevices &&
                    navigator.mediaDevices.getUserMedia === window.qaLive.mockGetUserMedia
            )
        ).toBe(true);
    }
    // Permission denial leaves rescan controls usable, without a candidate.
    await page.evaluate(() => {
        window.qaLive.mode = 'deny';
    });
    await assertMediaInjected();
    await start.click();
    await expect(status(page)).toContainText('カメラの利用が拒否されました');
    await expect(start).toBeEnabled();
    await candidates(page, 0);
    await page.evaluate(() => {
        window.qaLive.mode = 'grant';
    });
    // Two independent QR codes while holding one MediaStream.
    await frame('utf8.png');
    await assertMediaInjected();
    await start.click();
    await expect(progress).toContainText('取り込み候補 1 件');
    await active(1);
    await expect(status(page)).toContainText('読み取り済みのQRです');
    await expect(progress).toContainText('取り込み候補 1 件');
    await active(1);
    await frame('second.png');
    await expect(progress).toContainText('取り込み候補 2 件');
    await active(1);
    await release();
    await candidates(page, 2);
    const request = page.waitForRequest(
        (r) =>
            r.url() === preview.origin + '/api/rpc' &&
            r.method() === 'POST' &&
            r.postDataJSON().method === 'previewImport'
    );
    await button(page, '解析・確認').click();
    expect((await request).postDataJSON().args).toEqual([
        [readFileSync(fixture('utf8.txt'), 'utf8'), readFileSync(fixture('second.txt'), 'utf8')]
    ]);
    await expect(status(page)).toHaveText('解析完了');
    await expect(button(page, 'このデータを登録')).toHaveCount(2);
    await clear();
    // Reverse-order SA, duplicate part, then complete in one new stream.
    await frame('sa_utf_8_2.png');
    await assertMediaInjected();
    await start.click();
    await expect(progress).toContainText('QR連結 1 / 2');
    await expect(progress).toContainText('取り込み候補 0 件');
    await expect(status(page)).toContainText('読み取り済みのQRです');
    await active(2);
    await frame('sa_utf_8_1.png');
    await expect(progress).toContainText('取り込み候補 1 件');
    await active(2);
    await release();
    await candidates(page, 1);
    const saRequest = page.waitForRequest(
        (r) =>
            r.url() === preview.origin + '/api/rpc' &&
            r.method() === 'POST' &&
            r.postDataJSON().method === 'previewImport'
    );
    await button(page, '解析・確認').click();
    expect((await saRequest).postDataJSON().args).toEqual([
        [readFileSync(fixture('utf8.txt'), 'utf8')]
    ]);
    await expect(status(page)).toHaveText('解析完了');
    await clear();
    // Cancel while browser permission is pending does not retain a late stream.
    await page.evaluate(() => {
        window.qaLive.mode = 'pending';
    });
    await assertMediaInjected();
    await start.click();
    await expect
        .poll(() => page.evaluate(() => typeof window.qaLive.resolveLate === 'function'))
        .toBe(true);
    await stop.click();
    await page.evaluate(() => window.qaLive.resolveLate());
    await expect
        .poll(() =>
            page.evaluate(() => window.qaLive.tracks.every((t) => t.readyState === 'ended'))
        )
        .toBe(true);
    await expect(start).toBeEnabled();
    await candidates(page, 0);
});

for (const [width, height] of [
    [320, 568],
    [390, 844],
    [568, 320],
    [844, 390]
]) {
    test(
        'viewport ' + width + 'x' + height + ': no overflow and settings-only licenses',
        async ({ page, preview }) => {
            await page.setViewportSize({ width, height });
            await open(page, preview);
            for (const title of pages) {
                await nav(page, title).click();
                await expect(nav(page, title)).toHaveAttribute('aria-current', 'page');
                await noOverflow(page);
                const navHeights = await page
                    .getByRole('navigation')
                    .getByRole('button')
                    .evaluateAll((nodes) =>
                        nodes.map((node) => node.getBoundingClientRect().height)
                    );
                expect(navHeights.length).toBe(5);
                expect(Math.min(...navHeights)).toBeGreaterThanOrEqual(44);
                const licenses = page.getByRole('link', { name: /ZXing|ts-custom-error/ });
                if (title === '設定') {
                    await expect(licenses).toHaveCount(3);
                    for (const link of await licenses.all()) {
                        await expect(link).toBeVisible();
                        const url = await link.getAttribute('href');
                        const reply = await page.request.get(preview.origin + url);
                        expect(reply.ok()).toBe(true);
                        expect((await reply.text()).length).toBeGreaterThan(500);
                    }
                } else await expect(licenses).toHaveCount(0);
            }
            await importPage(page);
            await noOverflow(page);
            await expect(page.getByRole('link', { name: /ZXing|ts-custom-error/ })).toHaveCount(0);
            await nav(page, '在庫').click();
            await button(page, '薬剤を手動登録').click();
            await expect(page.getByRole('dialog')).toBeVisible();
            await noOverflow(page);
            await page.getByRole('dialog').getByRole('button', { name: '閉じる' }).click();
            await expect(page.getByRole('dialog')).not.toBeVisible();
        }
    );
}
