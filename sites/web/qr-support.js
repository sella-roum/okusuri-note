/** QR Structured Append support for the pinned, locally bundled ZXing JS.
 * Work from corrected data codewords, not separately decoded symbol strings:
 * the original message's encoding and parity must survive mode/QR boundaries.
 */
const QRSupport = (() => {
    const ALPHANUMERIC = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
    const COUNT_BITS = {
        1: [10, 12, 14],
        2: [9, 11, 13],
        4: [8, 16, 16],
        8: [8, 10, 12]
    };
    function text(bytes, encoding = null, boundaries = []) {
        const decoded = new Set();
        const stops = [...new Set([0, ...boundaries, bytes.length])].sort((a, b) => a - b);
        for (const candidate of encoding ? [encoding] : ['utf-8', 'shift_jis']) {
            try {
                const decoder = new TextDecoder(candidate, {
                    fatal: true,
                    ignoreBOM: true
                });
                const chunks = stops
                    .slice(1)
                    .map((end, i) => decoder.decode(Uint8Array.from(bytes.slice(stops[i], end))));
                decoded.add(chunks.join(''));
            } catch (_) {}
        }
        if (!decoded.size) throw Error('QRの文字コードを解釈できません');
        if (decoded.size !== 1) throw Error('QR連結の文字コードを一意に判定できません');
        return decoded.values().next().value;
    }
    function versionGroup(raw, ecName, ZXing) {
        if (!['L', 'M', 'Q', 'H'].includes(ecName))
            throw Error('QR連結の誤り訂正レベルを検証できません');
        const ec = ZXing.QRCodeDecoderErrorCorrectionLevel?.fromString(ecName);
        if (!ec || !ZXing.QRCodeVersion) throw Error('QR連結の版を検証できません');
        const versions = [];
        for (let n = 1; n <= 40; n++) {
            const v = ZXing.QRCodeVersion.getVersionForNumber(n);
            const data = v.getTotalCodewords() - v.getECBlocksForLevel(ec).getTotalECCodewords();
            if (data === raw.length) versions.push(n);
        }
        if (versions.length !== 1) throw Error('QR連結の版を一意に検証できません');
        return versions[0] < 10 ? 0 : versions[0] < 27 ? 1 : 2;
    }
    function part(result, ZXing) {
        const meta = result.getResultMetadata(),
            kind = ZXing.ResultMetadataType;
        const sequence = meta?.get(kind.STRUCTURED_APPEND_SEQUENCE),
            parity = meta?.get(kind.STRUCTURED_APPEND_PARITY);
        const raw = result.getRawBytes();
        if (sequence === undefined && parity === undefined) {
            if (raw && raw.length && raw[0] >> 4 === 3) throw Error('QR連結情報が不正です');
            return { text: result.getText() };
        }
        if (
            !Number.isInteger(sequence) ||
            sequence < 0 ||
            sequence > 255 ||
            !Number.isInteger(parity) ||
            parity < 0 ||
            parity > 255
        )
            throw Error('QR連結情報が不正です');
        const index = sequence >> 4,
            total = (sequence & 15) + 1;
        if (total < 2 || index >= total) throw Error('QR連結番号が不正です');
        if (
            !raw ||
            !Number.isInteger(raw.length) ||
            raw.length < 3 ||
            raw.length > 2956 ||
            !Array.from(raw).every((b) => Number.isInteger(b) && b >= 0 && b <= 255)
        )
            throw Error('QR連結のデータ形式を検証できません');
        let offset = 0;
        const remaining = () => raw.length * 8 - offset;
        const invalid = () => {
            throw Error('QR連結のデータ形式を検証できません');
        };
        const read = (n) => {
            if (n > remaining()) invalid();
            let value = 0;
            for (let i = 0; i < n; i++, offset++)
                value = (value << 1) | ((raw[offset >> 3] >> (7 - (offset & 7))) & 1);
            return value;
        };
        if (read(4) !== 3 || read(8) !== sequence || read(8) !== parity)
            throw Error('QR連結ヘッダーが一致しません');
        const group = versionGroup(raw, meta.get(kind.ERROR_CORRECTION_LEVEL), ZXing);
        const segments = meta.get(kind.BYTE_SEGMENTS) ?? [];
        if (!Array.isArray(segments)) invalid();
        let byteSegment = 0;
        let encoding = null,
            eci = null;
        const bytes = [];
        const boundaries = new Set();
        const signature = [];
        const requireEncoding = (candidate) => {
            if (encoding && encoding !== candidate)
                throw Error('QR連結に異なる文字コードが混在しています');
            encoding = candidate;
        };
        const appendChar = (c) => bytes.push(c.charCodeAt(0));
        // Character count widths are determined by the verified version, not guessed.
        while (remaining()) {
            if (remaining() < 4) {
                if (read(remaining()) !== 0) invalid();
                break;
            }
            const mode = read(4);
            if (mode === 0) {
                // ISO/IEC 18004 terminator then zero alignment and alternating pad codewords.
                if (offset % 8 && read(8 - (offset % 8)) !== 0) invalid();
                for (let pad = 0xec; remaining(); pad = pad === 0xec ? 0x11 : 0xec)
                    if (read(8) !== pad) invalid();
                break;
            }
            if (mode === 7) {
                const first = read(8);
                let value;
                if ((first & 0x80) === 0) value = first;
                else if ((first & 0xc0) === 0x80) {
                    value = ((first & 0x3f) << 8) | read(8);
                    if (value < 128) invalid();
                } else if ((first & 0xe0) === 0xc0) {
                    value = ((first & 0x1f) << 16) | read(16);
                    if (value < 16384 || value > 999999) invalid();
                } else invalid();
                signature.push(7, value);
                if (value === 20) eci = 'shift_jis';
                else if (value === 26) eci = 'utf-8';
                else if (value === 27 || value === 170) eci = 'ascii';
                else throw Error(`QR連結のECI文字コードは未対応です（ECI: ${value}）`);
                if (eci !== 'ascii') requireEncoding(eci);
                continue;
            }
            if (!Object.hasOwn(COUNT_BITS, mode))
                throw Error(`QR連結のデータモードは未対応です（mode: ${mode}）`);
            let count = read(COUNT_BITS[mode][group]);
            if (!count) invalid();
            signature.push(mode, count);
            // Byte modes can split encoded characters, including across SA symbols.
            // Other modes encode complete characters; never let a byte-mode
            // lead byte consume the first character of a following segment.
            const completeCharacters = mode !== 4 || eci === 'ascii';
            if (completeCharacters) boundaries.add(bytes.length);
            if (mode === 1) {
                while (count >= 3) {
                    const n = read(10);
                    if (n >= 1000) invalid();
                    for (const c of String(n).padStart(3, '0')) appendChar(c);
                    count -= 3;
                }
                if (count) {
                    const n = read(count === 2 ? 7 : 4);
                    if (n >= (count === 2 ? 100 : 10)) invalid();
                    for (const c of String(n).padStart(count, '0')) appendChar(c);
                }
            } else if (mode === 2) {
                while (count >= 2) {
                    const n = read(11);
                    if (n >= 45 * 45) invalid();
                    appendChar(ALPHANUMERIC[Math.floor(n / 45)]);
                    appendChar(ALPHANUMERIC[n % 45]);
                    count -= 2;
                }
                if (count) {
                    const n = read(6);
                    if (n >= 45) invalid();
                    appendChar(ALPHANUMERIC[n]);
                }
            } else if (mode === 4) {
                const segment = segments[byteSegment++];
                if (!segment || segment.length !== count || count * 8 > remaining()) invalid();
                for (let i = 0; i < count; i++) {
                    const b = read(8);
                    if (b !== segment[i] || (eci === 'ascii' && b >= 128)) invalid();
                    bytes.push(b);
                }
            } else if (mode === 8) {
                requireEncoding('shift_jis');
                for (let i = 0; i < count; i++) {
                    const n = read(13);
                    const assembled = (Math.floor(n / 0xc0) << 8) | (n % 0xc0);
                    const sjis = assembled + (assembled < 0x1f00 ? 0x8140 : 0xc140);
                    const lead = sjis >> 8,
                        trail = sjis & 255;
                    if (
                        !(
                            (sjis >= 0x8140 && sjis <= 0x9ffc) ||
                            (sjis >= 0xe040 && sjis <= 0xebbf)
                        ) ||
                        trail < 0x40 ||
                        trail > 0xfc ||
                        trail === 0x7f
                    )
                        invalid();
                    // Kanji mode contributes its original two Shift_JIS bytes to SA parity.
                    bytes.push(lead, trail);
                }
            }
            if (completeCharacters) boundaries.add(bytes.length);
        }
        if (!bytes.length || byteSegment !== segments.length) invalid();
        return {
            index,
            total,
            parity,
            bytes,
            encoding,
            boundaries: [...boundaries],
            signature
        };
    }
    function collector(current = null) {
        function reset() {
            current = null;
        }
        // Stored byte arrays are copied on insertion and never mutated.
        function fork() {
            return collector(current && { ...current, parts: new Map(current.parts) });
        }
        function exclude(source) {
            if (current?.completedText === source) reset();
        }
        function pending() {
            if (!current || current.completedText) return null;
            return {
                total: current.total,
                received: current.parts.size,
                missing: Array.from({ length: current.total }, (_, i) => i + 1).filter(
                    (i) => !current.parts.has(i - 1)
                )
            };
        }
        function add(p) {
            if (typeof p.text === 'string') return p.text;
            if (
                !Number.isInteger(p.index) ||
                !Number.isInteger(p.total) ||
                p.total < 2 ||
                p.total > 16 ||
                p.index < 0 ||
                p.index >= p.total ||
                !Number.isInteger(p.parity) ||
                p.parity < 0 ||
                p.parity > 255 ||
                !Array.isArray(p.bytes) ||
                !p.bytes.length ||
                p.bytes.some((b) => !Number.isInteger(b) || b < 0 || b > 255) ||
                (p.encoding != null && !['utf-8', 'shift_jis'].includes(p.encoding)) ||
                (p.signature != null &&
                    (!Array.isArray(p.signature) ||
                        !p.signature.length ||
                        p.signature.length % 2 !== 0 ||
                        p.signature.some((v, i, a) => {
                            if (!Number.isInteger(v)) return true;
                            if (i % 2 === 0) return ![1, 2, 4, 7, 8].includes(v);
                            return a[i - 1] === 7
                                ? ![20, 26, 27, 170].includes(v)
                                : v <= 0 || v > 65535;
                        }))) ||
                (p.boundaries != null &&
                    (!Array.isArray(p.boundaries) ||
                        p.boundaries.some(
                            (b, i, all) =>
                                !Number.isInteger(b) ||
                                b < 0 ||
                                b > p.bytes.length ||
                                (i > 0 && b <= all[i - 1])
                        )))
            )
                throw Error('QR連結情報が不正です');
            if (!current)
                current = {
                    total: p.total,
                    parity: p.parity,
                    parts: new Map(),
                    completedText: null
                };
            if (p.total !== current.total || p.parity !== current.parity) {
                if (!current.completedText)
                    throw Error('異なるQR連結グループです。1組ずつ読み取ってください');
                current = {
                    total: p.total,
                    parity: p.parity,
                    parts: new Map(),
                    completedText: null
                };
            }
            if (current.parts.has(p.index)) {
                const stored = current.parts.get(p.index);
                if (
                    JSON.stringify(stored.bytes) !== JSON.stringify(p.bytes) ||
                    stored.encoding !== (p.encoding ?? null) ||
                    JSON.stringify(stored.boundaries) !== JSON.stringify(p.boundaries ?? []) ||
                    JSON.stringify(stored.signature) !== JSON.stringify(p.signature ?? [])
                )
                    throw Error('同じ連番に異なるQRデータがあります。連結をリセットしてください');
                return null;
            }
            const encoding = p.encoding ?? null;
            const existingEncoding = Array.from(current.parts.values()).find(
                (part) => part.encoding
            )?.encoding;
            if (encoding && existingEncoding && encoding !== existingEncoding)
                throw Error('QR連結に異なる文字コードが混在しています');
            current.parts.set(p.index, {
                bytes: p.bytes.slice(),
                encoding,
                boundaries: (p.boundaries ?? []).slice(),
                signature: (p.signature ?? []).slice()
            });
            if (current.parts.size !== current.total) return null;
            const bytes = [],
                boundaries = [];
            for (let i = 0; i < current.total; i++) {
                const stored = current.parts.get(i);
                boundaries.push(...stored.boundaries.map((b) => b + bytes.length));
                bytes.push(...stored.bytes);
            }
            if (bytes.reduce((a, b) => a ^ b, 0) !== current.parity) {
                reset();
                throw Error('QR連結のパリティが一致しません');
            }
            try {
                current.completedText = text(
                    bytes,
                    encoding ?? existingEncoding ?? null,
                    boundaries
                );
                if (!current.completedText) throw Error('QR連結の内容が空です');
                return current.completedText;
            } catch (error) {
                reset();
                throw error;
            }
        }
        return {
            add,
            pending,
            reset,
            fork,
            exclude,
            hasState: () => current !== null
        };
    }
    return { text, part, collector };
})();
