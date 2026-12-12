'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
function bundle(rootDir = root) {
    const pkg = path.join(rootDir, 'node_modules/@zxing/library');
    const json = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
    const meta = json(path.join(pkg, 'package.json')),
        version = json(path.join(rootDir, 'package.json')).devDependencies['@zxing/library'],
        lock = json(path.join(rootDir, 'package-lock.json'));
    assert.equal(meta.name, '@zxing/library');
    assert.equal(meta.version, version);
    assert.equal(lock.packages['node_modules/@zxing/library'].version, version);
    const bytes = fs.readFileSync(path.join(pkg, 'umd/index.min.js'));
    assert(
        bytes.length && bytes.length <= 3_000_000 && !/<\/script/i.test(bytes.toString('utf8')),
        'Unsafe or invalid bundle'
    );
    const license = ['LICENSE', 'LICENSE.md', 'LICENSE.txt']
        .map((n) => path.join(pkg, n))
        .find((n) => fs.existsSync(n));
    assert(license, 'Missing upstream license');
    const dest = path.join(rootDir, 'artifacts/gas-source');
    fs.rmSync(dest, { recursive: true, force: true });
    fs.mkdirSync(dest, { recursive: true });
    fs.cpSync(path.join(rootDir, 'src'), path.join(dest, 'src'), { recursive: true });
    fs.writeFileSync(
        path.join(dest, 'src/QRDecoder.html'),
        Buffer.concat([Buffer.from('<script>\n'), bytes, Buffer.from('\n</script>\n')])
    );
    fs.copyFileSync(license, path.join(dest, 'ZXing-LICENSE.txt'));
    fs.writeFileSync(
        path.join(dest, 'ZXing-BUNDLE-SHA256.txt'),
        `${crypto.createHash('sha256').update(bytes).digest('hex')}  @zxing/library@${version}/umd/index.min.js\n`
    );
    return dest;
}
module.exports = { bundle };
if (require.main === module) console.log('Generated unverified deployment source:', bundle());
