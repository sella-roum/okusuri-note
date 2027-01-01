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
        try { await use(preview); } finally { await preview.close(); }
    }
});

const nav = (page, name) => page.getByRole('navigation').getByRole('button', { name, exact: true });
const status = (page) => page.locator('#status');
const files = (page) => page.getByLabel('QR画像・CSVファイル');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const candidates = (page, count) => expect(page.getByText('取り込み候補 ' + count + ' 件', { exact: true })).toBeVisible();
const stockCard = (page, name) => page.locator('.card').filter({ has: page.getByRole('heading', { name, exact: true }) });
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
        expect(createHash('sha256').update(readFileSync(fixture(name))).digest('hex')).toBe(hash);
    }
});

test('real image QR import, dedup, stock, undo and persistence across contexts', async ({ page, browser, preview }) => {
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
    await page.getByRole('checkbox', { name: '調剤量・実残数・本人のデータであることを確認した' }).check();
    await button(page, 'このデータを登録').click();
    await expect(status(page)).toHaveText('保存しました');
    await nav(page, '在庫').click();
    const a = stockCard(page, '架空錠A 5mg'), b = stockCard(page, '架空錠B');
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
    await expect(page.getByText('架空錠A 5mg ／ 服用 2 錠 ／ 取消済み', { exact: true })).toBeVisible();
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
    } finally { await context.close(); }
});

test('multiple QR, structured append, cancellation and invalid input', async ({ page, preview }) => {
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
        name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('invalid image fixture')
    });
    await expect(status(page)).toContainText('invalid.png:');
    await candidates(page, 0);
    await nav(page, '在庫').click();
    await expect(page.getByText('該当する在庫はありません。')).toBeVisible();
});

for (const [width, height] of [[320, 568], [390, 844], [568, 320], [844, 390]]) {
    test('viewport ' + width + 'x' + height + ': no overflow and settings-only licenses', async ({ page, preview }) => {
        await page.setViewportSize({ width, height });
        await open(page, preview);
        for (const title of pages) {
            await nav(page, title).click();
            await expect(nav(page, title)).toHaveAttribute('aria-current', 'page');
            await noOverflow(page);
            const navHeights = await page.getByRole('navigation').getByRole('button').evaluateAll((nodes) =>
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
    });
}
