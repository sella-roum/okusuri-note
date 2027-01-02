import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../web/client.js', import.meta.url), 'utf8');
const support = readFileSync(new URL('../web/qr-support.js', import.meta.url), 'utf8');
function deferred() {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    return { promise, resolve };
}

// A deterministic DOM/state machine. These tests observe control states at the
// promise boundary, not visual timing or screen-reader behavior.
function setup(fetcher = async () => {
    throw Error('Unexpected request');
}) {
    const nodes = [], events = new Map();
    const document = { hidden: false, documentElement: { dataset: {} } };
    const body = make('body', '', true);
    document.body = body;
    document.activeElement = body;
    function make(tag, id = '', connected = false) {
        const classes = new Set(), attrs = {};
        let disabled = false, content = '';
        const n = {
            tagName: tag.toUpperCase(), id, isConnected: connected, children: [], dataset: {},
            hidden: false, open: false, textWrites: 0, lastScroll: null,
            get childNodes() { return this.children; },
            get textContent() { return content; },
            set textContent(value) { content = String(value ?? ''); this.textWrites++; },
            get disabled() { return disabled; },
            set disabled(value) {
                disabled = Boolean(value);
                if (disabled && document.activeElement === this) document.activeElement = body;
            },
            classList: {
                contains: (c) => classes.has(c),
                toggle: (c, value) => value ? classes.add(c) : classes.delete(c)
            },
            setAttribute(k, v) { attrs[k] = String(v); },
            getAttribute(k) { return attrs[k] ?? null; },
            removeAttribute(k) { delete attrs[k]; },
            addEventListener() {},
            append(...list) { list.forEach((x) => { this.children.push(x); connect(x, this.isConnected); }); },
            replaceChildren(...list) { this.children.forEach((x) => connect(x, false)); this.children = []; this.append(...list); },
            querySelector(selector) {
                if (selector === 'h2, h3') return this.children.find(x => ['H2','H3'].includes(x.tagName)) || null;
                return null;
            },
            matches(selector) { return ['INPUT','TEXTAREA','SELECT'].includes(this.tagName) && selector.includes('input'); },
            focus() { if (this.isConnected && !this.disabled && !this.hidden) document.activeElement = this; },
            scrollIntoView(options) { this.lastScroll = options; },
            contains(x) { return this.children.some(y => y === x || y.contains(x)); },
        };
        nodes.push(n);
        return n;
    }
    function connect(node, connected) {
        node.isConnected = connected;
        if (!connected && document.activeElement === node) document.activeElement = body;
        node.children.forEach(x => connect(x, connected));
    }
    for (const [tag, id] of [
        ['nav','nav'], ['section','page'], ['div','status'], ['dialog','dialog'],
        ['div','dialogBody'], ['div','dialogStatus'], ['button','save'],
        ['button','cancel'], ['div','refreshWarning'], ['div','refreshWarningText'], ['button','retryRefresh'], ['form','dialogForm']
    ]) {
        const n = make(tag,id,true);

    }
    const lookup=(id)=>nodes.findLast(n=>n.isConnected && n.id===id) || null;
    document.getElementById = lookup;
    lookup('refreshWarning').hidden=true;
    lookup('refreshWarning').append(lookup('refreshWarningText'),lookup('retryRefresh'));
    document.createElement = tag => make(tag);
    document.querySelectorAll = () => nodes.filter(n=>n.isConnected && ['BUTTON','INPUT','TEXTAREA','SELECT'].includes(n.tagName));
    document.addEventListener = (name, fn) => events.set(name,fn);
    const window = {
        addEventListener(name, fn) { events.set(name,fn); }, scrollTo(){}, isSecureContext: true,
        ZXing: { QRCodeReader: class {}, RGBLuminanceSource: class {} }
    };
    const ctx = vm.createContext({
        document, window, navigator: {}, fetch:fetcher,
        TextDecoder, TextEncoder, Uint8Array, Uint8ClampedArray,
        Date, JSON, setInterval: ()=>0, setTimeout, clearTimeout,
        localStorage:{ getItem:()=>null,setItem(){},removeItem(){} }
    });
    assert.ok(source.endsWith('initialize();\n'));
    vm.runInContext(support,ctx);
    vm.runInContext(source.slice(0,-'initialize();\n'.length),ctx);
    const ev=(s)=>vm.runInContext(s,ctx);
    ev(`
        globalThis.renderCount = 0;
        globalThis.callbackCount = 0;
        todayPage = stockPage = settingsPage = (p) => {
            renderCount++;
            const h=el('h2','fixture');
            const b=button('通常操作',()=>{callbackCount++;});
            b.id='fixtureAction';
            const d=button('選択不可',()=>{callbackCount++;});
            d.id='alreadyDisabled'; d.disabled=true;
            p.append(h,b,d);
        };
        ready=true;
        data={...data,revision:7,today:'2027-01-02'};
    `);
    return { ctx, ev, make, body, document, el:lookup };
}
const rpc = result => ({status:200,ok:true,json:async()=>({ok:true,result})});

test('run announces pending before promise completion, locks re-render and blocks duplicate input', async () => {
    const h=setup(), d=deferred();
    h.ev('render()');
    h.el('fixtureAction').focus();
    h.ctx.pending=d.promise;
    const task=h.ev(`run(async () => {
        render();
        await pending;
        status('更新しました');
    })`);
    assert.equal(h.el('status').textContent,'処理中…');
    assert.equal(h.el('page').getAttribute('aria-busy'),'true');
    assert.equal(h.body.getAttribute('aria-busy'),null);
    assert.equal(h.el('fixtureAction').disabled,true);
    assert.equal(h.el('alreadyDisabled').disabled,true);
    await h.ev('run(async ()=>{callbackCount++;})');
    h.ev("button('遅延追加',()=>{callbackCount++;}).onclick()");
    h.ev("navigate('在庫')");
    assert.equal(h.ev('callbackCount'),0);
    assert.equal(h.ev('page'),'今日');
    d.resolve(); await task;
    assert.equal(h.el('status').textContent,'更新しました');
    assert.equal(h.el('page').getAttribute('aria-busy'),'false');
    assert.equal(h.el('fixtureAction').disabled,false);
    assert.equal(h.el('alreadyDisabled').disabled,true);
    assert.equal(h.document.activeElement,h.el('fixtureAction'));
    assert.equal(h.body.dataset.busy,'false');
});
test('no-op restores important warning; failure displays error and allows retry', async () => {
    const h=setup();
    h.ev("status('保存結果未確定',true)");
    await h.ev('run(async()=>{})');
    assert.equal(h.el('status').textContent,'保存結果未確定');
    assert.ok(h.el('status').classList.contains('warn'));
    await h.ev("run(async()=>{throw Error('通信エラー')})");
    assert.equal(h.el('status').textContent,'通信エラー');
    assert.ok(h.el('status').classList.contains('warn'));
    h.ev("status('通信エラー',true)");
    const writes=h.el('status').textWrites;
    h.ev("status('通信エラー',true)");
    assert.equal(h.el('status').textWrites,writes);
    await h.ev("run(async()=>status('再試行成功'))");
    assert.equal(h.el('status').textContent,'再試行成功');
    assert.ok(!h.el('status').classList.contains('warn'));
});
test('dialog pending is not mistaken for persisted success; failure keeps focus in modal', async () => {
    const h=setup(),d=deferred();
    h.el('dialog').open=true;
    h.el('save').focus();
    h.ctx.pending=d.promise;
    const task=h.ev("run(async()=>{await pending;throw Error('失敗')})");
    assert.equal(h.el('dialogStatus').textContent,'保存中…');
    assert.equal(h.el('save').textContent,'保存中…');
    assert.equal(h.el('dialogBody').getAttribute('aria-busy'),'true');
    d.resolve();await task;
    assert.equal(h.el('dialogStatus').textContent,'失敗');
    assert.ok(h.el('dialogStatus').classList.contains('warn'));
    assert.equal(h.el('save').textContent,'保存');
    assert.equal(h.el('save').disabled,false);
    assert.equal(h.document.activeElement,h.el('save'));
});
test('navigation focuses new page heading, clears success and keeps unresolved warnings', () => {
    const h=setup();h.ev("render();status('保存しました');navigate('在庫')");
    assert.equal(h.el('status').textContent,'');
    assert.equal(h.document.activeElement,h.el('page').querySelector('h2, h3'));
    assert.equal(h.document.activeElement.tabIndex,-1);
    h.ev("status('未確定',true);navigate('設定')");
    assert.equal(h.el('status').textContent,'未確定');
});
test('late automatic read cannot replace a newer accepted snapshot with same revision', async () => {
    const d=deferred(),h=setup(()=>d.promise);
    const pending=h.ev('refresh()');
    h.ev("acceptData({...data,today:'2027-01-03'})");
    d.resolve(rpc({revision:7,today:'2027-01-02'}));await pending;
    assert.equal(h.ev('data.today'),'2027-01-03');
    assert.equal(h.ev('renderCount'),0);
});
test('automatic refresh does not discard a form while input has focus', async () => {
    const d=deferred();let calls=0;
    const h=setup(()=>{calls++;return d.promise});
    const field=h.make('input','filter',true);field.focus();
    const pending=h.ev('refresh()');
    assert.equal(calls,1); // still perform authenticated read while editing
    d.resolve(rpc({revision:8,today:'2027-01-03'}));await pending;
    assert.equal(calls,1);
    assert.equal(h.ev('data.revision'),7);
    assert.equal(h.ev('renderCount'),0);
    assert.equal(h.document.activeElement,field);
});
test('editing does not prevent auto-refresh from noticing unauthorized access', async () => {
    const h=setup(async()=>({status:403,ok:false}));
    const field=h.make('input','filter',true);field.focus();
    await h.ev('refresh()');
    assert.equal(h.ev('accessDenied'),true);
    assert.equal(h.ev('data.revision'),undefined);
    assert.equal(h.ev('ready'),false);
});
test('initial failure presents stable enabled retry; next request renders current data', async () => {
    let calls=0;
    const h=setup(async()=>{
        if(++calls===1) throw Error('offline');
        return rpc({revision:8,today:'2027-01-02'});
    });
    h.ev('ready=false');
    assert.equal(h.el('initialReload'),null);
    await h.ev('initialize()');
    const retry=h.el('initialReload');
    assert.ok(retry);
    assert.equal(retry.disabled,false);
    assert.equal(h.el('status').textContent,'通信エラー');
    assert.equal(h.document.activeElement,retry);
    await retry.onclick();
    assert.equal(calls,2);
    assert.equal(h.el('status').textContent,'');
    assert.equal(h.el('fixtureAction').disabled,false);
    assert.equal(h.ev('data.revision'),8);
    assert.equal(h.document.activeElement,h.el('page').querySelector('h2, h3'));
});

test('automatic getData failure preserves snapshot, unrelated warnings and enables retry until successful read', async()=>{
    let calls=0;
    const h=setup(async()=>{ if(++calls<3) throw Error('offline'); return rpc({revision:8,today:'2027-01-02'}); });
    h.ev("render();status('保存結果未確定',true)");
    assert.equal(h.el('refreshWarning').hidden,true);
    await h.ev('refresh()');
    assert.equal(h.el('refreshWarning').hidden,false);
    assert.equal(h.ev('data.revision'),7);
    assert.equal(h.el('status').textContent,'保存結果未確定');
    await h.ev('refresh(true)');
    assert.equal(h.el('refreshWarning').hidden,false);
    assert.equal(h.ev('data.revision'),7);
    await h.ev('refresh(true)');
    assert.equal(calls,3);
    assert.equal(h.el('refreshWarning').hidden,true);
    assert.equal(h.ev('data.revision'),8);
    assert.equal(h.el('status').textContent,'保存結果未確定');
});
test('late getData failure does not show retry after a newer accepted snapshot',async()=>{
    const d=deferred(), h=setup(()=>d.promise);
    const task=h.ev('refresh()');
    h.ev("acceptData({...data,revision:8})");
    d.resolve({status:503,ok:false,json:async()=>({ok:false,error:'通信エラー'})});
    await task;
    assert.equal(h.el('refreshWarning').hidden,true);
    assert.equal(h.ev('data.revision'),8);
});
test('retry requests coalesce, retain QR/setting drafts, and clear warning on successful read',async()=>{
    const d=deferred();let calls=0;
    const h=setup(()=>{calls++;return d.promise;});
    h.ev("page='取り込み';pasteDraft='example';setRefreshFailure(true)");
    const task=h.ev('refresh(true)');
    assert.equal(h.el('retryRefresh').getAttribute('aria-disabled'),'true');
    await h.ev('refresh(true)');
    assert.equal(calls,1);
    d.resolve(rpc({revision:8,today:'2027-01-02'}));await task;
    assert.equal(h.el('refreshWarning').hidden,true);
    assert.equal(h.ev('pasteDraft'),'example');
    assert.equal(h.ev('renderCount'),0);
    assert.equal(h.el('retryRefresh').getAttribute('aria-disabled'),null);
});
