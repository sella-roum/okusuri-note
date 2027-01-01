/** Decoder/fixture regression without browser or external libraries.
 * PNG helper supports only the fixed source fixtures' RGB8, non-interlaced format.
 * This exercises deployed QR JS and QRSupport, not browser capture/createImageBitmap.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { inflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import Core from '../server/core.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(dir);
const fixture = path.resolve(root, '../tests/fixtures/qr');
const read = (f) => fs.readFileSync(path.join(fixture, f), 'utf8');
const decoder = fs.readFileSync(path.join(root, 'web/qr-decoder.js'));
const support = fs.readFileSync(path.join(root, 'web/qr-support.js'), 'utf8');
const groups = JSON.parse(read('structured-append.json'));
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
vm.runInContext(decoder.toString('utf8'), realm);
const Z = realm.ZXing;
const QR = vm.runInContext(support + '\nQRSupport', realm);
const plain = (v) => JSON.parse(JSON.stringify(v));

function png(name) {
    const data = fs.readFileSync(path.join(fixture, name + '.png'));
    assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    let offset = 8,
        width,
        height;
    const compressed = [];
    while (offset + 12 <= data.length) {
        const length = data.readUInt32BE(offset),
            type = data.subarray(offset + 4, offset + 8).toString('ascii');
        const value = data.subarray(offset + 8, offset + 8 + length);
        assert(value.length === length);
        if (type === 'IHDR') {
            width = value.readUInt32BE(0);
            height = value.readUInt32BE(4);
            assert.deepEqual([...value.subarray(8)], [8, 2, 0, 0, 0]);
        }
        if (type === 'IDAT') compressed.push(value);
        if (type === 'IEND') break;
        offset += 12 + length;
    }
    assert(width > 0 && height > 0);
    const raw = inflateSync(Buffer.concat(compressed)),
        stride = width * 3;
    assert.equal(raw.length, (stride + 1) * height);
    const rgb = new Uint8Array(stride * height);
    const paeth = (a, b, c) => {
        const p = a + b - c,
            pa = Math.abs(p - a),
            pb = Math.abs(p - b),
            pc = Math.abs(p - c);
        return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    };
    for (let y = 0; y < height; y++) {
        const f = raw[y * (stride + 1)];
        assert(f <= 4);
        for (let x = 0; x < stride; x++) {
            const i = y * stride + x;
            const a = x >= 3 ? rgb[i - 3] : 0,
                b = y > 0 ? rgb[i - stride] : 0,
                c = y > 0 && x >= 3 ? rgb[i - stride - 3] : 0;
            const pred = [0, a, b, Math.floor((a + b) / 2), paeth(a, b, c)][f];
            rgb[i] = (raw[y * (stride + 1) + x + 1] + pred) & 255;
        }
    }
    const grey = new Uint8ClampedArray(width * height);
    for (let i = 0, j = 0; i < grey.length; i++, j += 3)
        grey[i] = (rgb[j] + 2 * rgb[j + 1] + rgb[j + 2]) / 4;
    return { width, height, grey };
}

function crop(image, x, y, width, height) {
    const grey = new Uint8ClampedArray(width * height);
    for (let j = 0; j < height; j++)
        grey.set(
            image.grey.subarray((y + j) * image.width + x, (y + j) * image.width + x + width),
            j * width
        );
    return { width, height, grey };
}

function decode({ width, height, grey }) {
    const reader = new Z.QRCodeReader();
    let error;
    for (let turn = 0; turn < 4; turn++) {
        try {
            const bits = new Z.BinaryBitmap(
                new Z.HybridBinarizer(new Z.RGBLuminanceSource(grey, width, height))
            );
            return QR.part(reader.decode(bits), Z);
        } catch (e) {
            error = e;
        }
        const rotated = new Uint8ClampedArray(grey.length);
        for (let y = 0; y < height; y++)
            for (let x = 0; x < width; x++)
                rotated[x * height + height - 1 - y] = grey[y * width + x];
        grey = rotated;
        [width, height] = [height, width];
    }
    throw error;
}
test('bundled decoder is exact pinned UMD and exports QR API', () => {
    assert.equal(decoder.length, 362150);
    assert.equal(
        createHash('sha256').update(decoder).digest('hex'),
        '3ede94153fb0c5b67a12d7adff6decd827c2b22714fdc6faecf27a8f20937ea6'
    );
    assert.equal(
        createHash('sha256').update(support).digest('hex'),
        '27a43a2576cdc4035b97b54128d189925d02a6518805c9af95daef593f8b172d'
    );
    assert.equal(typeof Z.QRCodeReader, 'function');
    assert.equal(typeof Z.RGBLuminanceSource, 'function');
    assert(!/<\/script/i.test(decoder.toString('utf8')));
});
for (const [name, expected] of [
    ['utf8', 'utf8'],
    ['shift_jis', 'shift_jis'],
    ['second', 'second'],
    ['rotated', 'utf8']
]) {
    test(`fixed QR ${name}.png returns exact JAHIS text`, () => {
        const value = QR.collector().add(decode(png(name)));
        assert.equal(value, read(expected + '.txt'));
        assert.equal(Core.parse(value).version, 'JAHISTC08');
    });
}
test('two independent QR codes in one fixed multiple-image fixture decode from separate regions', () => {
    const i = png('multiple'),
        w = Math.ceil(i.width / 2);
    const texts = [crop(i, 0, 0, w, i.height), crop(i, i.width - w, 0, w, i.height)].map((r) =>
        QR.collector().add(decode(r))
    );
    assert.deepEqual(texts.sort(), [read('utf8.txt'), read('second.txt')].sort());
});
for (const group of groups) {
    test(`actual QR-SA ${group.encoding}, reversed order, duplicates, incomplete, complete`, () => {
        const [a, b] = group.parts.map((p) => decode(png(p.name)));
        assert.equal(a.index, 0);
        assert.equal(b.index, 1);
        assert.deepEqual([...a.bytes], group.parts[0].bytes);
        assert.deepEqual([...b.bytes], group.parts[1].bytes);
        const collect = QR.collector();
        assert.equal(collect.add(b), null);
        assert.deepEqual(plain(collect.pending()), {
            total: 2,
            received: 1,
            missing: [1]
        });
        assert.equal(collect.add(b), null);
        assert.deepEqual(plain(collect.pending()), {
            total: 2,
            received: 1,
            missing: [1]
        });
        const other = groups.find((g) => g !== group);
        if (other)
            assert.throws(
                () => collect.add(decode(png(other.parts[0].name))),
                /異なるQR連結グループ/
            );
        assert.equal(collect.add(a), group.text);
        assert.equal(collect.pending(), null);
        assert.equal(collect.add(a), null);
        assert.equal(Core.parse(group.text).version, 'JAHISTC08');
        collect.exclude(group.text);
        assert.equal(collect.hasState(), false);
    });
}
test('actual SA collector rejects conflicting sequence bytes, parity loss and resets', () => {
    const [a, b] = groups[0].parts.map((p) => decode(png(p.name)));
    const collect = QR.collector();
    collect.add(a);
    const bad = { ...a, bytes: a.bytes.map((x, i) => (i ? x : x ^ 1)) };
    assert.throws(() => collect.add(bad), /同じ連番/);
    assert.throws(
        () => collect.add({ ...b, bytes: b.bytes.map((x, i) => (i ? x : x ^ 1)) }),
        /パリティ/
    );
    assert.equal(collect.hasState(), false);
    assert.equal(collect.pending(), null);
    collect.add(a);
    collect.reset();
    assert.equal(collect.pending(), null);
});
test('SA invalid text and malformed SA header/metadata rejected instead of partial commit', () => {
    const collect = QR.collector(),
        group = { total: 2, parity: 0x81 ^ 0x30 };
    collect.add({ ...group, index: 0, bytes: [0x81] });
    assert.throws(() => collect.add({ ...group, index: 1, bytes: [0x30] }), /文字コード/);
    assert.equal(collect.hasState(), false);
    const x = groups[0].parts[0],
        raw = x.raw.slice();
    raw[0] ^= 16;
    const metadata = new Map([
        [Z.ResultMetadataType.STRUCTURED_APPEND_SEQUENCE, x.sequence],
        [Z.ResultMetadataType.STRUCTURED_APPEND_PARITY, x.parity],
        [Z.ResultMetadataType.BYTE_SEGMENTS, [Uint8Array.from(x.bytes)]]
    ]);
    const bad = {
        getResultMetadata: () => metadata,
        getRawBytes: () => Uint8Array.from(raw),
        getText: () => ''
    };
    // Flipping the first mode bit makes the raw codewords contradict the
    // Structured Append metadata. Mixed-mode support must not accept this.
    assert.throws(() => QR.part(bad, Z), /QR連結ヘッダーが一致しません/);
    const original = { ...bad, getRawBytes: () => Uint8Array.from(x.raw) };
    metadata.set(Z.ResultMetadataType.STRUCTURED_APPEND_PARITY, x.parity ^ 1);
    assert.throws(() => QR.part(original, Z), /QR連結ヘッダーが一致しません/);
    metadata.set(Z.ResultMetadataType.STRUCTURED_APPEND_PARITY, x.parity);
    assert.throws(
        () => QR.part({ ...original, getRawBytes: () => null }, Z),
        /QR連結のデータ形式を検証できません/
    );
    metadata.set(Z.ResultMetadataType.STRUCTURED_APPEND_SEQUENCE, 0x21);
    assert.throws(() => QR.part(bad, Z), /連結番号/);
    // A genuine SA raw header cannot be silently interpreted as an ordinary
    // QR string when both metadata fields are missing.
    metadata.delete(Z.ResultMetadataType.STRUCTURED_APPEND_SEQUENCE);
    metadata.delete(Z.ResultMetadataType.STRUCTURED_APPEND_PARITY);
    assert.throws(() => QR.part(original, Z), /QR連結情報が不正です/);
});
test('blank synthetic image fails to decode', () => {
    assert.throws(() =>
        decode({
            width: 240,
            height: 240,
            grey: new Uint8ClampedArray(240 * 240).fill(255)
        })
    );
});
test('911 JAHIS source assembly reverse order, duplicate, missing and conflicts', () => {
    const source = read('utf8.txt'),
        lines = source.split('\n');
    const a = [lines[0], '911,12345678901234,2,1', ...lines.slice(1, 5)].join('\n'),
        b = [lines[0], '911,12345678901234,2,2', ...lines.slice(5)].join('\n');
    const r = Core.assemble([b, a, a]);
    assert.equal(r.complete.length, 1);
    assert.equal(r.complete[0].source, source);
    assert.equal(r.pending.length, 0);
    assert.equal(Core.assemble([b]).complete.length, 0);
    assert.equal(Core.assemble([b]).pending.length, 1);
    assert.throws(() => Core.assemble([a, a.replace('架空薬局', '別薬局')]));
    assert.throws(() => Core.assemble([a, b.replace(',2,2', ',3,2')]));
    assert.throws(() => Core.parse(source.replace('JAHISTC08', 'JAHISTC09')));
});
