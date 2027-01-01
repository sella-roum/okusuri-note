import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
const src=(file)=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
const sha=(value)=>createHash('sha256').update(value).digest('hex');
test('Core is the pinned original algorithm with ESM export only',()=>{
 const actual=src('server/core.mjs');
 const added='\nexport default Core;\n';
 assert.ok(actual.endsWith(added));
 assert.equal(sha(actual.slice(0,-added.length)), '3b77533c7158b12a7ee36dc269518c59d21acb643b21e597cac8e1adb384ad45');
});
test('QR decoder is the exact pinned distributable and local-only',()=>{
 assert.equal(sha(src('web/qr-decoder.js')),'3ede94153fb0c5b67a12d7adff6decd827c2b22714fdc6faecf27a8f20937ea6');
 const index=src('web/index.html');
 assert.match(index,/src="\/qr-decoder\.js"/);
 assert.doesNotMatch(index,/<script[^>]+src="https?:/i);
 assert.doesNotMatch(index,/\son[a-z]+=/i);
 assert.match(index,/ダミーデータ専用/);
});
test('Server and client are detached from GAS services',()=>{
 for(const file of ['server/backend.mjs','server/store.mjs','server/worker.mjs','web/client.js','web/index.html']) {
  assert.doesNotMatch(src(file),/\b(?:google\.script\.run|SpreadsheetApp|DriveApp|PropertiesService|LockService|Session\.getActiveUser)\b/);
 }
 const script=src('web/client.js');
 assert.doesNotMatch(script,/\.innerHTML\s*=|\.outerHTML\s*=|document\.write\(/);
});
test('Deployment manifest has D1 only and omits local dummy preview code',()=>{
 const manifest=JSON.parse(src('dist/.openai/hosting.json'));
 assert.equal(manifest.d1,'DB');assert.equal(manifest.project_id,'fixture-ci-no-deploy');assert.equal(manifest.static,undefined);
 assert.deepEqual(readdirSync(new URL('../dist/',import.meta.url)).sort(),['.openai','drizzle','server']);
 const worker=src('dist/server/index.js');
 assert.doesNotMatch(worker,/owner-preview-dummy|owner@example\.test|\.preview-data\/dummy\.sqlite/);
 assert.doesNotMatch(worker,/appgprj_[a-f0-9]{32}/i);
 assert.doesNotMatch(worker,/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
 assert.match(worker,/oai-authenticated-user-id/);
 assert.match(worker,/ALLOWED_EMAILS/);
});
test('QR license links are settings-only, not a global footer; all local licenses retained',()=>{
 const html=src('web/index.html'), client=src('web/client.js'), css=src('web/styles.css');
 assert.doesNotMatch(html,/ライセンス|\/licenses\/|license-note/);
 assert.doesNotMatch(css,/\.license-note\b/);
 const settings=client.slice(client.indexOf('function settingsPage('),client.indexOf("try {\n    document.documentElement.dataset.theme"));
 assert.match(settings,/licenseCard\(\)/);
 assert.equal((client.match(/licenseCard\(\)/g)||[]).length,2); // declaration + settings only
 for(const [route,file] of [['zxing.txt','ZXing-LICENSE.txt'],['ts-custom-error.txt','TS-CUSTOM-ERROR-LICENSE'],['zxing-text-encoding.md','ZXing-TEXT-ENCODING-LICENSE.md']]){
  assert.ok(client.includes('/licenses/'+route));assert.ok(src('docs/'+file).length>500);
 }
 assert.match(css,/\.license-links a\s*\{[^}]*min-height:44px/);
});
