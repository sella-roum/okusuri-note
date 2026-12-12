const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { bundle } = require('../scripts/vendor-zxing');
test('vendor uses locked version, preserves source placeholder, rejects unsafe bundle', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zxing-'));
    try {
        const pkg = path.join(dir, 'node_modules/@zxing/library');
        fs.mkdirSync(path.join(pkg, 'umd'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'src'));
        fs.writeFileSync(path.join(dir, 'src/QRDecoder.html'), 'placeholder');
        const json = (p, o) => fs.writeFileSync(p, JSON.stringify(o));
        json(path.join(dir, 'package.json'), { devDependencies: { '@zxing/library': '0.23.1' } });
        json(path.join(dir, 'package-lock.json'), {
            packages: { 'node_modules/@zxing/library': { version: '0.23.1' } }
        });
        json(path.join(pkg, 'package.json'), { name: '@zxing/library', version: '0.23.1' });
        fs.writeFileSync(path.join(pkg, 'LICENSE'), 'synthetic license');
        fs.writeFileSync(path.join(pkg, 'umd/index.min.js'), '/* synthetic */');
        const out = bundle(dir);
        assert.equal(fs.readFileSync(path.join(dir, 'src/QRDecoder.html'), 'utf8'), 'placeholder');
        assert.match(fs.readFileSync(path.join(out, 'src/QRDecoder.html'), 'utf8'), /synthetic/);
        assert.match(
            fs.readFileSync(path.join(out, 'ZXing-BUNDLE-SHA256.txt'), 'utf8'),
            /^[a-f0-9]{64}  @zxing\/library@0\.23\.1/
        );
        fs.writeFileSync(path.join(pkg, 'umd/index.min.js'), '</script>');
        assert.throws(() => bundle(dir), /Unsafe/);
        json(path.join(pkg, 'package.json'), { name: '@zxing/library', version: '0.23.0' });
        assert.throws(() => bundle(dir));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
