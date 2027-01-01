# QR decoder vendor provenance

## Exact source and release

- Migration source: `sella-roum/okusuri-note`, main commit `a3dc74260d3024a3a74fdc187ee4ea6f3f1d73bb`.
- Runtime decoder: `@zxing/library@0.23.0/umd/index.min.js`, Apache-2.0, upstream [zxing-js/library](https://github.com/zxing-js/library).
- Archive URL pinned by source main package-lock.json: `https://registry.npmjs.org/@zxing/library/-/library-0.23.0.tgz`.
- Archive SRI (verified against the bytes before extraction): `sha512-6fkkoFwP8CHxl6ugnPsj74PLJgX2iRv5zczGAyt5OBzQgxFhuhF0NCEc4t4OvSr8xAv2MRLlI0Iu9ZGDZQ2urA==`.
- Deployed `web/qr-decoder.js`: unmodified UMD, 362,150 bytes; SHA-256 `3ede94153fb0c5b67a12d7adff6decd827c2b22714fdc6faecf27a8f20937ea6`. Original GAS vendor guard (package name/version, lock version, nonempty, ≤3 MB, no literal script-close tag) passed. The source generator `scripts/vendor-zxing.js` was executed in a **separate** temporary copy, and its generated QRDecoder HTML is byte-for-byte the same UMD with only the surrounding script tags/newlines. No modification to the original clone.
- License: `ZXing-LICENSE.txt` extracted intact from the exact upstream archive. Lock-pinned `ts-custom-error@3.3.1` (MIT) and optional `@zxing/text-encoding@0.9.0` (Unlicense OR Apache-2.0) archives were also verified by their source-lock SRI; their upstream licenses are included conservatively in `TS-CUSTOM-ERROR-LICENSE` and `ZXing-TEXT-ENCODING-LICENSE.md`. No extra runtime package or CDN is required. A request to load the source map only exists in the upstream JS metadata; do not serve the UMD map or source from untrusted locations.
- The original UMD usage is preserved: browser global `ZXing` loaded ahead of `qr-support.js` and `client.js`. The initial migrated `qr-support.js` was the original QRSupport.html body minus the two script wrapper lines; baseline SHA-256 `68a8d78c9b66bd0120fbed6558c6d66a3eb49a5593071f2ef4a26ba481b22fd7`.
- QR images are decoded in the browser; no external API, CDN, or image upload to the server is needed.

## Baseline automated verification, 2027-01-01

| Check | Result |
|---|---|
| Source main's `tests/vendor-zxing.test.js` + `tests/qr-assembly.test.js` | 4/4 pass |
| Sites port `node --test tests/qr-vendor.test.mjs` | 12/12 pass |
| Archive SRI + UMD SHA-256 + source vendor-generator byte comparison | PASS |

The port tests decode actual source-main PNG fixtures through the delivered UMD in a Node browser-like VM, using only a narrow Node RGB8 non-interlaced PNG fixture reader. They verify exact text for UTF-8, Shift_JIS, rotated, second independent QR, and the two-code image (separate regions); actual reversed Structured Append UTF-8 and Shift_JIS, duplicate/missing parts, conflicting groups/bytes, parity, invalid sequence, unsupported raw/mode, invalid encoding; blank image failure; JAHIS 911 assembly/order/dedup/missing/conflict and unsupported version in migrated Core. The fixtures are synthetic (架空), retained at the root repository’s `tests/fixtures/qr/`, and read there directly; the Sites directory contains no duplicated PNGs or fixture text.

These are **decoder/QRSupport/Core tests**, not an end-to-end browser image input, camera permission, focus, timing, or device test. Browser decodeFile/canvas/createImageBitmap/multi-crop and getUserMedia paths are separate tests. Actual Android/iOS camera and actual pharmacy QR remain manual acceptance items. The Sites SA extension validates numeric, alphanumeric, Byte (multiple segments) and Kanji modes; ECI 20 (Shift_JIS), 26 (UTF-8), and 27/170 (7-bit ASCII). Explicit Shift_JIS/Kanji and UTF-8 must not mix within a group; without explicit encoding, UTF-8 and Shift_JIS are decoded strictly and accepted only when the result is unambiguous (both valid with different text is rejected). Incomplete code points crossing a non-Byte mode boundary are rejected. Unknown ECI, FNC1, Hanzi and other unsupported modes are rejected. It validates corrected codeword length/version, termination/padding, byte segment metadata and XOR parity. JAHIS 911 is validated separately after QR assembly; 8-bit parity cannot prove that different messages never share a parity. Existing JAHIS data validation and user confirmation remain required. Original root CI full-run result was not successful; the QR-specific three browser jobs were reported success separately. This document does not claim full CI or production readiness.

## SA extension verification, 2027-01-01

- Final independent app: 143/143 automated tests passed, including 45/45 QR tests (12 baseline, 18 newly generated QR image cases, 15 safety cases).
- QRSupport SHA-256: `27a43a2576cdc4035b97b54128d189925d02a6518805c9af95daef593f8b172d`. Duplicate sequence numbers with conflicting mode/count/ECI signatures are rejected even if reconstructed bytes match.
- The six additional browser E2E cases and the updated Android workflow have not been run; physical phones and real pharmacy QR remain unverified.

## Reproduction without modifying upstream

Run `npm ci` at the repository root and `npm --prefix sites run build`. `prepare-decoder.mjs` checks the root package and lock versions, pinned archive SRI, installed package identity, exact UMD length/SHA-256, and exact upstream license SHA-256 before generating the ignored local files. No external requests are made by the build/runtime. Run `npm --prefix sites test` after building. An upgrade must begin from an explicitly reviewed lockfile and update the verified hashes together with the existing QR tests, not a floating npm tag.
