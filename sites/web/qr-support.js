/** QR Structured Append support for the optional, locally bundled ZXing JS.
 * Only a single byte-mode segment per symbol is accepted for SA. The decoder
 * handles image/error correction. This code only validates and joins metadata.
 */
const QRSupport = (() => {
    function text(bytes) {
        for (const encoding of ['utf-8', 'shift_jis']) {
            try {
                return new TextDecoder(encoding, { fatal: true }).decode(Uint8Array.from(bytes));
            } catch (_) {}
        }
        throw Error('QRの文字コードを解釈できません');
    }
    function part(result, ZXing) {
        const meta = result.getResultMetadata(),
            kind = ZXing.ResultMetadataType;
        const sequence = meta?.get(kind.STRUCTURED_APPEND_SEQUENCE),
            parity = meta?.get(kind.STRUCTURED_APPEND_PARITY);
        if (sequence === undefined && parity === undefined) return { text: result.getText() };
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
        const segments = meta.get(kind.BYTE_SEGMENTS),
            raw = result.getRawBytes();
        if (!segments || segments.length !== 1 || !segments[0].length || !raw)
            throw Error('このQR連結のデータ形式は未対応です');
        // The corrected data codewords include the mode headers. Verify that
        // no numeric/Kanji/mixed-mode data would be discarded by joining bytes.
        const bytes = Array.from(segments[0]);
        const read = (offset, n) => {
            if (offset + n > raw.length * 8) return -1;
            let value = 0;
            for (let i = 0; i < n; i++)
                value = (value << 1) | ((raw[(offset + i) >> 3] >> (7 - ((offset + i) & 7))) & 1);
            return value;
        };
        if (
            read(0, 4) !== 3 ||
            read(4, 8) !== sequence ||
            read(12, 8) !== parity ||
            read(20, 4) !== 4
        )
            throw Error('QR連結は単一のバイトモードのみ対応します（ECI・混合モード未対応）');
        const valid = [8, 16].some((n) => {
            if (read(24, n) !== bytes.length) return false;
            const start = 24 + n,
                end = start + bytes.length * 8;
            if (end > raw.length * 8 || !bytes.every((b, i) => read(start + i * 8, 8) === b))
                return false;
            const remaining = raw.length * 8 - end;
            return remaining === 0 || read(end, Math.min(4, remaining)) === 0;
        });
        if (!valid) throw Error('QR連結のバイトデータを検証できません');
        return { index, total, parity, bytes };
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
                p.bytes.some((b) => !Number.isInteger(b) || b < 0 || b > 255)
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
                if (JSON.stringify(current.parts.get(p.index)) !== JSON.stringify(p.bytes))
                    throw Error('同じ連番に異なるQRデータがあります。連結をリセットしてください');
                return null;
            }
            current.parts.set(p.index, p.bytes.slice());
            if (current.parts.size !== current.total) return null;
            const bytes = Array.from({ length: current.total }, (_, i) =>
                current.parts.get(i)
            ).flat();
            if (bytes.reduce((a, b) => a ^ b, 0) !== current.parity) {
                reset();
                throw Error('QR連結のパリティが一致しません');
            }
            try {
                current.completedText = text(bytes);
                if (!current.completedText) throw Error('QR連結の内容が空です');
                return current.completedText;
            } catch (error) {
                reset();
                throw error;
            }
        }
        return { add, pending, reset, fork, exclude, hasState: () => current !== null };
    }
    return { text, part, collector };
})();
