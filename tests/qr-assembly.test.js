'use strict';
const test = require('node:test'),
    assert = require('node:assert/strict'),
    fs = require('node:fs'),
    vm = require('node:vm'),
    path = require('node:path');
const { gasScriptSource } = require('./gas-script-source');
const root = path.resolve(__dirname, '..');
const QR = vm.runInNewContext(
    gasScriptSource(fs.readFileSync(path.join(root, 'src/QRSupport.html'), 'utf8')) + '\nQRSupport',
    { TextDecoder, Uint8Array }
);
const fx = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'fixtures/qr/structured-append.json'), 'utf8')
);
const ZXing = {
    ResultMetadataType: {
        STRUCTURED_APPEND_SEQUENCE: 1,
        STRUCTURED_APPEND_PARITY: 2,
        BYTE_SEGMENTS: 3
    }
};
const result = (p, raw = p.raw) => ({
    getResultMetadata: () =>
        new Map([
            [1, p.sequence],
            [2, p.parity],
            [3, [Uint8Array.from(p.bytes)]]
        ]),
    getRawBytes: () => Uint8Array.from(raw),
    getText: () => 'synthetic decoder text'
});
const plain = (x) => JSON.parse(JSON.stringify(x));
test('QR-SA invalid text does not leave a full group stuck with no missing part', () => {
    const c = QR.collector();
    const group = { total: 2, parity: 0x81 ^ 0x30 };
    c.add({ ...group, index: 0, bytes: [0x81] });
    assert.throws(() => c.add({ ...group, index: 1, bytes: [0x30] }), /文字コード/);
    assert.equal(c.hasState(), false);
    assert.equal(c.pending(), null);
    for (const p of fx[0].parts) c.add(QR.part(result(p), ZXing));
    assert.equal(c.pending(), null);
});
test('QR-SA byte mode metadata, reversed order, UTF-8 and Shift_JIS including split multibyte', () => {
    for (const f of fx) {
        const c = QR.collector();
        assert.equal(c.hasState(), false);
        const [a, b] = f.parts.map((p) => QR.part(result(p), ZXing));
        assert.equal(c.add(b), null);
        assert.deepEqual(plain(c.pending()), { total: 2, received: 1, missing: [1] });
        assert.equal(c.add(b), null);
        assert.equal(c.add(a), f.text);
        assert.equal(c.pending(), null);
        assert.equal(c.hasState(), true);
        c.reset();
        assert.equal(c.hasState(), false);
    }
});
test('QR-SA rejects invalid raw mode, sequence, conflicting parts, mixed groups and parity mismatch', () => {
    const [a, b] = fx[0].parts.map((p) => QR.part(result(p), ZXing));
    const c = QR.collector();
    const raw = fx[0].parts[0].raw.slice();
    raw[0] = raw[0] ^ 16;
    assert.throws(() => QR.part(result(fx[0].parts[0], raw), ZXing));
    assert.throws(() => QR.part(result({ ...fx[0].parts[0], sequence: 255 }), ZXing));
    c.add(a);
    assert.throws(() => c.add({ ...a, bytes: [1] }));
    assert.throws(() => c.add({ ...b, parity: (b.parity + 1) % 256 }));
    assert.throws(() => c.add({ ...b, bytes: b.bytes.map((x, i) => (i ? x : x ^ 1)) }), /パリティ/);
    assert.equal(c.pending(), null);
    c.add(a);
    c.reset();
    assert.equal(c.pending(), null);
});
