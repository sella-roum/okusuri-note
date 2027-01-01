import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../web/client.js', import.meta.url), 'utf8');
const qrSupport = readFileSync(new URL('../web/qr-support.js', import.meta.url), 'utf8');
const today = '2027-01-02';

const walk = (node) => [node, ...node.children.flatMap(walk)];
const exact = (root, tag, text) =>
    walk(root).find((node) => node.tag === tag && node.textContent === text);
const containing = (root, tag, text) =>
    walk(root).find((node) => node.tag === tag && node.textContent.includes(text));
const byAttribute = (root, key, value) =>
    walk(root).find((node) => node.attributes[key] === value);

class Element {
    constructor(tag = 'div') {
        Object.assign(this, {
            tag,
            children: [],
            attributes: {},
            disabled: false,
            hidden: false,
            required: false,
            checked: false,
            dataset: {},
            value: '',
            isConnected: true,
            classList: { contains: () => false, toggle() {} },
            text: ''
        });
    }
    set textContent(value) {
        this.text = value;
        this.replaceChildren();
    }
    get textContent() {
        return this.text + this.children.map((child) => child.textContent).join('');
    }
    get childNodes() {
        return this.children;
    }
    get options() {
        return this.children;
    }
    append(...children) {
        for (const child of children) {
            // Approximate the browser's default first option selection.
            if (this.tag === 'select' && !this.children.length) this.value = child.value;
            child.parentElement = this;
            this.children.push(child);
        }
    }
    prepend(...children) {
        for (const child of children) child.parentElement = this;
        this.children.unshift(...children);
    }
    replaceChildren(...children) {
        for (const child of this.children)
            for (const descendant of walk(child)) descendant.isConnected = false;
        this.children = [];
        this.append(...children);
    }
    remove() {
        this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
        this.isConnected = false;
    }
    setAttribute(key, value) {
        this.attributes[key] = String(value);
    }
    addEventListener() {}
    querySelectorAll(selector) {
        return walk(this).slice(1).filter((node) => selector.split(',').includes(node.tag));
    }
    focus() {}
    contains() {
        return false;
    }
    scrollIntoView() {}
}

// Synthetic client DOM; exercise real view builders and event handlers only.
// Native HTML validation, visual layout and actual RPC are tested elsewhere.
function setup() {
    const nodes = new Map();
    const document = {
        createElement: (tag) => new Element(tag),
        getElementById(id) {
            if (!nodes.has(id)) nodes.set(id, new Element());
            return nodes.get(id);
        },
        body: new Element('body'),
        documentElement: new Element('html'),
        hidden: false,
        addEventListener() {}
    };
    const ctx = vm.createContext({
        document,
        window: { addEventListener() {}, scrollTo() {}, confirm: () => true, isSecureContext: true },
        navigator: {},
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        setInterval: () => 0,
        clearTimeout() {},
        setTimeout(fn) {
            fn();
            return 0;
        },
        TextEncoder,
        TextDecoder,
        Element
    });
    assert.ok(source.endsWith('initialize();\n'));
    vm.runInContext(qrSupport, ctx);
    vm.runInContext(source.slice(0, -'initialize();\n'.length), ctx);
    const ev = (script) => vm.runInContext(script, ctx);
    const lot = {
        id: 'r-dummy-lot-00001',
        name: '架空薬A',
        unit: '錠',
        date: today,
        pharmacy: '架空薬局A',
        code: '',
        codeType: '',
        importHash: '',
        balance: 100000,
        schedule: { mode: 'off', slots: [] }
    };
    const other = {
        ...lot,
        id: 'r-dummy-lot-00002',
        date: '2026-12-31',
        pharmacy: '架空薬局B',
        balance: 0,
        schedule: {
            mode: 'daily',
            start: '2027-01-01',
            end: '2027-01-05',
            slots: [{ time: '08:00', qty: 100000, label: '朝' }]
        }
    };
    Object.assign(ctx, { lot, other, today, testRoot: new Element() });
    ev(`
        data = { lots:[lot,other], imports:[], logs:[], usedSlots:{},
            adjustments:[], today, revision:7 };
        dialog = (title, build, action) => {
            testRoot = new Element();
            globalThis.lastGet = build(testRoot);
            globalThis.lastAction = action;
        };
    `);
    return {
        ctx,
        ev,
        root: () => ctx.testRoot,
        page(build) {
            ctx.testRoot = new Element();
            ev(build + '(testRoot)');
            return ctx.testRoot;
        }
    };
}

test('schedule warning is limited to overlapping daily ranges and captures stale-revision token', () => {
    const h = setup();
    h.ev('scheduleEdit(lot)');
    const p = h.root();
    const mode = byAttribute(p, 'aria-label', '予定種別');
    const [start, end] = walk(p).filter((n) => n.tag === 'input' && n.type === 'date');
    const replacement = walk(p).find((n) => n.type === 'checkbox');
    assert.equal(replacement.disabled, true);
    assert.equal(replacement.required, false);

    mode.value = 'daily';
    mode.onchange();
    assert.equal(replacement.disabled, false);
    assert.equal(replacement.required, true);
    assert.equal(containing(p, 'p', '予定期間が重複').hidden, false);

    start.value = '2027-01-06'; // outside old schedule period
    start.oninput();
    assert.equal(replacement.disabled, true);
    assert.equal(replacement.required, false);
    assert.equal(containing(p, 'p', '予定期間が重複').hidden, true);

    start.value = '2027-01-03'; // overlapping, but future switch prohibited
    start.oninput();
    assert.equal(replacement.disabled, true);
    assert.equal(containing(p, 'p', '未来開始').hidden, false);

    start.value = today;
    start.oninput();
    assert.equal(replacement.disabled, false);
    replacement.checked = true;
    h.ev('data.revision = 8'); // another operation commits after opening the modal
    assert.equal(h.ctx.lastGet().expectedRevision, 7);
    assert.equal(h.ctx.lastGet().replaceOthers, true);
    end.value = '2027-01-02';
    end.oninput();
    assert.equal(replacement.checked, false); // need confirmation for revised range
    mode.value = 'off';
    mode.onchange();
    assert.equal(replacement.disabled, true);
    assert.equal(replacement.required, false);
    assert.equal(h.ctx.lastGet().schedule.mode, 'off');
});

test('schedule slot controls disable at the 12-slot limit and reopen after removal', () => {
    const h = setup();
    h.ev('scheduleEdit(lot)');
    const p = h.root();
    const mode = byAttribute(p, 'aria-label', '予定種別');
    mode.value = 'daily';
    mode.onchange();
    const add = exact(p, 'button', 'タイミングを追加');
    for (let i = 1; i < 12; i++) add.onclick();
    assert.equal(add.disabled, true);
    assert.equal(h.ctx.lastGet().schedule.slots.length, 12);
    exact(p, 'button', '削除').onclick();
    assert.equal(add.disabled, false);
    assert.equal(h.ctx.lastGet().schedule.slots.length, 11);
});

test('scheduled record explicitly confirms another actual date and warns of insufficient stock', () => {
    const h = setup();
    h.ev("takeDialog([{lotId:lot.id,slot:lot.id+'|2027-01-02|08:00',qty:100000}])");
    const p = h.root();
    const actual = walk(p).find((n) => n.type === 'datetime-local');
    const confirmation = containing(p, 'label', '予定日と実際の日付が異なることを確認した');
    const checkbox = confirmation.children[0];
    actual.value = '2027-01-01T12:00';
    actual.oninput();
    assert.equal(confirmation.hidden, false);
    assert.equal(checkbox.required, true);
    assert.equal(checkbox.disabled, false);
    assert.equal(checkbox.checked, false);
    assert.equal(h.ctx.lastGet().items[0].slot, h.ctx.lot.id + '|2027-01-02|08:00');

    actual.value = '2027-01-02T12:00';
    actual.oninput();
    assert.equal(confirmation.hidden, true);
    assert.equal(checkbox.required, false);
    assert.equal(checkbox.disabled, true);

    const qty = walk(p).find((n) => n.type === 'number');
    qty.value = '2';
    qty.oninput();
    assert.equal(containing(p, 'p', '選択した在庫の残数を超えています。').hidden, false);
    qty.value = '1';
    qty.oninput();
    assert.equal(containing(p, 'p', '選択した在庫の残数を超えています。'), undefined);
    const state = byAttribute(p, 'aria-label', '架空薬A の服用状態');
    state.value = 'skipped';
    state.onchange();
    assert.equal(qty.disabled, true);
    assert.equal(qty.required, false);
    assert.equal(h.ctx.lastGet().items[0].qty, '0');
});

test('split-dose allocation warning clears when explicit consumption matches the recorded amount', () => {
    const h = setup();
    h.ev("other.balance=300000; takeDialog([{lotId:lot.id,qty:200000}])");
    const p = h.root();
    const split = containing(p, 'label', '複数の調剤分から使用した').children[0];
    split.checked = true;
    split.onchange();
    const [, first, second] = walk(p).filter((n) => n.type === 'number');
    first.value = '1';
    first.oninput();
    assert.equal(containing(p, 'p', '在庫内訳の合計と服用量を一致').hidden, false);
    first.value = '2';
    first.oninput();
    assert.equal(containing(p, 'p', '在庫内訳が残数を超えています。').hidden, false);
    first.value = '1';
    second.value = '1';
    second.oninput();
    assert.equal(containing(p, 'p', '在庫内訳が残数を超えています。'), undefined);
    assert.equal(containing(p, 'p', '在庫内訳の合計と服用量を一致'), undefined);
    assert.equal(h.ctx.lastGet().items[0].allocations.length, 2);
});

test('restore and uncertain-save controls expose their actual availability', () => {
    const h = setup();
    let p = h.page('settingsPage');
    assert.equal(exact(p, 'button', '復元を確認').disabled, true);
    assert.equal(byAttribute(p, 'aria-label', 'バックアップファイル').disabled, true);
    assert.equal(exact(p, 'button', '保存結果を確認').disabled, true);
    assert.equal(exact(p, 'button', '未確定操作を解除').disabled, true);
    assert.ok(exact(p, 'p', '未確定の保存はありません。'));

    h.ev("memoryPending='r-dummy-pending-00001'; data.revision=1");
    p = h.page('settingsPage');
    assert.equal(exact(p, 'button', '復元を確認').disabled, false);
    assert.equal(byAttribute(p, 'aria-label', 'バックアップファイル').disabled, false);
    assert.equal(exact(p, 'button', '保存結果を確認').disabled, false);
    assert.equal(exact(p, 'button', '未確定操作を解除').disabled, false);
    assert.ok(exact(p, 'p', '保存結果の確認が必要です。'));
});

test('stock search matches visible lots only and keeps an explicitly collapsed single-lot card', () => {
    const h = setup();
    h.ev("other.schedule={mode:'off',slots:[]}");
    const p = h.page('stockPage');
    const search = walk(p).find((node) => node.type === 'search');
    let details = walk(p).find((node) => node.tag === 'details');
    assert.equal(details.open, true);
    details.open = false;
    details.ontoggle();
    search.value = '架空薬局A';
    search.oninput();
    details = walk(p).find((node) => node.tag === 'details');
    assert.equal(details.open, false);

    search.value = '架空薬局B';
    search.oninput();
    assert.ok(exact(p, 'p', '該当する在庫はありません。'));
    assert.equal(walk(p).find((node) => node.tag === 'details'), undefined);

    const showZero = walk(p).find((node) => node.type === 'checkbox');
    showZero.checked = true;
    showZero.onchange();
    assert.ok(walk(p).find((node) => node.tag === 'details'));
});

test('import cancellation explicitly identifies the visit and captures a stale-revision token', () => {
    const h = setup();
    h.ev(`
        lot.importHash='test-hash'; lot.visitIndex=0;
        bookCache=[{hash:lot.importHash,visits:[{date:today,pharmacy:lot.pharmacy,hospital:'架空病院A'}]}];
    `);
    const p = h.page('bookPage');
    exact(p, 'button', '取り込み取消').onclick();
    assert.ok(containing(h.root(), 'p', today + ' ／ 架空薬局A'));
    h.ev('data.revision = 8');
    assert.equal(h.ctx.lastGet().expectedRevision, 7);
    assert.equal(h.ctx.lastGet().hash, 'test-hash');
    assert.equal(h.ctx.lastAction, 'cancelImport');
});

test('confirmation for one uncertain operation cannot clear another tab’s replacement marker', () => {
    const h = setup();
    h.ev("memoryPending='r-dummy-original-pending'; window.confirm=()=>{memoryPending='r-dummy-replacement-pending';return true;};");
    const p = h.page('settingsPage');
    exact(p, 'button', '未確定操作を解除').onclick();
    assert.equal(h.ev('pendingId()'), 'r-dummy-replacement-pending');
});
