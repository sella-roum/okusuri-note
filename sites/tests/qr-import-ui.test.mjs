import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../web/client.js', import.meta.url), 'utf8');
const support = readFileSync(new URL('../web/qr-support.js', import.meta.url), 'utf8');

function setup() {
    const nodes = new Map();
    const node = () => ({
        addEventListener() {}, focus() {}, scrollIntoView() {},
        setAttribute() {}, removeAttribute() {},
        dataset: {}, hidden: false, disabled: false,
        classList: { contains: () => false, toggle() {} }
    });
    const document = {
        hidden: false,
        body: { ...node(), replaceChildren() {} }, documentElement: { dataset: {} },
        addEventListener() {},
        getElementById(id) {
            if (!nodes.has(id)) nodes.set(id, node());
            return nodes.get(id);
        },
        createElement() {
            return { ...node(), width: 0, height: 0, getContext: () => ({
                drawImage() {},
                getImageData(_x, _y, width, height) {
                    return { width, height, data: new Uint8ClampedArray(width * height * 4) };
                }
            }) };
        }
    };
    const context = vm.createContext({
        document,
        window: {
            isSecureContext: true,
            ZXing: { QRCodeReader: class {}, RGBLuminanceSource: class {} },
            addEventListener() {}
        },
        navigator: { mediaDevices: {} },
        TextDecoder, TextEncoder, Uint8Array, Uint8ClampedArray,
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        setInterval: () => 0
    });
    assert.ok(source.endsWith('initialize();\n'));
    vm.runInContext(support, context);
    vm.runInContext(source.slice(0, -'initialize();\n'.length), context);
    return (code) => vm.runInContext(code, context);
}

function registeredPreview(ev) {
    ev(`sources = ['dummy'];
        preview = { documents: [{ hash: 'test-document', duplicate: true,
            visits: [{ items: [{name:'架空薬A'}, {name:'架空薬B'}] }] }], pending: [], errors: [] };
        data.lots = [
            { importHash:'test-document', id:'a', balance:0 },
            { importHash:'test-document', id:'b', balance:100000 }
        ];`);
}

test('empty candidate payload and blank CSV reject atomically without changing previously staged candidate', async () => {
    const ev = setup();
    ev("sources.push('existing')");
    assert.throws(() => ev("acceptImport(['new-valid', '  '])"), /空です/);
    assert.equal(ev('sources.length'), 1);
    assert.equal(ev('sources[0]'), 'existing');
    await assert.rejects(
        ev("decodeFile({name:'blank.csv',type:'text/csv',size:1,arrayBuffer:async()=>new Uint8Array([32]).buffer})"),
        /空です/
    );
    assert.equal(ev('sources.length'), 1);
});

test('empty decoded QR image rejects, releases image and preserves staged candidate', async () => {
    const ev = setup();
    ev(`sources=['existing'];
        globalThis.closedImage=0;
        openQRImage=async()=>({image:{},width:21,height:21,close(){closedImage++}});
        zxingRead=async()=>({value:'',corners:null});`);
    await assert.rejects(
        ev("decodeFile({name:'blank.png',size:1,type:'image/png'},qrCollector.fork())"),
        /QRの内容が空/
    );
    assert.equal(ev('sources[0]'), 'existing');
    assert.equal(ev('closedImage'), 1);
});

test('finish only clears staging after all documents confirmed and no unadded paste or incomplete QR', () => {
    const ev = setup();
    registeredPreview(ev);
    assert.equal(ev('canFinishImport()'), true);
    ev("pasteDraft='unadded'");
    assert.equal(ev('canFinishImport()'), false);
    ev("pasteDraft='';qrCollector.add({index:0,total:2,parity:4,bytes:[65,66]})");
    assert.equal(ev('canFinishImport()'), false);
    ev('qrCollector.reset()');
    assert.equal(ev('canFinishImport()'), true);
    ev('clearImportDraft()');
    assert.equal(ev('sources.length'), 0);
    assert.equal(ev('preview'), null);
    assert.equal(ev('qrCollector.hasState()'), false);
    assert.equal(ev('data.lots.length'), 2, 'clearing staging must not change registered lots');
});

test('finish unavailable with unresolved operation, malformed or incomplete JAHIS group', () => {
    const ev = setup();
    registeredPreview(ev);
    ev("memoryPending='r-uncertain'");
    assert.equal(ev('canFinishImport()'), false);
    ev("memoryPending=null; preview.pending=[{received:1,total:2}]");
    assert.equal(ev('canFinishImport()'), false);
    ev("preview.pending=[]; preview.errors=[{message:'invalid'}]");
    assert.equal(ev('canFinishImport()'), false);
    assert.equal(ev('sources[0]'), 'dummy');
});

test('stale duplicate preview cannot clear sources after cancellation or a partially missing imported lot', () => {
    const ev = setup();
    registeredPreview(ev);
    assert.equal(ev('importCompletionReady()'), true);
    assert.equal(ev('canFinishImport()'), true, 'zero balance still counts as an active imported lot');
    ev('data.lots.pop()');
    assert.equal(ev('canFinishImport()'), false, 'all parsed items must still exist');
    ev('data.lots=[]');
    assert.equal(ev('importCompletionReady()'), true, 'previous duplicate preview is stale');
    assert.equal(ev('canFinishImport()'), false, 'actual current data wins over stale preview');
    assert.equal(ev('sources[0]'), 'dummy');
});

test('duplicate values inside one selection only create one candidate', () => {
    const ev = setup();
    ev("acceptImport(['dummy','dummy'])");
    assert.equal(ev('sources.length'), 1);
    ev("acceptImport(['dummy'])");
    assert.equal(ev('sources.length'), 1);
});
