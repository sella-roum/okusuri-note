/** Independent safety probes for the corrected-codeword Structured Append parser.
 * Deliberately hand-authored Model 2 version-1/L data codewords. Unlike the
 * separate SpecQR image fixtures, these also construct semantically malformed
 * encoding boundaries which real encoders may reject. No real data.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
const realm = vm.createContext({
    TextDecoder,
    TextEncoder,
    ArrayBuffer,
    Uint8Array,
    Uint8ClampedArray,
    Int32Array,
    Uint16Array,
    Uint32Array
});
vm.runInContext(fs.readFileSync(new URL('../web/qr-decoder.js', import.meta.url), 'utf8'), realm);
const Z = realm.ZXing;
const QR = vm.runInContext(
    fs.readFileSync(new URL('../web/qr-support.js', import.meta.url), 'utf8') + '\nQRSupport',
    realm
);
const M = Z.ResultMetadataType;
const xor = (bytes) => bytes.reduce((v, b) => v ^ b, 0);
const plain = (x) => JSON.parse(JSON.stringify(x));
const b = (...bytes) => ({ mode: 4, bytes });
const a = (text) => ({ mode: 2, text });
const n = (text) => ({ mode: 1, text });
const e = (value) => ({ mode: 7, value });
const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
function fixture(index, parity, segments, { total = 2, ec = 'L', capacity = 19 } = {}) {
    let bits = '';
    const append = (number, width) => {
        assert.ok(Number.isInteger(number) && number >= 0 && number < 2 ** width);
        bits += number.toString(2).padStart(width, '0');
    };
    const sequence = (index << 4) | (total - 1),
        byteSegments = [];
    append(3, 4);
    append(sequence, 8);
    append(parity, 8);
    for (const segment of segments) {
        append(segment.mode, 4);
        if (segment.mode === 4) {
            append(segment.bytes.length, 8);
            for (const byte of segment.bytes) append(byte, 8);
            byteSegments.push(Uint8Array.from(segment.bytes));
        } else if (segment.mode === 1) {
            assert.match(segment.text, /^[0-9]+$/);
            append(segment.text.length, 10);
            for (let i = 0; i < segment.text.length; i += 3) {
                const chunk = segment.text.slice(i, i + 3);
                append(Number(chunk), [0, 4, 7, 10][chunk.length]);
            }
        } else if (segment.mode === 2) {
            append(segment.text.length, 9);
            for (let i = 0; i < segment.text.length; i += 2) {
                const first = alphabet.indexOf(segment.text[i]);
                assert.ok(first >= 0);
                if (i + 1 === segment.text.length) append(first, 6);
                else {
                    const second = alphabet.indexOf(segment.text[i + 1]);
                    assert.ok(second >= 0);
                    append(45 * first + second, 11);
                }
            }
        } else if (segment.mode === 7) {
            if (segment.value < 128) append(segment.value, 8);
            else if (segment.value < 16384) append(0x8000 | segment.value, 16);
            else append(0xc00000 | segment.value, 24);
        } else assert.fail('Unsupported test fixture builder mode ' + segment.mode);
    }
    const limit = capacity * 8;
    assert.ok(bits.length <= limit);
    bits += '0'.repeat(Math.min(4, limit - bits.length));
    bits += '0'.repeat((8 - (bits.length % 8)) % 8);
    assert.ok(bits.length <= limit);
    for (let pad = 0xec; bits.length < limit; pad = pad === 0xec ? 0x11 : 0xec) append(pad, 8);
    const raw = Uint8Array.from(bits.match(/.{8}/g).map((x) => parseInt(x, 2)));
    const metadata = new Map([
        [M.STRUCTURED_APPEND_SEQUENCE, sequence],
        [M.STRUCTURED_APPEND_PARITY, parity],
        [M.ERROR_CORRECTION_LEVEL, ec]
    ]);
    if (byteSegments.length) metadata.set(M.BYTE_SEGMENTS, byteSegments);
    return {
        getResultMetadata: () => metadata,
        getRawBytes: () => raw,
        getText: () => {
            throw Error('SA must not depend on separately decoded symbol strings');
        }
    };
}
function part(...args) {
    return QR.part(fixture(...args), Z);
}
function join(parity, left, right) {
    const q = QR.collector();
    assert.equal(q.add(part(1, parity, right)), null);
    return q.add(part(0, parity, left));
}
test('unspecified BYTE rejects UTF-8/Shift_JIS differing valid decodes, despite correct parity', () => {
    // Both decoders succeed but return different codepoints.
    const data = [0xc2, 0xa9],
        parity = xor(data);
    assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(data)), '©');
    assert.equal(new TextDecoder('shift_jis', { fatal: true }).decode(Uint8Array.from(data)), 'ﾂｩ');
    assert.throws(() => join(parity, [b(0xc2)], [b(0xa9)]), /文字コード|曖昧/);
});
test('ECI disambiguates the same bytes without altering XOR parity', () => {
    const parity = xor([0xc2, 0xa9]);
    assert.equal(join(parity, [e(26), b(0xc2)], [e(26), b(0xa9)]), '©');
    assert.equal(join(parity, [e(20), b(0xc2)], [e(20), b(0xa9)]), 'ﾂｩ');
});
test('adjacent BYTE segments and symbol boundaries preserve split UTF-8 character', () => {
    // 日 = E6 97 A5 (UTF-8), deliberately split across byte segments AND symbols.
    const parity = xor([0xe6, 0x97, 0xa5, 0x2c, 0x31]);
    assert.equal(join(parity, [e(26), b(0xe6), b(0x97)], [e(26), b(0xa5, 0x2c, 0x31)]), '日,1');
});
test('adjacent BYTE segments and symbol boundaries preserve split Shift_JIS character', () => {
    // 日 = 93 FA (Shift_JIS).
    const parity = xor([0x93, 0xfa, 0x2c, 0x31]);
    assert.equal(join(parity, [e(20), b(0x93)], [e(20), b(0xfa), b(0x2c, 0x31)]), '日,1');
});
test('non-BYTE boundary cannot consume valid ASCII as an incomplete Shift_JIS trail', () => {
    const data = [0x81, 0x41, 0x2c, 0x31],
        parity = xor(data);
    // Flattening bytes would silently transform an invalid BYTE segment plus ALNUM A.
    assert.equal(
        new TextDecoder('shift_jis', { fatal: true }).decode(Uint8Array.from(data)),
        '、,1'
    );
    assert.throws(
        () => join(parity, [e(20), b(0x81), a('A')], [b(0x2c, 0x31)]),
        /文字コード|データ形式|異なる/
    );
});
test('non-BYTE boundary across SA symbols cannot consume ASCII as incomplete Shift_JIS trail', () => {
    const parity = xor([0x81, 0x41]);
    assert.throws(() => join(parity, [e(20), b(0x81)], [a('A')]), /文字コード|データ形式|異なる/);
});
test('same sequence and original bytes, but different QR modes, are conflicting', () => {
    const parity = xor([65, 66, 67]),
        q = QR.collector();
    assert.equal(q.add(part(0, parity, [a('AB')])), null);
    assert.throws(() => q.add(part(0, parity, [b(65, 66)])), /同じ連番|異なるQRデータ/);
    assert.deepEqual(plain(q.pending()), { total: 2, received: 1, missing: [2] });
    assert.equal(q.add(part(1, parity, [a('C')])), 'ABC');
});
test('numeric and alphanumeric same byte string retain original mode identity', () => {
    const parity = xor([49, 50, 51]),
        q = QR.collector();
    assert.equal(q.add(part(0, parity, [n('12')])), null);
    assert.throws(() => q.add(part(0, parity, [a('12')])), /同じ連番|異なるQRデータ/);
    assert.deepEqual(plain(q.pending()), { total: 2, received: 1, missing: [2] });
    assert.equal(q.add(part(1, parity, [n('3')])), '123');
});
test('same sequence and bytes but contradictory explicit encoding are conflicting', () => {
    const parity = xor([65, 66]),
        q = QR.collector();
    assert.equal(q.add(part(0, parity, [e(26), b(65)])), null);
    assert.throws(
        () => q.add(part(0, parity, [e(20), b(65)])),
        /同じ連番|異なる文字コード|異なるQRデータ/
    );
    assert.deepEqual(plain(q.pending()), { total: 2, received: 1, missing: [2] });
    assert.equal(q.add(part(1, parity, [e(26), b(66)])), 'AB');
});
test('BOM bytes are preserved until downstream canonicalization', () => {
    const bytes = [0xef, 0xbb, 0xbf, 0x41],
        parity = xor(bytes);
    assert.equal(join(parity, [e(26), b(0xef, 0xbb)], [e(26), b(0xbf, 0x41)]), '\ufeffA');
    // A BOM inside text is not accidentally stripped when starting another run.
    const internal = [0x41, 0xef, 0xbb, 0xbf, 0x42],
        p = xor(internal);
    assert.equal(join(p, [a('A')], [e(26), b(0xef, 0xbb, 0xbf, 0x42)]), 'A\ufeffB');
});
test('raw data length inconsistent with claimed EC capacity rejects version inference', () => {
    const parity = xor([65, 66]);
    assert.throws(() => part(0, parity, [b(65)], { ec: 'M' }), /版|誤り訂正|データ形式/);
});
test('malformed corrected-codeword padding rejects valid-looking metadata', () => {
    const parity = xor([65, 66]),
        r = fixture(0, parity, [b(65)]);
    const raw = r.getRawBytes();
    raw[raw.length - 1] ^= 1;
    assert.throws(() => QR.part(r, Z), /データ形式/);
});
test('same bytes with different BYTE segmentation are not a duplicate', () => {
    const parity = xor([65, 66, 67]),
        q = QR.collector();
    assert.equal(q.add(part(0, parity, [b(65), b(66)])), null);
    assert.throws(() => q.add(part(0, parity, [b(65, 66)])), /同じ連番|異なるQRデータ/);
    assert.equal(q.add(part(1, parity, [b(67)])), 'ABC');
});
test('unknown ECI fails closed', () => {
    const parity = xor([65, 66]);
    assert.throws(() => part(0, parity, [e(3), b(65)]), /ECI|文字コード/);
});
test('failed staged append leaves the real collector and its accepted prefix unchanged', () => {
    const parity = xor([65, 66]),
        base = QR.collector(),
        p = part(0, parity, [a('A')]);
    assert.equal(base.add(p), null);
    assert.deepEqual(plain(base.pending()), {
        total: 2,
        received: 1,
        missing: [2]
    });
    // The caller's arrays must not alias the accepted prefix.
    if (Array.isArray(p.bytes)) p.bytes[0] = 90;
    if (Array.isArray(p.boundaries)) p.boundaries[0] = 1;
    if (Array.isArray(p.signature)) p.signature[0] = 4;
    assert.equal(
        base.add(part(0, parity, [a('A')])),
        null,
        'caller metadata mutations cannot change accepted identity'
    );
    const stage = base.fork();
    assert.throws(() => stage.add(part(1, parity, [a('C')])), /パリティ/);
    assert.deepEqual(plain(base.pending()), {
        total: 2,
        received: 1,
        missing: [2]
    });
    const clean = base.fork();
    assert.equal(clean.add(part(1, parity, [a('B')])), 'AB');
    assert.deepEqual(plain(base.pending()), {
        total: 2,
        received: 1,
        missing: [2]
    });
});
