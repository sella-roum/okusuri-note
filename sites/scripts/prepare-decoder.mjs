// Generate exact local runtime asset from the parent repository's locked dependency.
// No network I/O in build and no fallback to an unverified asset.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const repo=path.dirname(root);
const version='0.23.0';
const integrity='sha512-6fkkoFwP8CHxl6ugnPsj74PLJgX2iRv5zczGAyt5OBzQgxFhuhF0NCEc4t4OvSr8xAv2MRLlI0Iu9ZGDZQ2urA==';
const sha=(bytes)=>createHash('sha256').update(bytes).digest('hex');
const json=async(file)=>JSON.parse(await fs.readFile(file,'utf8'));

export async function prepareDecoder() {
 const pkg=path.join(repo,'node_modules/@zxing/library');
 const dependency=await json(path.join(repo,'package.json'));
 const lock=await json(path.join(repo,'package-lock.json'));
 const meta=await json(path.join(pkg,'package.json'));
 assert.equal(dependency.devDependencies['@zxing/library'],version);
 assert.equal(lock.packages['node_modules/@zxing/library'].version,version);
 assert.equal(lock.packages['node_modules/@zxing/library'].integrity,integrity);
 assert.equal(meta.name,'@zxing/library');
 assert.equal(meta.version,version);
 const bytes=await fs.readFile(path.join(pkg,'umd/index.min.js'));
 assert.equal(bytes.length,362150);
 assert.equal(sha(bytes),'3ede94153fb0c5b67a12d7adff6decd827c2b22714fdc6faecf27a8f20937ea6');
 assert(!/<\/script/i.test(bytes.toString('utf8')));
 const license=await fs.readFile(path.join(pkg,'LICENSE'));
 assert.equal(sha(license),'849b3ff4527ff587eecc78736b5685bbba7a44b071f3b944da914e832292f6c0');
 await fs.writeFile(path.join(root,'web/qr-decoder.js'),bytes);
 await fs.writeFile(path.join(root,'docs/ZXing-LICENSE.txt'),license);
}
