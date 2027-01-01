import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../web/client.js', import.meta.url), 'utf8');
const support = readFileSync(new URL('../web/qr-support.js', import.meta.url), 'utf8');

// Small DOM double: exercise actual dialog initialisation and rendered action
// callbacks without starting a preview server or accessing any medication data.
function element(tag = 'div') {
    return {
        tag, children: [], value: '', dataset: {}, required: false, disabled: false,
        hidden: false, isConnected: true,
        classList: { add() {}, contains() { return false; }, toggle() {} },
        addEventListener() {}, setAttribute() {}, focus() {},
        append(...xs) {
            for (const x of xs) {
                this.children.push(x);
                if (typeof x === 'object') x.parentElement = this;
            }
        },
        prepend(...xs) {
            for (const x of xs) {
                this.children.unshift(x);
                if (typeof x === 'object') x.parentElement = this;
            }
        },
        replaceChildren(...xs) { this.children = []; this.append(...xs); },
        querySelectorAll() { return []; },
        get childNodes() { return this.children; }
    };
}
function setup() {
    const nodes = new Map();
    const document = {
        body: element('body'), documentElement: element('html'), addEventListener() {},
        getElementById(id) {
            if (!nodes.has(id)) nodes.set(id, element());
            return nodes.get(id);
        },
        createElement: element, querySelectorAll() { return []; }
    };
    const ctx = vm.createContext({
        document, window: { addEventListener() {} }, navigator: {},
        localStorage: { getItem() { return null; } }, TextDecoder, TextEncoder,
        setInterval() {}, setTimeout() {}, clearTimeout() {}, JSON,
        newContainer: () => element(), pageNode: element(), result: null, lastStatus: null
    });
    assert.ok(source.endsWith('initialize();\n'));
    vm.runInContext(support, ctx);
    vm.runInContext(source.slice(0, -'initialize();\n'.length), ctx);
    const ev = code => vm.runInContext(code, ctx);
    ev("dialog = (title, build, action) => { result = { title, action, payload: build(newContainer())() }; }; status=(message,error)=>{ lastStatus={message,error}; };");
    return { ctx, ev };
}
function find(node, predicate) {
    if (predicate(node)) return node;
    for (const child of node.children || []) {
        const found = find(child, predicate);
        if (found) return found;
    }
    return null;
}
const lot = (time) => ({
    id: 'r-synthetic-revision-fixture', name: '架空薬', date: '2027-01-01',
    unit: '錠', usage: '架空用法', balance: 1000000, pharmacy: '架空薬局',
    importHash: 'synthetic-import', visitIndex: 0,
    schedule: { mode: 'daily', start: '2027-01-01', end: '', slots: [
        { time, qty: 100000, label: time }
    ] }
});
test('schedule dialog uses fresh lot values, not closed-over import card values', () => {
    const {ctx,ev}=setup();
    ctx.oldLot=lot('08:00');
    ctx.freshLot=lot('12:00');
    ev("data={lots:[freshLot],revision:4,today:'2027-01-02'}; scheduleEdit(oldLot);");
    assert.equal(ctx.result.payload.expectedRevision,4);
    assert.equal(ctx.result.payload.schedule.slots[0].time,'12:00');
});
test('removed lot cannot start stale schedule editing', () => {
    const {ctx,ev}=setup();ctx.oldLot=lot('08:00');
    ev("data={lots:[],revision:4,today:'2027-01-02'}; scheduleEdit(oldLot);");
    assert.equal(ctx.result,null);
    assert.equal(ctx.lastStatus.error,true);
    assert.match(ctx.lastStatus.message,/更新/);
});
test('cancel import action captures displayed revision even if data changes before activating old control', () => {
    const {ctx,ev}=setup();ctx.oldLot=lot('08:00');
    ev("data={lots:[oldLot],revision:3,today:'2027-01-02'}; bookCache=[{hash:oldLot.importHash,visits:[{date:oldLot.date,pharmacy:oldLot.pharmacy,hospital:'架空病院'}]}]; bookPage(pageNode);");
    const oldButton=find(ctx.pageNode,n=>n.tag==='button'&&n.textContent==='取り込み取消');
    assert.ok(oldButton);
    ev("data.revision=4;");
    oldButton.onclick();
    assert.equal(ctx.result.action,'cancelImport');
    assert.equal(ctx.result.payload.hash,ctx.oldLot.importHash);
    assert.equal(ctx.result.payload.expectedRevision,3);
});
