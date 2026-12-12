'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const fixture = path.join(root, 'tests/fixtures/qr');
const output = path.join(root, 'artifacts/qr-generated');
function input() {
    const groups = JSON.parse(
        fs.readFileSync(path.join(fixture, 'structured-append.json'), 'utf8')
    );
    for (const g of groups) {
        const bytes = Buffer.concat(g.parts.map((p) => Buffer.from(p.bytes)));
        assert.equal(new TextDecoder(g.encoding, { fatal: true }).decode(bytes), g.text);
        assert(
            g.parts.every(
                (p, i) =>
                    p.sequence === ((i << 4) | (g.parts.length - 1)) &&
                    p.parity === bytes.reduce((a, b) => a ^ b, 0)
            )
        );
    }
    return groups;
}
async function generate() {
    const { QRCode } = await import('specqr');
    const engine = process.env.BROWSER_ENGINE || 'chromium';
    assert(['chromium', 'firefox', 'webkit'].includes(engine));
    const browserType = require('@playwright/test')[engine];
    const groups = input();
    fs.mkdirSync(output, { recursive: true });
    const encode = (bytes, header) =>
        QRCode.generateSegments(
            [
                ...(header ? [{ mode: 'structured-append', ...header }] : []),
                { mode: 'byte', data: Uint8Array.from(bytes) }
            ],
            { output: 'png', errorCorrectionLevel: 'M', ...(header ? { version: 15 } : {}) }
        );
    for (const [name, bytes] of [
        ['utf8', Buffer.from(groups[0].text)],
        [
            'shift_jis',
            Buffer.concat(
                groups
                    .find((g) => g.encoding === 'shift_jis')
                    .parts.map((p) => Buffer.from(p.bytes))
            )
        ],
        ['second', Buffer.from(fs.readFileSync(path.join(fixture, 'second.txt'), 'utf8'))]
    ]) {
        fs.writeFileSync(path.join(output, name + '.png'), await encode(bytes));
        fs.copyFileSync(path.join(fixture, name + '.txt'), path.join(output, name + '.txt'));
    }
    for (const group of groups)
        for (const [i, part] of group.parts.entries())
            fs.writeFileSync(
                path.join(output, part.name + '.png'),
                await encode(Buffer.from(part.bytes), {
                    index: i + 1,
                    total: group.parts.length,
                    parity: part.parity
                })
            );
    fs.copyFileSync(
        path.join(fixture, 'structured-append.json'),
        path.join(output, 'structured-append.json')
    );
    const browser = await browserType.launch(
        engine === 'chromium' && process.env.CHROMIUM_PATH
            ? { executablePath: process.env.CHROMIUM_PATH }
            : {}
    );
    try {
        const page = await browser.newPage();
        const data = ['utf8', 'second'].map(
            (name) =>
                'data:image/png;base64,' +
                fs.readFileSync(path.join(output, name + '.png')).toString('base64')
        );
        const result = await page.evaluate(async (urls) => {
            const [a, b] = await Promise.all(
                urls.map(async (src) => {
                    const img = new Image();
                    img.src = src;
                    await img.decode();
                    return img;
                })
            );
            const canvas = document.createElement('canvas');
            canvas.width = a.width + b.width + 30;
            canvas.height = Math.max(a.height, b.height) + 20;
            let ctx = canvas.getContext('2d');
            ctx.fillStyle = 'white';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(a, 0, 10);
            ctx.drawImage(b, a.width + 30, 10);
            const multiple = canvas.toDataURL('image/png');
            canvas.width = a.height;
            canvas.height = a.width;
            ctx = canvas.getContext('2d');
            ctx.translate(canvas.width, 0);
            ctx.rotate(Math.PI / 2);
            ctx.drawImage(a, 0, 0);
            return { multiple, rotated: canvas.toDataURL('image/png') };
        }, data);
        for (const [name, url] of Object.entries(result))
            fs.writeFileSync(
                path.join(output, name + '.png'),
                Buffer.from(url.split(',')[1], 'base64')
            );
    } finally {
        await browser.close();
    }
    console.log('Generated independent QR candidate images (not yet verified):', output);
    return output;
}
module.exports = { input, generate, output };
if (require.main === module)
    generate().catch((e) => {
        console.error(e);
        process.exitCode = 1;
    });
