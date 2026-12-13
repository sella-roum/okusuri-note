const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
    ROOT,
    MOCK,
    BRIDGE,
    html,
    withPage,
    button,
    heading,
    text,
    label
} = require('./browser-common');
const { createBackend } = require('./browser-backend');
const fixture = path.join(ROOT, 'tests/fixtures/qr');
const read = (f, dir = fixture) => fs.readFileSync(path.join(dir, f), 'utf8');
const deployment = path.join(ROOT, 'artifacts/gas-source/src');
const load = async (p, mock = MOCK) => p.setContent(html(mock));
const show = async (l) => {
    await l.waitFor();
    assert(await l.isVisible());
};
const noOverflow = async (p) =>
    assert(await p.evaluate('document.documentElement.scrollWidth <= innerWidth'));
async function smoke(browser) {
    await withPage(
        browser,
        { hasTouch: true, isMobile: browser.browserType().name() !== 'firefox' },
        async (p) => {
            await load(p);
            await show(heading(p, '服薬予定'));
            await button(p, '記録').click();
            await show(heading(p, '服薬記録'));
            await p.locator('dialog input[type=datetime-local]').fill('2026-12-12T08:23');
            await button(p, '保存').click();
            await show(text(p, '服用済'));
            await button(p, '在庫').click();
            await show(text(p, '20 錠').first());
            await button(p, '服薬履歴').click();
            await show(text(p, '2026-12-12 08:23'));
            await button(p, 'お薬手帳').click();
            await button(p, 'QR / CSV 取り込み').click();
            await p
                .getByRole('textbox', { name: 'QRの内容またはCSVを貼り付け' })
                .fill('JAHISTC08,1\n911,12345678901234,2,1');
            await button(p, '文字列を追加').click();
            await button(p, '解析・確認').click();
            await show(text(p, '分割 1 / 2（ID 12345678901234）'));
            for (const tab of ['お薬手帳', '設定', '今日']) await button(p, tab).click();
            await noOverflow(p);
        }
    );
}
async function safeActions(browser) {
    const mock = MOCK.replace('lots:[mockLot]', 'lots:[]');
    await withPage(browser, { viewport: { width: 320, height: 568 } }, async (p) => {
        await load(p, mock);
        await show(heading(p, 'お薬手帳を始める'));
        const gap = async (scope, first, second) => {
            const a = await button(scope, first).boundingBox();
            const b = await button(scope, second).boundingBox();
            assert(a && b);
            assert(Math.max(b.y - a.y - a.height, b.x - a.x - a.width) >= 7.9);
        };
        await gap(p, 'QR / CSV 取り込み', '薬剤を手動登録');
        await button(p, '設定').click();
        await gap(p, '保存結果を確認', '未確定操作を解除');
        const refresh = button(p, '再読み込み');
        await refresh.focus();
        await p.keyboard.press('Enter');
        await show(text(p, '更新しました'));
        assert(await refresh.evaluate((e) => e === document.activeElement));
        await button(p, '今日').click();
        assert.equal(await p.locator('#status').textContent(), '');

        await button(p, 'QR / CSV 取り込み').click();
        const analyze = button(p, '解析・確認');
        const clear = button(p, '全クリア');
        const paste = p.getByRole('textbox', { name: 'QRの内容またはCSVを貼り付け' });
        assert(await analyze.isDisabled());
        assert(await clear.isDisabled());
        assert.equal(await button(p, 'QR連結の読み取り状態をリセット').count(), 0);
        const sample = '試験用の架空入力';
        await paste.fill('x'.repeat(200001));
        await button(p, '文字列を追加').click();
        assert(await analyze.isDisabled());
        assert.match(await p.locator('#status').textContent(), /20万文字/);
        await paste.fill('x'.repeat(200000));
        await button(p, '文字列を追加').click();
        assert(await analyze.isEnabled());
        p.once('dialog', (dialog) => void dialog.accept());
        await clear.click();
        assert.equal(await p.locator('#status').textContent(), '');
        await paste.fill(sample);
        assert(await clear.isEnabled());
        assert(await analyze.isDisabled());
        p.once('dialog', (dialog) => void dialog.dismiss());
        await clear.click();
        assert.equal(await paste.inputValue(), sample);
        await button(p, '文字列を追加').click();
        assert(await analyze.isEnabled());
        p.once('dialog', (dialog) => void dialog.accept());
        await clear.click();
        assert(await analyze.isDisabled());
        assert(await clear.isDisabled());
    });
}
async function responsive(browser, width, theme) {
    const mock = MOCK.replace(
        'const google=',
        `
const oldLot={...mockLot,id:'r-bbbbbbbbbbbbbbbb',date:'2026-11-12',balance:1000000,schedule:{mode:'off',slots:[]}};
mockLot.balance=0;mockState.lots.push(oldLot);
const priorSlot=oldLot.id+'|'+mockState.today+'|08:00';
mockState.logs.push({id:'prior',at:'2026-12-12T08:23:00+09:00',items:[{lotId:oldLot.id,slot:priorSlot,status:'taken',qty:100000}],void:false});
mockState.usedSlots[priorSlot]='prior';const google=`
    );
    await withPage(browser, { viewport: { width, height: 844 }, colorScheme: theme }, async (p) => {
        await load(p, mock);
        await show(text(p, '1 / 1 件記録済'));
        await show(text(p, '08:23'));
        await show(text(p, '設定中の予定に基づく残薬不足はありません。'));
        assert.equal(await p.locator('nav button').count(), 5);
        await noOverflow(p);
        await button(p, '在庫').click();
        await show(text(p, '10 錠'));
        assert.equal(await p.locator('#page .card').count(), 1);
        assert.equal(await p.locator('details .line').count(), 0);
        await p.locator('summary').click();
        await show(p.locator('details .line').last());
        assert.equal(await p.locator('details .line').count(), 2);
        assert(await p.getByRole('button', { name: '服用を記録' }).first().isDisabled());
        await p.getByRole('button', { name: '服薬予定設定' }).last().click();
        await show(heading(p, '架空薬A の服薬予定'));
        assert(!(await label(p, '開始日').isVisible()));
        await label(p, '予定種別').selectOption('daily');
        await show(label(p, '開始日'));
        await show(button(p, '保存'));
        assert(await p.locator('dialog').evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
        const ratio = await label(p, '開始日').evaluate((n) => {
            const cs = getComputedStyle(n);
            const lum = (s) => {
                const a = s
                    .match(/\d+/g)
                    .slice(0, 3)
                    .map((x) => Number(x) / 255)
                    .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
                return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2];
            };
            const a = lum(cs.borderTopColor),
                b = lum(cs.backgroundColor);
            return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        });
        assert(ratio >= 3, `contrast ${ratio}`);
        await button(p, '閉じる').click();
        for (const tab of ['お薬手帳', '服薬履歴', '設定', '今日']) {
            await button(p, tab).click();
            if (tab === 'お薬手帳')
                await text(p, '調剤履歴を読み込み中…').waitFor({ state: 'hidden' });
            if (tab === '服薬履歴') {
                await text(p, '履歴を読み込み中…').waitFor({ state: 'hidden' });
                await show(text(p, '2026-12-12 08:23'));
            }
            await noOverflow(p);
        }
        if (width === 390 && theme === 'light' && process.env.OKUSURI_SCREENSHOT)
            await p.screenshot({ path: process.env.OKUSURI_SCREENSHOT });
    });
}
async function quality(browser) {
    const mock = MOCK.replace(
        'const google=',
        `
const otherLot={...mockLot,id:'r-bbbbbbbbbbbbbbbb',date:'2026-11-12',balance:100000,schedule:{mode:'off',slots:[]}};
mockState.lots.push(otherLot);let lastRequest=null;const originalMockRun=mockRun;
mockRun=(name,args)=>{if(name==='mutate')lastRequest=args[0];return originalMockRun(name,args);};const google=`
    );
    await withPage(browser, {}, async (p) => {
        await load(p, mock);
        await show(heading(p, '服薬予定'));
        await button(p, '記録').click();
        await p.locator('dialog input[type=datetime-local]').fill('2026-12-12T08:23');
        await label(p, '実際の数量（錠）').fill('2');
        await label(p, '複数の調剤分から使用した').check();
        await label(p, '2026-12-12 ／ 架空薬局 ／ 残 21 錠').fill('1');
        await label(p, '2026-11-12 ／ 架空薬局 ／ 残 1 錠').fill('1');
        await button(p, '保存').click();
        await show(text(p, '実績 2 錠'));
        await show(text(p, '予定量と実績量が異なります'));
        const item = await p.evaluate('lastRequest.payload.items[0]');
        assert.equal(item.qty, '2');
        assert.equal(item.allocations.length, 2);
        assert.equal(
            item.allocations.reduce((n, a) => n + Number(a.qty), 0),
            2
        );
        await text(p, '頓服・予定外の記録').click();
        await label(p, '頓服・予定外の薬剤').selectOption('r-aaaaaaaaaaaaaaaa');
        await button(p, '選択した薬剤の記録').click();
        await show(heading(p, '服薬記録'));
        await button(p, '閉じる').click();
        await noOverflow(p);
    });
}
async function integration(browser) {
    const rpc = createBackend();
    await withPage(browser, {}, async (p) => {
        await p.exposeFunction('bridge', rpc);
        await load(p, BRIDGE);
        await show(text(p, '0 / 2 件記録済'));
        const initial = rpc('getData', []).result,
            [a, old, b] = initial.lots,
            rows = rpc('getData', []).rows;
        await button(p, 'この時刻をまとめて記録').click();
        await button(p, 'すべて服用した（個別変更可）').click();
        await label(p, '複数の調剤分から使用した').check();
        const inputs = p.locator('dialog input[type=number]');
        await inputs.nth(1).fill('1');
        await inputs.nth(2).fill('1');
        await p.evaluate('loseNext=true');
        await button(p, '保存').click();
        await show(text(p, '2 / 2 件記録済'));
        let result = rpc('getData', []);
        assert.deepEqual(Object.fromEntries(result.result.lots.map((x) => [x.id, x.balance])), {
            [a.id]: 900000,
            [old.id]: 0,
            [b.id]: 800000
        });
        assert.equal(result.rows, rows + 1);
        assert(
            !rpc('mutate', [
                {
                    id: 'r-browser-schedule-extra',
                    type: 'schedule',
                    payload: {
                        lotId: b.id,
                        schedule: {
                            mode: 'daily',
                            start: initial.today,
                            slots: [
                                { time: '08:00', qty: '2' },
                                { time: '12:00', qty: '1' }
                            ]
                        }
                    }
                }
            ]).error
        );
        await button(p, '更新').click();
        await show(text(p, '2 / 3 件記録済'));
        await button(p, '記録').click();
        await label(p, '実際の数量（錠）').fill('-1');
        await label(p, '架空薬B の服用状態').selectOption('missed');
        assert(await label(p, '実際の数量（錠）').isDisabled());
        await button(p, '保存').click();
        await show(text(p, '3 / 3 件記録済'));
        assert.equal(rpc('getData', []).result.lots[2].balance, 800000);
        await text(p, '頓服・予定外の記録').click();
        await label(p, '頓服・予定外の薬剤').selectOption(b.id);
        await button(p, '選択した薬剤の記録').click();
        await label(p, '実際の数量（錠）').fill('1');
        const before = rpc('getData', []).rows;
        await p.evaluate('loseNext=true;loseStatus=true');
        await button(p, '保存').click();
        await show(p.getByText('synthetic status lost'));
        await button(p, '保存').click();
        await p.locator('dialog').waitFor({ state: 'hidden' });
        result = rpc('getData', []);
        assert.equal(result.rows, before + 1);
        assert.equal(result.result.lots[2].balance, 700000);
        await button(p, 'お薬手帳').click();
        await button(p, 'QR / CSV 取り込み').click();
        await p
            .getByRole('textbox', { name: 'QRの内容またはCSVを貼り付け' })
            .fill(fs.readFileSync(path.join(ROOT, 'tests/fixtures/sample.csv'), 'utf8'));
        await button(p, '文字列を追加').click();
        await button(p, '解析・確認').click();
        const confirmed = label(p, '調剤量・実残数・本人のデータであることを確認した');
        await confirmed.check();
        await p.getByLabel('確認した実在庫（錠）').first().fill('2');
        assert(!(await confirmed.isChecked()));
        await confirmed.check();
        await button(p, 'このデータを登録').click();
        await button(p, '架空錠A 5mg の服薬予定を設定').click();
        await label(p, '予定種別').selectOption('daily');
        await label(p, 'タイミング入力補助').selectOption('morning');
        await label(p, '数量（錠）').fill('1');
        await button(p, '保存').click();
        await p.locator('dialog').waitFor({ state: 'hidden' });
        const imported = rpc('getData', []).result.lots.find((l) => l.name === '架空錠A 5mg');
        assert.equal(imported.balance, 200000);
        await button(p, '今日').click();
        await button(p, '記録').click();
        await button(p, '保存').click();
        await p.locator('dialog').waitFor({ state: 'hidden' });
        assert.equal(
            rpc('getData', []).result.lots.find((l) => l.id === imported.id).balance,
            100000
        );
        await button(p, '在庫').click();
        await label(p, '薬剤名・薬局で検索').fill('架空錠A 5mg');
        await show(heading(p, '架空錠A 5mg'));
        await p
            .locator('#page .card')
            .filter({ has: heading(p, '架空錠A 5mg') })
            .getByRole('button', { name: '残数調整', exact: true })
            .click();
        await label(p, '実残数（錠）').fill('1');
        await label(p, '実残数を数え直した理由').fill('架空棚卸し');
        await button(p, '保存').click();
        await p.locator('dialog').waitFor({ state: 'hidden' });
        await button(p, '服薬履歴').click();
        await show(p.getByText('架空棚卸し'));
        await button(p, '設定').click();
        const download = p.waitForEvent('download');
        await button(p, 'バックアップを出力').click();
        const saved = await (await download).path();
        const source = rpc('getData', []).result,
            book = rpc('getBook', []).result,
            hist = rpc('getHistory', [{ offset: 0 }]).result;
        const other = createBackend(true);
        await withPage(browser, {}, async (second) => {
            second.on('dialog', (d) => d.accept());
            await second.exposeFunction('bridge', other);
            await load(second, BRIDGE);
            await show(heading(second, 'お薬手帳を始める'));
            await button(second, '設定').click();
            await label(second, 'バックアップファイル').setInputFiles(saved);
            await button(second, '復元を確認').click();
            await show(text(second, '復元しました'));
            assert.deepEqual(other('getData', []).result.lots, source.lots);
            assert.deepEqual(other('getBook', []).result, book);
            assert.deepEqual(other('getHistory', [{ offset: 0 }]).result.rows, hist.rows);
            for (const d of book)
                assert.deepEqual(
                    other('getOriginal', [d.hash]).result,
                    rpc('getOriginal', [d.hash]).result
                );
        });
    });
}
const noBackend =
    '<script>const google={script:{get run(){return {withSuccessHandler(){return this},withFailureHandler(){return this},getData(){}}}}};</script>';
const decode = (p, name, dir = fixture) =>
    p.evaluate(
        async (bytes) =>
            decodeFile(new File([new Uint8Array(bytes)], 'test.png', { type: 'image/png' })),
        Array.from(fs.readFileSync(path.join(dir, name + '.png')))
    );
async function qr(browser, dir = fixture) {
    await withPage(browser, {}, async (p) => {
        await p.setContent(html(noBackend, deployment));
        assert(await p.evaluate('zxingAvailable()'), 'BLOCKED: bundled ZXing required');
        for (const [name, expected] of [
            ['utf8', ['utf8']],
            ['shift_jis', ['shift_jis']],
            ['rotated', ['utf8']],
            ['multiple', ['utf8', 'second']]
        ])
            assert.deepEqual(
                (await decode(p, name, dir)).sort(),
                expected.map((x) => read(x + '.txt', dir)).sort(),
                name
            );
        if (dir === fixture) {
            await assert.rejects(
                p.evaluate(() => decodeFile(new File(['not an image'], 'camera.heif'))),
                /画像を開けませんでした。端末でJPEGまたはPNGに変換/
            );
            await assert.rejects(
                p.evaluate(() =>
                    decodeFile(new File(['not an image'], 'broken.jpg', { type: 'image/jpeg' }))
                ),
                /画像を開けませんでした。端末でJPEGまたはPNGに変換/
            );
            const retry = await p.evaluate(async () => {
                const pixels = new ImageData(1000, 1000);
                const row = new Uint8ClampedArray(pixels.width * 4).fill(255);
                for (let x = 0; x < pixels.width; x++) {
                    if (Math.floor(x / 8) % 2 === 0) row.fill(0, x * 4, x * 4 + 3);
                }
                for (let y = 0; y < pixels.height; y++) pixels.data.set(row, y * row.length);
                const reader = new window.ZXing.QRCodeReader();
                const decode = reader.decode.bind(reader);
                let attempts = 0,
                    timerFired = false,
                    yielded = false;
                reader.decode = (...args) => {
                    attempts++;
                    if (attempts === 1)
                        setTimeout(() => {
                            timerFired = true;
                        }, 0);
                    if (attempts === 2) yielded = timerFired;
                    return decode(...args);
                };
                const result = await window.zxingRead(reader, pixels);
                return { result, attempts, yielded };
            });
            assert.deepEqual(retry, { result: null, attempts: 4, yielded: true });
        }
    });
}
async function structuredAppend(browser, dir = fixture) {
    await withPage(browser, {}, async (p) => {
        await p.setContent(html(noBackend, deployment));
        assert(await p.evaluate('zxingAvailable()'), 'BLOCKED: bundled ZXing required');
        const groups = JSON.parse(read('structured-append.json', dir));
        for (const f of groups) {
            await p.evaluate('qrCollector.reset()');
            assert.deepEqual(await decode(p, f.parts[1].name, dir), []);
            assert.deepEqual(await p.evaluate('qrCollector.pending().missing'), [1]);
            assert.deepEqual(await decode(p, f.parts[1].name, dir), []);
            assert.deepEqual(await p.evaluate('qrCollector.pending().missing'), [1]);
            const other = groups.find((g) => g !== f);
            if (other)
                await assert.rejects(decode(p, other.parts[0].name, dir), /異なるQR連結グループ/);
            assert.deepEqual(await decode(p, f.parts[0].name, dir), [f.text]);
            assert.equal(await p.evaluate('qrCollector.pending()'), null);
        }
    });
}
async function accessibility(browser, theme) {
    await withPage(browser, { colorScheme: theme }, async (p) => {
        await load(p);
        await show(heading(p, '服薬予定'));
        await p.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
        const check = async (name) => {
            const result = await p.evaluate(async () =>
                axe.run({
                    runOnly: {
                        type: 'tag',
                        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
                    }
                })
            );
            assert.deepEqual(
                result.violations.map((v) => ({
                    id: v.id,
                    impact: v.impact,
                    targets: v.nodes.map((n) => n.target)
                })),
                [],
                `${theme} ${name}`
            );
        };
        await check('home');
        await button(p, '記録').click();
        await show(heading(p, '服薬記録'));
        await check('dialog');
        await button(p, '閉じる').click();
        await button(p, '在庫').click();
        await show(p.locator('strong.big').filter({ hasText: /^21 錠$/ }));
        await check('stock');
        for (const tab of ['お薬手帳', '服薬履歴', '設定']) {
            await button(p, tab).click();
            if (tab === 'お薬手帳')
                await text(p, '調剤履歴を読み込み中…').waitFor({ state: 'hidden' });
            if (tab === '服薬履歴') await text(p, '履歴を読み込み中…').waitFor({ state: 'hidden' });
            await check(tab);
        }
        await button(p, 'お薬手帳').click();
        await button(p, 'QR / CSV 取り込み').click();
        await check('import');
    });
}
async function benchmark(browser) {
    const mock = MOCK.replace(
        'const google=',
        `
mockState.logs=Array.from({length:50},(_,i)=>({id:'synthetic-'+i,at:'2026-12-12T08:23:00+09:00',items:[{lotId:'r-synthetic-0',status:'taken',qty:100000}],void:false}));
mockState.lots=Array.from({length:200},(_,i)=>({...mockLot,id:'r-synthetic-'+i,name:'架空薬'+(i%20),schedule:{mode:'off',slots:[]}}));const google=`
    );
    await withPage(browser, {}, async (p) => {
        await load(p, mock);
        await show(heading(p, '服薬予定'));
        const stock = await p.evaluate(() => {
            const samples = [];
            let nodes = 0;
            for (let i = 0; i < 8; i++) {
                navigate('今日');
                const t = performance.now();
                navigate('在庫');
                void document.body.offsetHeight;
                samples.push(performance.now() - t);
                nodes = document.querySelectorAll('#page *').length;
            }
            return { samples: samples.slice(1), nodes };
        });
        const history = await p.evaluate(async () => {
            const samples = [];
            let count = 0;
            for (let i = 0; i < 8; i++) {
                navigate('今日');
                const t = performance.now();
                navigate('服薬履歴');
                await Promise.resolve();
                await Promise.resolve();
                void document.body.offsetHeight;
                count = document.querySelectorAll('#page .card').length;
                samples.push(performance.now() - t);
            }
            return { samples: samples.slice(1), count };
        });
        assert.equal(history.count, 50);
        for (const [name, r] of [
            ['stock', stock],
            ['history', history]
        ]) {
            const median = [...r.samples].sort((a, b) => a - b)[3];
            console.log(JSON.stringify({ name, median, max: Math.max(...r.samples), ...r }));
            assert(median <= 100);
        }
    });
}
async function staleAdjustment(browser) {
    const rpc = createBackend();
    await withPage(browser, {}, async (p) => {
        await p.exposeFunction('bridge', rpc);
        await load(p, BRIDGE);
        await show(heading(p, '服薬予定'));
        await button(p, '在庫').click();
        await show(heading(p, '架空薬B'));
        await p
            .locator('#page .card')
            .filter({ has: heading(p, '架空薬B') })
            .getByRole('button', { name: '残数調整', exact: true })
            .click();
        await label(p, '実残数を数え直した理由').fill('架空棚卸し');
        const lot = rpc('getData', []).result.lots[2];
        assert(
            !rpc('mutate', [
                {
                    id: 'r-browser-conflict-take',
                    type: 'take',
                    payload: {
                        at: new Date().toISOString().slice(0, 19) + 'Z',
                        items: [{ lotId: lot.id, qty: '2', status: 'taken' }]
                    }
                }
            ]).error
        );
        await button(p, '保存').click();
        await show(p.getByText(/他の操作で台帳が更新/));
        assert.equal(rpc('getData', []).result.lots[2].balance, 800000);
        await button(p, '閉じる').click();
        await button(p, '今日').click();
        await button(p, '更新').click();
        await button(p, '在庫').click();
        await show(text(p, '8 錠').first());
    });
}
async function initialRetry(browser) {
    const mock = MOCK.replace(
        'const google=',
        "let failed=false;const oldMock=mockRun;mockRun=(name,args)=>{if(name==='getData'&&!failed){failed=true;throw Error('synthetic initial failure');}return oldMock(name,args);};const google="
    );
    await withPage(browser, {}, async (p) => {
        await load(p, mock);
        await show(text(p, 'synthetic initial failure'));
        await button(p, '再読み込み').click();
        await show(heading(p, '服薬予定'));
    });
}
async function qrImport(browser) {
    const rpc = createBackend(true);
    await withPage(browser, {}, async (p) => {
        await p.exposeFunction('bridge', rpc);
        await p.setContent(html(BRIDGE, deployment));
        await show(heading(p, 'お薬手帳を始める'));
        await button(p, 'QR / CSV 取り込み').click();
        const f = JSON.parse(read('structured-append.json'))[0];
        const shoot = async (name, file) => {
            const trigger = button(p, name);
            const [picker] = await Promise.all([
                p.waitForEvent('filechooser'),
                trigger.press('Enter')
            ]);
            const input = picker.element();
            assert.equal(await input.getAttribute('accept'), 'image/*');
            assert.equal(await input.getAttribute('capture'), 'environment');
            assert.equal(picker.isMultiple(), false);
            await picker.setFiles(file);
            await p.locator('body[aria-busy="false"]').waitFor();
        };
        const reset = button(p, 'QR連結の読み取り状態をリセット');
        const next = button(p, '次を撮る');
        const first = path.join(fixture, f.parts[1].name + '.png');
        assert.equal(await reset.count(), 0);
        await shoot('QRを撮る', first);
        const pending = p.locator('#page .warn').filter({ hasText: 'QR連結 1 / 2' });
        await show(pending);
        assert.match(await p.locator('#status').textContent(), /QR連結 1 \/ 2/);
        await show(reset);
        assert(await next.evaluate((el) => document.activeElement === el));
        assert(await button(p, '解析・確認').isDisabled());
        await shoot('次を撮る', first);
        await show(pending);
        await p.setViewportSize({ width: 320, height: 568 });
        const unreadable = 'IMG_20261212_165412345678901234567890_PORTRAIT.jpg';
        await shoot('次を撮る', {
            name: unreadable,
            mimeType: 'image/jpeg',
            buffer: Buffer.from('not an image')
        });
        await show(p.locator('#status.warn').filter({ hasText: unreadable }));
        assert(
            await next.evaluate((el) => {
                const r = el.getBoundingClientRect();
                return (
                    document.activeElement === el &&
                    r.top >= 0 &&
                    r.bottom <= document.querySelector('nav').getBoundingClientRect().top &&
                    el.contains(document.elementFromPoint(r.left + r.width / 2, r.bottom - 2))
                );
            }),
            'The retry button must remain fully tappable above the navigation bar'
        );
        await p.setViewportSize({ width: 390, height: 844 });
        await show(pending);
        const input = label(p, 'QR画像・CSVファイル');
        await input.setInputFiles(
            Array.from({ length: 100 }, (_, i) => ({
                name: i + '.txt',
                mimeType: 'text/plain',
                buffer: Buffer.from('sample' + i)
            }))
        );
        await show(text(p, '取り込み候補 100 件'));
        await shoot('次を撮る', path.join(fixture, f.parts[0].name + '.png'));
        assert.match(await p.locator('#status').textContent(), /100件/);
        assert.equal(await pending.count(), 1);
        await button(p, '除外').first().click();
        await shoot('次を撮る', path.join(fixture, 'multiple.png'));
        assert.equal(await text(p, '取り込み候補 99 件').count(), 1);
        assert.match(await p.locator('#status').textContent(), /100件/);
        await shoot('次を撮る', path.join(fixture, f.parts[0].name + '.png'));
        assert.equal(await text(p, '取り込み候補 100 件').count(), 1);
        assert.equal(await pending.count(), 0);
        p.once('dialog', (dialog) => void dialog.accept());
        await button(p, '全クリア').click();
        await shoot('QRを撮る', first);
        await shoot('次を撮る', path.join(fixture, f.parts[0].name + '.png'));
        await show(text(p, '読み取り完了：1件'));
        const confirmed = label(p, '調剤量・実残数・本人のデータであることを確認した');
        await button(p, '解析・確認').click();
        await confirmed.check();
        await shoot('次を撮る', path.join(fixture, 'utf8.png'));
        assert.equal(await confirmed.count(), 1);
        assert(await confirmed.isChecked());
        await shoot('次を撮る', {
            name: 'failed.jpg',
            mimeType: 'image/jpeg',
            buffer: Buffer.from('unreadable')
        });
        assert.equal(await confirmed.count(), 1);
        assert(await confirmed.isChecked());
        await button(p, '除外').click();
        await show(text(p, '取り込み候補 0 件'));
        await shoot('QRを撮る', first);
        assert.equal(await pending.count(), 1, 'Excluded QR must be scannable again');
        await shoot('次を撮る', path.join(fixture, f.parts[0].name + '.png'));
        await show(text(p, '取り込み候補 1 件'));
        await shoot('次を撮る', path.join(fixture, 'utf8.png'));
        await show(text(p, '読み取り完了：1件'));
        await shoot('次を撮る', path.join(fixture, 'second.png'));
        await show(text(p, '読み取り完了：2件'));
        await shoot('次を撮る', []);
        await show(text(p, '取り込み候補 2 件'));
        await button(p, '除外').nth(1).click();
        await show(reset);
        await reset.click();
        assert.equal(await reset.count(), 0);
        await show(text(p, '取り込み候補 1 件'));
        await button(p, '解析・確認').click();
        await show(confirmed);
        assert.equal(await confirmed.isChecked(), false);
        await confirmed.check();
        await button(p, 'このデータを登録').click();
        await show(button(p, '架空錠A 5mg の服薬予定を設定'));
        const lots = rpc('getData', []).result.lots;
        assert.equal(lots.length, 2);
        assert.equal(lots[0].name, '架空錠A 5mg');
        assert.equal(lots[0].balance, 2100000);
        const book = rpc('getBook', []).result;
        assert.equal(book.length, 1);
        await button(p, '在庫').click();
        await show(p.locator('strong.big').filter({ hasText: /^21 錠$/ }));
        await button(p, 'お薬手帳').click();
        await button(p, 'QR / CSV 取り込み').click();
        await label(p, 'QR画像・CSVファイル').setInputFiles(path.join(fixture, 'utf8.png'));
        await show(text(p, '読み取り完了：1件'));
        await button(p, '解析・確認').click();
        await show(text(p, '登録済み・完了：1件'));
        assert.equal(rpc('getData', []).result.lots.length, 2);
    });
}
async function accessRevocation(browser) {
    const blank = async (p) => {
        await p.waitForFunction('accessDenied && document.body.childElementCount === 0');
        assert(await p.evaluate('!ready && !data.lots.length && !bookCache && !sources.length'));
    };
    const owner = 'owner@example.com';
    const access = { allowedEmails: '' };
    const rpc = createBackend(false, access);
    await withPage(browser, {}, async (p) => {
        await p.exposeFunction('bridge', rpc);
        await load(p, BRIDGE);
        await blank(p);
    });
    access.allowedEmails = owner;
    await withPage(browser, {}, async (p) => {
        await p.exposeFunction('bridge', rpc);
        await load(p, BRIDGE);
        await show(heading(p, '服薬予定'));
        const before = rpc('getData', []);
        await button(p, 'この時刻をまとめて記録').click();
        await button(p, 'すべて服用した（個別変更可）').click();
        access.allowedEmails = '';
        await button(p, '保存').click();
        await blank(p);
        assert(await p.evaluate('!!memoryPending'));
        access.allowedEmails = owner;
        const after = rpc('getData', []);
        assert.equal(after.rows, before.rows);
        assert.deepEqual(after.result.lots, before.result.lots);
    });
    for (const method of ['exportBackup', 'getOriginal', 'operationStatus']) {
        access.allowedEmails = owner;
        await withPage(browser, {}, async (p) => {
            let downloads = 0;
            p.on('download', () => downloads++);
            await p.exposeFunction('bridge', rpc);
            await load(p, BRIDGE);
            await show(heading(p, '服薬予定'));
            access.allowedEmails = '';
            if (method === 'exportBackup') {
                await button(p, '設定').click();
                await button(p, 'バックアップを出力').click();
            } else {
                const expression = `api('${method}', 'synthetic').then(() => false, () => true)`;
                assert.equal(await p.evaluate(expression), true);
            }
            await blank(p);
            assert.equal(downloads, 0);
        });
    }
}
async function accessLateResponse(browser) {
    const owner = 'owner@example.com';
    const access = { allowedEmails: owner };
    const rpc = createBackend(false, access);
    let release;
    let started;
    let calls = 0;
    const waiting = new Promise((resolve) => {
        started = resolve;
    });
    await withPage(browser, {}, async (p) => {
        await p.exposeFunction('bridge', (name, args) => {
            calls++;
            const reply = rpc(name, args);
            if (name !== 'exportBackup') return reply;
            return new Promise((resolve) => {
                release = () => resolve(reply);
                started(reply);
            });
        });
        await load(p, BRIDGE);
        await show(heading(p, '服薬予定'));
        await p.evaluate(
            "void (window.lateOutcome = api('exportBackup').then(() => 'resolved', e => e.message))"
        );
        const held = await waiting;
        assert.equal(typeof held.result, 'string');
        assert(held.result.includes('架空薬A'));
        access.allowedEmails = '';
        assert.equal(await p.evaluate("api('getData').then(() => false, () => true)"), true);
        await p.waitForFunction('accessDenied && document.body.childElementCount === 0');
        release();
        assert.equal(await p.evaluate('window.lateOutcome'), 'ACCESS_DENIED');
        access.allowedEmails = owner;
        const before = calls;
        assert.equal(
            await p.evaluate("api('getData').then(() => 'resolved', e => e.message)"),
            'ACCESS_DENIED'
        );
        assert.equal(calls, before);
        assert(await p.evaluate('!ready && !bookCache && !data.lots.length'));
        assert.equal(await p.locator('body > *').count(), 0);
    });
}
async function accessRecovery(browser) {
    const owner = 'owner@example.com';
    const access = { allowedEmails: owner };
    const rpc = createBackend(false, access);
    const requests = [];
    const before = rpc('getData', []);
    const url = 'https://okusuri-access.example.test/';
    await withPage(browser, {}, async (p) => {
        await p.route(url, (route) =>
            route.fulfill({ contentType: 'text/html; charset=utf-8', body: html(BRIDGE) })
        );
        await p.exposeFunction('bridge', (name, args) => {
            const reply = rpc(name, args);
            requests.push({ name, args, reply });
            if (name === 'mutate' && reply.result) access.allowedEmails = '';
            return reply;
        });
        await p.goto(url);
        await show(heading(p, '服薬予定'));
        const key = await p.evaluate('pendingKey()');
        await button(p, 'この時刻をまとめて記録').click();
        await button(p, 'すべて服用した（個別変更可）').click();
        await p.evaluate('loseNext = true');
        await button(p, '保存').click();
        await p.waitForFunction('accessDenied && document.body.childElementCount === 0');
        const saved = requests.find((r) => r.name === 'mutate');
        assert(saved && saved.reply.result);
        assert.equal(saved.reply.rows, before.rows + 1);
        const denied = requests.find((r) => r.name === 'operationStatus');
        assert(denied);
        assert.equal(denied.reply.result, null);
        const pending = await p.evaluate(
            (k) => [localStorage.getItem(k), localStorage.getItem(k + '.hash')],
            key
        );
        assert.equal(pending[0], saved.args[0].id);
        assert.match(pending[1], /^[a-f0-9]{64}$/);
        access.allowedEmails = owner;
        const check = rpc('operationStatus', pending);
        assert.equal(check.result.committed, true);
        assert.equal(check.result.requestHash, pending[1]);
        const count = requests.length;
        await p.reload();
        await show(text(p, '前回の保存を確認しました'));
        const recovered = requests.slice(count).find((r) => r.name === 'operationStatus');
        assert(recovered);
        assert.deepEqual(recovered.args, pending);
        assert.equal(recovered.reply.result.committed, true);
        assert.equal(requests.filter((r) => r.name === 'mutate').length, 1);
        assert.equal(rpc('getData', []).rows, before.rows + 1);
        assert.deepEqual(rpc('getData', []).result.lots, saved.reply.result.lots);
        const remaining = await p.evaluate(
            (k) => [localStorage.getItem(k), localStorage.getItem(k + '.hash')],
            key
        );
        assert.deepEqual(remaining, [null, null]);
        assert(await p.evaluate('pendingId() === null && !accessDenied && ready'));
    });
}
module.exports = {
    safeActions,
    accessRevocation,
    accessLateResponse,
    accessRecovery,
    staleAdjustment,
    initialRetry,
    qrImport,
    smoke,
    responsive,
    quality,
    integration,
    qr,
    structuredAppend,
    accessibility,
    benchmark
};
