import { test as base, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { startPreview } from './playwright-preview.mjs';

const fixture = readFileSync(new URL('../../tests/fixtures/qr/utf8.txt', import.meta.url), 'utf8');
const tabs = ['今日', 'お薬手帳', '在庫', '服薬履歴', '設定'];
const test = base.extend({
    preview: async ({}, use) => {
        const preview = await startPreview();
        try { await use(preview); } finally { await preview.close(); }
    }
});
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const nav = (page, name) => button(page.getByRole('navigation'), name);
const modal = page => page.getByRole('dialog');
const status = page => page.locator('#status');
const api = async (page, preview, method, args = []) => {
    const response = await page.request.post(preview.origin + '/api/rpc', {
        headers: { Origin: preview.origin },
        data: { method, args }
    });
    const payload = await response.json();
    expect(response.status(), JSON.stringify(payload)).toBe(200);
    expect(payload.ok).toBe(true);
    return payload.result;
};
const mutate = (page, preview, type, payload) =>
    api(page, preview, 'mutate', [{ id: 'r-' + randomUUID(), type, payload }]);
const iso = ms => new Date(Date.now() - ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const rpcMethod = r => r.method() === 'POST' ? r.postDataJSON()?.method : null;
const latch = () => {
    let release;
    const promise = new Promise(r => { release = r; });
    return { wait: () => promise, release };
};
async function open(page, preview) {
    await page.goto(preview.origin);
    await expect(nav(page, '今日')).toBeVisible();
    await expect(nav(page, '今日')).toHaveAttribute('aria-current', 'page');
}
async function seed(page, preview) {
    const state = await api(page, preview, 'getData');
    const d = (await api(page, preview, 'previewImport', [[fixture]])).documents[0];
    const n = await mutate(page, preview, 'import', {
        sources: [fixture], hash: d.hash,
        quantities: d.visits.flatMap(v => v.items.map(m => String(m.suggested))),
        basisAt: iso(10 * 60000)
    });
    const a = n.lots.find(l => l.name === '架空錠A 5mg');
    expect(a).toBeTruthy();
    // Populate today's scheduled and unscheduled actions, stock, imported prescription and history.
    await mutate(page, preview, 'schedule', {
        lotId: a.id, replaceOthers: false,
        schedule: { mode: 'daily', start: state.today, end: '',
            slots: [{ time: '08:00', qty: '1', label: '朝食後' }, { time: '19:00', qty: '1', label: '夕食後' }] }
    });
    await mutate(page, preview, 'take', {
        at: iso(15000), items: [{ lotId: a.id, status: 'taken', qty: '1' }]
    });
    const longName = '架空の長い薬剤名・架空剤形・検証データ 12345678901234567890mg';
    await mutate(page, preview, 'manual', {
        name: longName, unit: '錠', qty: '1', date: state.today,
        basisAt: iso(60000), usage: '架空の用法', pharmacy: '架空の購入先'
    });
    return state.today;
}
async function assertLayout(page) {
    const result = await page.evaluate(() => {
        const root = document.documentElement;
        const dialog = document.querySelector('dialog[open]');
        const r = (n) => n.getBoundingClientRect();
        const visible = n => {
            const box = r(n), css = getComputedStyle(n);
            return box.width > 0 && box.height > 0 && css.visibility !== 'hidden';
        };
        const zone = dialog || document.querySelector('main');
        const controls = Array.from(zone.querySelectorAll('button,summary,input:not([type=checkbox]),select,textarea'))
            .filter(visible);
        const targetViolations = controls
            .filter(n => { const box = r(n); return box.width < 43.99 || box.height < 43.99; })
            .map(n => ({ text: n.textContent.trim().slice(0, 40), tag: n.tagName, w: r(n).width, h: r(n).height }));
        const buttons = controls.filter(n => n.tagName === 'BUTTON');
        const touching = [];
        for (let i = 0; i < buttons.length; i++) for (let j = i + 1; j < buttons.length; j++) {
            if (buttons[i].parentElement !== buttons[j].parentElement) continue;
            const a = r(buttons[i]), b = r(buttons[j]);
            const dy = Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top);
            const dx = Math.min(a.right,b.right) - Math.max(a.left,b.left);
            const gap = dy > 1 ? Math.max(a.left,b.left) - Math.min(a.right,b.right) :
                dx > 1 ? Math.max(a.top,b.top) - Math.min(a.bottom,b.bottom) : Infinity;
            if (gap < 7.9) touching.push({ a: buttons[i].textContent.trim().slice(0,40),
                b: buttons[j].textContent.trim().slice(0,40), gap });
        }
        const navButtons = [...document.querySelectorAll('nav button')];
        const navRects = navButtons.map(r);
        const navOverflow = navButtons.map(n => n.scrollWidth - n.clientWidth);
        return {
            overflow: [root.scrollWidth - root.clientWidth, document.body.scrollWidth - root.clientWidth,
                dialog ? dialog.scrollWidth - dialog.clientWidth : 0],
            targets: targetViolations,
            touching,
            navTargets: navRects.map(x => ({ w: x.width, h: x.height })),
            navOverflow,
            active: document.querySelectorAll('nav button[aria-current=page]').length
        };
    });
    expect(Math.max(...result.overflow), JSON.stringify(result)).toBeLessThanOrEqual(1);
    expect(result.targets).toEqual([]);
    expect(result.touching).toEqual([]);
    expect(result.navTargets).toHaveLength(5);
    expect(result.navTargets.every(n => n.w >= 44 && n.h >= 44)).toBe(true);
    expect(result.active).toBe(1);
    expect(Math.max(...result.navOverflow)).toBeLessThanOrEqual(1);
}
async function assertLastActionReachable(page) {
    // Scroll to the very end of the real page. Fixed navigation must not block its final action.
    const result = await page.evaluate(() => {
        
        const candidates = [...document.querySelectorAll('main button:not([disabled]), main input:not([disabled])')].filter(n => {
            const r = n.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
        });
        const last = candidates.at(-1);
        if (!last) return { possible: false };
        last.scrollIntoView({block:'center'});
        const rect = last.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
        return { possible: true, hit: last.contains(document.elementFromPoint(x,y)), y, height: innerHeight };
    });
    if (result.possible) expect(result.hit, JSON.stringify(result)).toBe(true);
}

test('populated adaptive pages, 44px targets and 8px adjacent actions; dialogs stay usable', async ({ page, preview }) => {
    const day = await seed(page, preview);
    for (const [width,height] of [[320,568],[390,844],[568,320],[844,390],[1280,800]]) {
        await test.step(width + 'x' + height, async () => {
            await page.setViewportSize({ width,height });
            await open(page, preview);
            for (const title of tabs) {
                await nav(page,title).click();
                if (title === '今日') {
                    await expect(page.getByText('架空錠A 5mg',{ exact:true }).first()).toBeVisible();
                    const detail = page.getByText('頓服・予定外の記録',{ exact:true });
                    if (await detail.count()) await detail.click();
                }
                if (title === 'お薬手帳') await expect(button(page,'原本CSV出力')).toBeVisible();
                if (title === '在庫') await expect(page.getByRole('heading',{name:'架空錠A 5mg',exact:true})).toBeVisible();
                if (title === '服薬履歴') {
                    await expect(page.getByText('架空錠A 5mg ／ 服用 1 錠',{exact:true})).toBeVisible();
                }
                if (title === '設定') await expect(page.getByRole('link',{name:/ZXing/}).first()).toBeVisible();
                await assertLayout(page);
                if (title === '設定' || title === '在庫') await assertLastActionReachable(page);
            }
            await nav(page,'在庫').click();
            await button(page,'薬剤を手動登録').click();
            await expect(modal(page)).toBeVisible();
            await assertLayout(page);
            await modal(page).getByRole('button', {name:'閉じる',exact:true}).click();
            await expect(modal(page)).not.toBeVisible();
            await nav(page,'今日').click();
            // Exercise the real scheduled record modal, not just the empty onboarding state.
            await button(page,'記録').first().click();
            await expect(modal(page)).toBeVisible();
            await assertLayout(page);
            await modal(page).getByRole('button',{name:'閉じる',exact:true}).click();
        });
    }
    expect(day).toMatch(/^\d{4}-\d\d-\d\d$/);
});

test('book search during delayed getBook never displays a false empty result', async ({ page, preview }) => {
    await seed(page,preview);
    await open(page,preview);
    const pending = latch(), started = latch();
    await page.route('**/api/rpc', async route => {
        if (rpcMethod(route.request()) === 'getBook') {
            started.release();
            await pending.wait();
        }
        await route.continue();
    });
    try {
        await nav(page,'お薬手帳').click();
        await started.wait();
        const search = page.getByRole('searchbox');
        await search.fill('架空錠A');
        // The production debounce is 150ms: hold the actual server response to exercise it.
        await page.waitForTimeout(250);
        await expect(page.getByText('該当する調剤履歴はありません。',{exact:true})).toHaveCount(0);
        await expect(page.getByText(/読み込み中|取得中/).first()).toBeVisible();
    } finally { pending.release(); }
    await expect(page.getByText('架空錠A 5mg',{exact:true})).toBeVisible();
});

test('initial load 503 stays non-ready; retry succeeds and failure is visibly communicated', async ({ page, preview }) => {
    const hold = latch(), started = latch();
    let requests = 0;
    await page.route('**/api/rpc', async route => {
        if (rpcMethod(route.request()) === 'getData' && ++requests === 1) {
            started.release();
            await hold.wait();
            await route.fulfill({ status: 503, contentType:'application/json', body: JSON.stringify({ok:false,error:'通信エラー'}) });
        } else await route.continue();
    });
    try {
        await page.goto(preview.origin);
        await started.wait();
        await expect(page.getByText(/読み込み中|取得中/).first()).toBeVisible();
        await expect(button(page,'薬剤を手動登録')).toHaveCount(0);
        await expect(page.getByRole('navigation').getByRole('button')).toHaveCount(0);
    } finally { hold.release(); }
    await expect(status(page)).toContainText('通信エラー');
    await expect(button(page,'再読み込み')).toBeEnabled();
    await button(page,'再読み込み').click();
    await expect(nav(page,'今日')).toBeVisible();
    await expect(button(page,'薬剤を手動登録')).toBeEnabled();
    await expect(status(page)).not.toContainText('通信エラー');
});

test('automatic read failure exposes retry only while unavailable and preserves existing data', async ({ page,preview }) => {
    await seed(page,preview); await open(page,preview); await nav(page,'在庫').click();
    const existing=page.getByRole('heading',{name:'架空錠A 5mg',exact:true});
    const retry=page.locator('#retryRefresh'), warning=page.locator('#refreshWarning');
    await expect(existing).toBeVisible(); await expect(warning).toBeHidden();
    let failures=2;
    await page.route('**/api/rpc',async route=>{
        if(rpcMethod(route.request())==='getData'&&failures>0){
            failures--; await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({ok:false,error:'通信エラー'})});
        } else await route.continue();
    });
    await page.waitForTimeout(1600);
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await expect(warning).toBeVisible(); await expect(retry).toBeEnabled(); await expect(existing).toBeVisible();
    const failed=page.waitForResponse(r=>rpcMethod(r.request())==='getData'&&r.status()===503);
    await retry.click(); await failed;
    await expect(retry).toBeEnabled(); await expect(warning).toBeVisible(); await expect(existing).toBeVisible();
    expect(failures).toBe(0);
    const state=await api(page,preview,'getData');
    await mutate(page,preview,'manual',{name:'再読み込み検証薬',unit:'錠',qty:'1',date:state.today,basisAt:iso(60000),usage:'検証',pharmacy:'検証'});
    await retry.click();
    await expect(page.getByRole('heading',{name:'再読み込み検証薬',exact:true})).toBeVisible();
    await expect(warning).toBeHidden(); await expect(button(page,'再読み込み')).toHaveCount(0);
});

test('dialog closes via keyboard without commit; successful keyboard save returns to meaningful focus', async ({ page, preview }) => {
    await open(page,preview);
    await nav(page,'在庫').click();
    const launch=button(page,'薬剤を手動登録');
    await launch.focus();
    await page.keyboard.press('Enter');
    await expect(modal(page)).toBeVisible();
    const within = () => page.evaluate(() => !!document.querySelector('dialog[open]')?.contains(document.activeElement));
    expect(await within()).toBe(true);
    // Native dialog should trap keyboard focus regardless of the selected input.
    let internalFocusMoves=0;
    for (let i=0;i<10;i++) {
        await page.keyboard.press('Tab');
        const focused = await page.evaluate(() => {
            const el=document.activeElement;
            if (!el || el===document.body || el===document.documentElement) return 'browser';
            return el.closest('dialog[open]') ? 'dialog' : 'background';
        });
        expect(focused).not.toBe('background');
        if(focused==='dialog') internalFocusMoves++;
    }
    expect(internalFocusMoves).toBeGreaterThan(3);
    await page.keyboard.press('Escape');
    await expect(modal(page)).not.toBeVisible();
    await expect(launch).toBeFocused();
    expect((await api(page,preview,'getData')).lots).toHaveLength(0);
    await page.keyboard.press('Enter');
    await modal(page).getByLabel('薬剤名・規格').fill('架空のキーボード登録');
    await modal(page).getByLabel('現在の数量').fill('2');
    const save=button(modal(page),'保存');
    await save.focus();
    await page.keyboard.press('Enter');
    await expect(modal(page)).not.toBeVisible();
    await expect(page.getByRole('heading',{name:'架空のキーボード登録'})).toBeVisible();
    const active=await page.evaluate(() => {
        const el=document.activeElement;
        return el && el.isConnected && el!==document.body && el!==document.documentElement && !!el.closest('main,nav');
    });
    expect(active).toBe(true);
});

test('slow and failed save is not presented as success; retry reuses operation ID and writes once', async ({ page, preview }) => {
    await open(page,preview);
    await nav(page,'在庫').click();
    await button(page,'薬剤を手動登録').click();
    await modal(page).getByLabel('薬剤名・規格').fill('架空の再試行');
    await modal(page).getByLabel('現在の数量').fill('2');
    const hold=latch(),started=latch(),ids=[];
    await page.route('**/api/rpc', async route => {
        const req=route.request();
        if (rpcMethod(req)==='mutate') {
            ids.push(req.postDataJSON().args[0].id);
            if(ids.length===1) {
                started.release();
                await hold.wait();
                await route.abort('failed');
                return;
            }
        }
        await route.continue();
    });
    try {
        await button(modal(page),'保存').click();
        await started.wait();
        await expect(modal(page).getByRole('button',{name:/保存/})).toBeDisabled();
        await expect(modal(page).getByRole('status').or(modal(page).getByRole('alert')).first()).toContainText(/保存中|処理中/);
        await expect(status(page)).not.toContainText('保存しました');
        // Native activation attempts during disabled state must not enqueue another write.
        await modal(page).getByRole('button',{name:/保存/}).evaluate(n=>{n.click();n.click();});
        expect(ids).toHaveLength(1);
    } finally {hold.release();}
    await expect(modal(page).getByRole('alert')).toContainText('保存結果未確定');
    await expect(modal(page).getByLabel('薬剤名・規格')).toHaveValue('架空の再試行');
    expect((await api(page,preview,'getData')).lots).toHaveLength(0);
    await button(modal(page),'保存').click();
    await expect(modal(page)).not.toBeVisible();
    await expect(page.getByRole('heading',{name:'架空の再試行'})).toBeVisible();
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
    expect((await api(page,preview,'getData')).lots).toHaveLength(1);
});

test('history stale response cannot replace new date, retry after a visible 503', async ({ page, preview }) => {
    await seed(page,preview);
    await open(page,preview);
    const hold=latch(), started=latch();
    let failed=false, oldResponse;
    await page.route('**/api/rpc', async route=>{
        const req=route.request();
        if(rpcMethod(req)!=='getHistory'){await route.continue();return;}
        const query=req.postDataJSON().args[0];
        if(!query.day) {started.release(); await hold.wait();}
        else if(!failed) {
            failed=true;
            await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({ok:false,error:'履歴の通信エラー'})});
            return;
        }
        await route.continue();
    });
    try {
        await nav(page,'服薬履歴').click();
        await started.wait();
        await page.getByLabel('日付で絞り込み（空欄は全件）').fill('2000-01-01');
        await expect(page.getByText('履歴の通信エラー',{exact:true})).toBeVisible();
        await button(page,'再試行').click();
        await expect(page.getByText('該当する記録はありません。',{exact:true})).toBeVisible();
        oldResponse=page.waitForResponse(r => rpcMethod(r.request())==='getHistory' && !r.request().postDataJSON().args[0].day);
    } finally {hold.release();}
    await (await oldResponse).finished();
    await page.waitForTimeout(50);
    await expect(page.getByText('該当する記録はありません。',{exact:true})).toBeVisible();
    await expect(page.getByText('架空錠A 5mg ／ 服用 1 錠',{exact:true})).toHaveCount(0);
});

test('mobile 200% root text size, light/dark, reduced motion; no clipped navigation or running layout animation', async ({ page, preview }) => {
    await seed(page,preview);
    await page.setViewportSize({width:390,height:844});
    await page.emulateMedia({reducedMotion:'reduce'});
    await open(page,preview);
    const originalFont = await page.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize));
    await page.evaluate(() => {document.documentElement.style.fontSize='200%';});
    expect(await page.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize))).toBeGreaterThanOrEqual(originalFont*1.9);
    for(const theme of ['light','dark']) {
        await page.emulateMedia({colorScheme:theme,reducedMotion:'reduce'});
        await nav(page,'在庫').click();
        await expect(page.getByRole('heading',{name:'架空錠A 5mg',exact:true})).toBeVisible();
        await assertLayout(page);
        const motions=await page.evaluate(() => {
            const parse=s=>s.split(',').map(v=>v.trim().endsWith('ms')?parseFloat(v):parseFloat(v)*1000);
            return [...document.querySelectorAll('main *,nav *')].filter(n=>{
                const r=n.getBoundingClientRect();if(!r.width||!r.height)return false;
                const s=getComputedStyle(n);
                return (s.animationName!=='none' && Math.max(...parse(s.animationDuration))>10) ||
                    (s.transitionProperty!=='none' && Math.max(...parse(s.transitionDuration))>10);
            }).map(n=>n.className||n.tagName);
        });
        expect(motions).toEqual([]);
    }
});

test('partial linked QR requires explicit consent before analyzing finished candidates; reset and finish never change registered stock', async ({page,preview}) => {
    await open(page,preview);
    await nav(page,'お薬手帳').click();
    await button(page,'QR / CSV 取り込み').click();
    const file=page.getByLabel('QR画像・CSVファイル');
    const path=name=>fileURLToPath(new URL('../../tests/fixtures/qr/'+name,import.meta.url));
    await file.setInputFiles(path('utf8.png'));
    await expect(page.locator('#importCandidateSummary')).toHaveText('取り込み候補 1 件');
    await file.setInputFiles(path('sa_utf_8_1.png'));
    await expect(status(page)).toContainText('QR連結 1 / 2');
    await expect(page.locator('#importCandidateSummary')).toHaveText('取り込み候補 1 件');
    const analyzeRequests=[];
    page.on('request',r=>{
        if(r.url()===preview.origin+'/api/rpc' && rpcMethod(r)==='previewImport') analyzeRequests.push(r.postDataJSON().args);
    });
    const analyze=button(page,'解析・確認');
    page.once('dialog',async d=>{expect(d.type()).toBe('confirm');await d.dismiss();});
    await analyze.click();
    expect(analyzeRequests).toHaveLength(0);
    await expect(page.locator('#importCandidateSummary')).toHaveText('取り込み候補 1 件');
    await expect(page.getByText(/QR連結 1 \/ 2/).last()).toBeVisible();
    page.once('dialog',async d=>{expect(d.type()).toBe('confirm');await d.accept();});
    await analyze.click();
    await expect(page.locator('#importReviewSummary')).toContainText('連結QR未完了 1 組');
    expect(analyzeRequests).toEqual([[[fixture]]]);
    await expect(button(page,'このデータを登録')).toHaveCount(1);
    // A reset must first confirm destructive loss of pending linked parts.
    page.once('dialog',async d=>{expect(d.type()).toBe('confirm');await d.dismiss();});
    await button(page,'QR連結の読み取り状態をリセット').click();
    await expect(page.locator('#importReviewSummary')).toContainText('連結QR未完了 1 組');
    page.once('dialog',async d=>{expect(d.type()).toBe('confirm');await d.accept();});
    await button(page,'QR連結の読み取り状態をリセット').click();
    await expect(page.locator('#importCandidateSummary')).toHaveText('取り込み候補 1 件');
    await expect(page.getByText('連結QR未完了 1 組',{exact:false})).toHaveCount(0);
    await analyze.click();
    await expect(page.locator('#importReviewSummary')).toContainText('登録前確認 1 件');
    const confirm=page.getByRole('checkbox',{name:'調剤量・実残数・本人のデータであることを確認した'});
    await confirm.check();
    await page.getByLabel('確認した実在庫（錠）').first().fill('20');
    await expect(confirm).not.toBeChecked();
    expect((await api(page,preview,'getData')).lots).toHaveLength(0);
    await confirm.check();
    await button(page,'このデータを登録').click();
    await expect(page.locator('#importReviewSummary')).toContainText('登録済み 1 件');
    const before=(await api(page,preview,'getData')).lots.map(l=>({id:l.id,balance:l.balance}));
    expect(before).toHaveLength(2);
    const finish=page.locator('#importFinish');
    await expect(finish).toBeEnabled();
    await expect(finish).toBeVisible();
    await finish.click();
    await expect(page.locator('#importCandidateSummary')).toHaveText('取り込み候補 0 件');
    await expect(page.locator('#importReviewSummary')).toHaveCount(0);
    expect((await api(page,preview,'getData')).lots.map(l=>({id:l.id,balance:l.balance}))).toEqual(before);
});

test('recording into a different date requires explicit acknowledgement, no commit when unacknowledged', async ({page,preview}) => {
    const today=await seed(page,preview);
    await open(page,preview);
    const before=await api(page,preview,'getData');
    await button(page,'記録').first().click();
    const dialog=modal(page);
    const at=dialog.getByLabel('実際の日時（日本時間）');
    const initial=await at.inputValue();
    expect(initial.slice(0,10)).toBe(today);
    const tomorrow=new Date(Date.parse(today+'T00:00:00Z')+86400000).toISOString().slice(0,10);
    await at.fill(tomorrow+initial.slice(10));
    const confirm=dialog.getByRole('checkbox',{name:'予定日と実際の日付が異なることを確認した'});
    await expect(confirm).toBeVisible();
    await expect(confirm).not.toBeChecked();
    await expect(confirm).toHaveJSProperty('required',true);
    let requests=0;
    page.on('request',r=>{if(r.url()===preview.origin+'/api/rpc' && rpcMethod(r)==='mutate')requests++;});
    await button(dialog,'保存').click();
    await expect(dialog).toBeVisible();
    expect(requests).toBe(0);
    expect((await api(page,preview,'getData')).revision).toBe(before.revision);
    // Restore the date: no lingering confirmation should affect the valid operation.
    await at.fill(initial);
    await expect(confirm).not.toBeVisible();
    await button(dialog,'保存').click();
    await expect(dialog).not.toBeVisible();
    expect(requests).toBe(1);
    const after=await api(page,preview,'getData');
    expect(after.logs).toHaveLength(before.logs.length+1);
    expect(Object.keys(after.usedSlots)).toHaveLength(Object.keys(before.usedSlots).length+1);
});

test('committed save with a lost response is recovered without an extra write', async ({page,preview}) => {
    await open(page,preview);
    await nav(page,'在庫').click();
    await button(page,'薬剤を手動登録').click();
    await modal(page).getByLabel('薬剤名・規格').fill('架空の応答喪失');
    await modal(page).getByLabel('現在の数量').fill('2');
    let writes=0, checks=0;
    await page.route('**/api/rpc',async route=>{
        const method=rpcMethod(route.request());
        if(method==='mutate') {
            writes++;
            const response=await route.fetch();
            expect(response.ok()).toBe(true);
            const payload=await response.json();
            expect(payload.ok).toBe(true);
            // The worker has committed; the client never receives that response.
            await route.abort('failed');
        } else {
            if(method==='operationStatus') checks++;
            await route.continue();
        }
    });
    await button(modal(page),'保存').click();
    await expect(modal(page)).not.toBeVisible();
    await expect(status(page)).toContainText('保存しました');
    await expect(page.getByRole('heading',{name:'架空の応答喪失'})).toBeVisible();
    expect(writes).toBe(1);
    expect(checks).toBe(1);
    expect((await api(page,preview,'getData')).lots).toHaveLength(1);
});

// Shared design-system regression: computed styles and real geometry, not screenshot
// approval alone. These tests use the same isolated Worker + SQLite fixture above.
async function assertUnifiedDesign(page, { dialog = false, mobile = false } = {}) {
    const result = await page.evaluate(({ dialog, mobile }) => {
        const root = document.documentElement;
        const area = dialog ? document.querySelector('dialog[open]') : document.querySelector('#page');
        const visible = n => {const r=n.getBoundingClientRect(); return r.width>0&&r.height>0&&getComputedStyle(n).visibility!=='hidden';};
        const rect = n => n.getBoundingClientRect();
        const css = n => getComputedStyle(n);
        const px = v => Number.parseFloat(v);
        const near = (a,b) => Math.abs(a-b) <= 1;
        const violations = [];
        const check = (condition, desc) => { if (!condition) violations.push(desc); };
        const info = n => `${n.tagName}.${n.className}: ${n.textContent.trim().slice(0,30)}`;
        check(!!area, 'view missing');
        if (!area) return { violations };
        const tokens = {'--action-gap':8,'--section-gap':16,'--card-padding':16,'--control-radius':10};
        for (const [name, value] of Object.entries(tokens)) {
            check(near(px(css(root).getPropertyValue(name)), value), `token ${name}`);
        }
        const controlSelector = 'button, input:not([type=checkbox]):not([type=file]), select, summary';
        const controls = [...area.querySelectorAll(controlSelector)].filter(visible);
        const controlHeight=Math.max(48,3*px(css(root).fontSize));
        check(controls.length > 0, 'no visible control checked');
        const buttons = controls.filter(n=>n.tagName === 'BUTTON');
        for (const control of controls) {
            const s = css(control), r = rect(control);
            check(r.height >= controlHeight-1, `height ${r.height}: ${info(control)}`);
            check(near(px(s.minHeight), controlHeight), `min-height ${s.minHeight}: ${info(control)}`);
            if (control.tagName !== 'SUMMARY') {
                check(near(px(s.borderTopLeftRadius),10), `radius ${s.borderTopLeftRadius}: ${info(control)}`);
            }
        }
        for (const n of buttons) {
            check(!!n.closest('.actions, .action-row'), `button outside shared action layout: ${info(n)}`);
            const s=css(n), r=rect(n);
            // Different text lengths may wrap. Computed padding/font and a one-line
            // button must be identical regardless of primary/secondary/danger style.
            const range = document.createRange(); range.selectNodeContents(n);
            const lines = new Set([...range.getClientRects()].filter(r=>r.height>0).map(r=>Math.round(r.top)));
            const peers=[...n.parentElement.children].filter(x=>x!==n&&x.tagName==='BUTTON'&&visible(x)&&near(rect(x).top,r.top));
            if (lines.size===1 && !peers.some(x=>rect(x).height>controlHeight+1)) check(near(r.height,controlHeight), `single-line button height ${r.height}: ${info(n)}`);
            check(near(px(s.borderTopWidth),1), `button border ${s.borderTopWidth}: ${info(n)}`);
            check(r.width >= 43, `button width ${r.width}: ${info(n)}`);
        }
        let cards=0, groups=0;
        for (const card of area.querySelectorAll('.card')) if (visible(card)) {
            cards++;
            const s=css(card);
            check(near(px(s.borderTopLeftRadius),14), `card radius ${s.borderTopLeftRadius}: ${info(card)}`);
            check(near(px(s.marginTop),16)&&(near(px(s.marginBottom),16)||(card.matches('.card > :last-child')&&near(px(s.marginBottom),0))), `card margins: ${info(card)}`);
            for (const side of ['paddingTop','paddingRight','paddingBottom','paddingLeft']) {
                check(near(px(s[side]),16), `card ${side} ${s[side]}: ${info(card)}`);
            }
        }
        for (const group of area.querySelectorAll('.actions')) {
            if (!visible(group)) continue;
            const bs = [...group.children].filter(n => n.tagName==='BUTTON' && visible(n));
            if (!bs.length) continue;
            groups++;
            const g=rect(group), s=css(group);
            check(near(px(s.gap),8), `action gap ${s.gap}: ${info(group)}`);
            const inline=group.matches('.actions--inline, .pagination, .page-actions') || group.closest('.import-scanner-actions');
            // Each visual row of standard mobile actions fills the available
            // width, with equal widths and equal heights for peer actions.
            const rows=[];
            for (const b of bs) {
                const r=rect(b); let row=rows.find(x=>near(x[0].y,r.y));
                if (!row) { row=[]; rows.push(row); }
                row.push(r);
            }
            const buttonsOnly=bs.length === [...group.children].filter(visible).length;
            const arranged=rows.sort((a,b)=>a[0].top-b[0].top);
            for (const row of arranged) {
                row.sort((a,b)=>a.left-b.left);
                for (let i=1;buttonsOnly&&!inline&&i<row.length;i++) check(near(row[i].left-row[i-1].right,8), `row gap: ${info(group)}`);
                if (mobile && !inline && buttonsOnly) {
                    // A single button on its own row is also full width.
                    check(near(row[0].left,g.left)&&near(row.at(-1).right,g.right),`mobile row does not fill width: ${info(group)}`);
                    check(row.every(r=>near(r.width,row[0].width)&&near(r.height,row[0].height)),`mobile peer actions unequal: ${info(group)}`);
                }
            }
            for (let i=1;buttonsOnly&&!inline&&i<arranged.length;i++) {
                const priorBottom=Math.max(...arranged[i-1].map(r=>r.bottom));
                check(near(arranged[i][0].top-priorBottom,8),`vertical action gap: ${info(group)}`);
            }
            if (!mobile && !inline) {
                const justify=(dialog && group.closest('.dialog-footer')) || group.matches('.actions--end') ? 'right' : 'left';
                const first=rows[0][0], last=rows[0].at(-1);
                check(justify==='right'?near(last.right,g.right):near(first.left,g.left),
                    `${justify} action alignment: ${info(group)}`);
            }
        }
        let header;
        if (!dialog) {
            const heads = area.querySelectorAll(':scope > .page-header');
            check(heads.length===1, `expected one page header, got ${heads.length}`);
            const h=heads[0], title=h?.querySelector('h2');
            if (h && title) {
                const a=rect(area), b=rect(title), hr=rect(h), s=css(title);
                check(near(hr.left,a.left)&&near(hr.top,a.top), 'page header does not start at page origin');
                check(near(b.left,hr.left), 'page title not left aligned');
                check(near(px(css(h).marginBottom),16)&&near(px(css(h).gap),8), 'page header spacing');
                const action=h.querySelector('.page-actions');
                if (action) {
                    const ar=rect(action);
                    const prev=rect(action.previousElementSibling);
                    check(near(ar.top-prev.bottom,8)&&near(ar.left,hr.left)&&near(ar.right,hr.right), 'page toolbar spacing/alignment');

                }
                header={x:Math.round(b.left-a.left),y:Math.round(b.top-a.top),font:s.fontSize,line:s.lineHeight,weight:s.fontWeight};
            } else check(false,'page heading missing');
        }
        let footer;
        if (dialog) {
            const foot=area.querySelector('.dialog-footer'), body=area.querySelector('#dialogBody'), title=area.querySelector('#dialogTitle');
            check(!!foot && !!body && !!title,'dialog shell missing');
            if (foot&&body&&title) {
                const f=rect(foot), a=rect(area), b=rect(body), t=rect(title);
                const close=foot.querySelector('#cancel'), save=foot.querySelector('#save');
                const c=rect(close), s=rect(save);
                if(innerHeight>430) check(near(f.bottom,a.bottom-1), 'dialog footer not flush with shell');
                check(b.bottom <= f.top+1 && t.bottom<=b.top+1, 'dialog footer overlaps body/title');
                check(c.right <= s.left+1 || c.bottom<=s.top+1, 'close/save expected order');
                footer={left:Math.round(f.left-a.left),right:Math.round(a.right-f.right),padding:css(foot).paddingInlineStart,closeHeight:Math.round(c.height),saveHeight:Math.round(s.height)};
            }
        }
        return { violations, header, footer, cards, groups, controls:controls.length };
    },{dialog,mobile});
    expect(result.violations,JSON.stringify(result,null,2)).toEqual([]);
    return result;
}

async function exerciseUnifiedPages(page, preview, mobile) {
    let header;
    let cards=0,groups=0;
    const visit=async(name, ready) => {
        await nav(page,name).click();
        if (ready) await expect(ready).toBeVisible();
        const actual=await assertUnifiedDesign(page,{mobile});
        if (!header) header=actual.header;
        else expect(actual.header,`${name} heading geometry`).toEqual(header);
        await expect(page.locator('#refreshData')).toHaveCount(0);
        await expect(page.locator('#refreshWarning')).toBeHidden();
        await expect(button(page,'更新')).toHaveCount(0);
        await expect(button(page,'再読み込み')).toHaveCount(0);
        cards+=actual.cards; groups+=actual.groups;
    };
    await visit('今日',page.getByRole('progressbar'));
    await page.getByText('頓服・予定外の記録',{exact:true}).click();
    await assertUnifiedDesign(page,{mobile});
    await visit('お薬手帳',button(page,'原本CSV出力'));
    await button(page,'QR / CSV 取り込み').click();
    await expect(page.getByRole('heading',{name:'QR / CSV 取り込み'})).toBeVisible();
    await expect(page.locator('#refreshWarning')).toBeHidden();
    await expect(button(page,'再読み込み')).toHaveCount(0);
    const imported=await assertUnifiedDesign(page,{mobile});
    expect(imported.header,'import heading geometry').toEqual(header);
    // A genuine new import review, entered through visible controls (not generated DOM).
    const source=fixture.replaceAll('架空錠A','架空錠新規A').replaceAll('架空錠B','架空錠新規B');
    await page.getByLabel('QRの内容またはCSVを貼り付け').fill(source);
    await button(page,'文字列を追加').click();
    await button(page,'解析・確認').click();
    await expect(button(page,'このデータを登録')).toBeVisible();
    await assertUnifiedDesign(page,{mobile});
    await visit('在庫',page.getByRole('heading',{name:'架空錠A 5mg',exact:true}));
    await visit('服薬履歴',page.getByText('架空錠A 5mg ／ 服用 1 錠',{exact:true}));
    await visit('設定',page.getByRole('link',{name:/ZXing/}).first());
    expect(cards).toBeGreaterThan(8);
    expect(groups).toBeGreaterThan(8);
}

for (const { width,height,mobile } of [
    {width:320,height:568,mobile:true}, {width:390,height:844,mobile:true},
    {width:430,height:932,mobile:true}, {width:800,height:800,mobile:false},
    {width:1280,height:800,mobile:false}
]) {
    test(`shared design contract: six populated pages at ${width}px`,async({page,preview})=>{
        await seed(page,preview);
        await page.setViewportSize({width,height});
        await open(page,preview);
        await exerciseUnifiedPages(page,preview,mobile);
    });
    if (![320,390,1280].includes(width)) continue;
    test(`shared dialog geometry and action semantics at ${width}px`,async({page,preview})=>{
        await seed(page,preview);
        await page.setViewportSize({width,height});
        await open(page,preview);
        let footer;
        const inspect=async(launch,{destructive=false}={})=>{
            await launch.click();
            await expect(modal(page)).toBeVisible();
            const result=await assertUnifiedDesign(page,{dialog:true,mobile});
            if (!footer) footer=result.footer;
            else expect(result.footer,'same dialog footer dimensions').toEqual(footer);
            const save=modal(page).locator('#save');
            const cancel=modal(page).locator('#cancel');
            await expect(cancel).toHaveClass(/\bsecondary\b/);
            if (destructive) await expect(save).toHaveClass(/\bdanger\b/);
            else await expect(save).not.toHaveClass(/\bdanger\b/);
            await cancel.click();
            await expect(modal(page)).not.toBeVisible();
        };
        await inspect(button(page,'記録').first());
        await nav(page,'在庫').click();
        await inspect(button(page,'薬剤を手動登録'));
        // Multi-lot cards lazily build details only when expanded.
        const firstDetails=page.locator('#page details').first();
        if (!(await firstDetails.evaluate(n=>n.open))) await firstDetails.locator('summary').click();
        await inspect(button(firstDetails,'服薬予定設定').first());
        await inspect(button(firstDetails,'残数調整').first());
        await nav(page,'お薬手帳').click();
        await expect(button(page,'取り込み取消')).toHaveClass(/\bdanger\b/);
        await inspect(button(page,'取り込み取消'),{destructive:true});
        await nav(page,'服薬履歴').click();
        await expect(button(page,'この薬剤の記録を取り消す')).toHaveClass(/\bdanger\b/);
        await inspect(button(page,'この薬剤の記録を取り消す'),{destructive:true});
        // Opening/closing confirmation dialogs must leave the dummy ledger unchanged.
        const state=await api(page,preview,'getData');
        expect(state.lots).toHaveLength(3);
        expect(state.logs).toHaveLength(1);
    });
}

// Text enlargement is not a reason to shrink controls or break the hierarchy.
test('shared controls preserve scalable minimum and toolbar alignment at 200% text',async({page,preview})=>{
    await seed(page,preview);
    await page.setViewportSize({width:390,height:844});
    await open(page,preview);
    await page.evaluate(()=>document.documentElement.style.fontSize='200%');
    expect(await page.evaluate(()=>parseFloat(getComputedStyle(document.documentElement).fontSize))).toBeGreaterThanOrEqual(32);
    await exerciseUnifiedPages(page,preview,true);
    await nav(page,'在庫').click();
    await button(page,'薬剤を手動登録').click();
    await expect(modal(page)).toBeVisible();
    await assertUnifiedDesign(page,{dialog:true,mobile:true});
    await modal(page).locator('#cancel').click();
    await expect(modal(page)).not.toBeVisible();
});

// Short landscape uses the whole dialog as a scroll area rather than forcing
// title and footer to consume the available form height. The actual controls
// must remain reachable above the underlying fixed navigation.
test('shared dialog controls remain reachable in short landscape',async({page,preview})=>{
    await seed(page,preview);
    await page.setViewportSize({width:568,height:320});
    await open(page,preview);
    await nav(page,'在庫').click();
    await button(page,'薬剤を手動登録').click();
    await expect(modal(page)).toBeVisible();
    await assertUnifiedDesign(page,{dialog:true,mobile:true});
    for (const control of [modal(page).getByLabel('薬剤名・規格'),modal(page).getByLabel('薬局・購入先'),modal(page).locator('#save'),modal(page).locator('#cancel')]) {
        await control.scrollIntoViewIfNeeded();
        const hit=await control.evaluate(n=>{const r=n.getBoundingClientRect();return n.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));});
        expect(hit).toBe(true);
    }
    await modal(page).locator('#cancel').click();
    await expect(modal(page)).not.toBeVisible();
});
