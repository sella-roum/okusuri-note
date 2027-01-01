import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepareDecoder} from './prepare-decoder.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const dist=path.join(root,'dist');
const read=async name=>fs.readFile(path.join(root,name),'utf8');
const exact=(source,from,to='')=>{
 const count=source.split(from).length-1;
 if(count!==1)throw Error('Unexpected source module shape: '+from);
 return source.replace(from,to);
};
let core=await read('server/core.mjs');
core=exact(core,'export default Core;');
let backend=await read('server/backend.mjs');
backend=exact(backend,"import Core from './core.mjs';");
backend=exact(backend,'export function createBackend','function createBackend');
let store=await read('server/store.mjs');
store=exact(store,'export class D1Store','class D1Store');
store=exact(store,'export function createStore','function createStore');
let worker=await read('server/worker.mjs');
worker=exact(worker,"import { createBackend } from './backend.mjs';");
worker=exact(worker,"import { createStore } from './store.mjs';");
worker=exact(worker,'export function createWorker','function createWorker');
worker=exact(worker,'export default createWorker();');
const mime={'index.html':'text/html; charset=utf-8','styles.css':'text/css; charset=utf-8','qr-decoder.js':'text/javascript; charset=utf-8','qr-support.js':'text/javascript; charset=utf-8','client.js':'text/javascript; charset=utf-8'};
await prepareDecoder();
const assets={};
for(const [name,type] of Object.entries(mime))assets['/'+name]={mime:type,body:await read('web/'+name)};
for(const [name,source] of Object.entries({'zxing.txt':'ZXing-LICENSE.txt','ts-custom-error.txt':'TS-CUSTOM-ERROR-LICENSE','zxing-text-encoding.md':'ZXing-TEXT-ENCODING-LICENSE.md'}))assets['/licenses/'+name]={mime:'text/plain; charset=utf-8',body:await read('docs/'+source)};
const out='// Deterministic build; original domain Core is reused.\n'+
  'const Core = (()=>{\n'+core+'\nreturn Core;\n})();\n'+
  'const {createBackend} = (()=>{\n'+backend+'\nreturn {createBackend};\n})();\n'+
  'const {createStore} = (()=>{\n'+store+'\nreturn {createStore};\n})();\n'+
  'const createWorker = (()=>{\n'+worker+'\nreturn createWorker;\n})();\n'+
  'const ASSETS = '+JSON.stringify(assets)+';\nexport default createWorker(ASSETS);\n';
await fs.rm(dist,{recursive:true,force:true});
await fs.mkdir(path.join(dist,'server'),{recursive:true});
await fs.mkdir(path.join(dist,'.openai'),{recursive:true});
await fs.writeFile(path.join(dist,'server','index.js'),out);
const deployment=process.argv.slice(2);
if(deployment.length && (deployment.length!==1 || deployment[0]!=='--deploy'))throw Error('Unexpected build option');
const manifestFile=deployment.length ? '.openai/hosting.local.json' : '.openai/hosting.json';
const manifest=JSON.parse(await read(manifestFile));
if(manifest.d1!=='DB'||Object.keys(manifest).sort().join(',')!=='d1,project_id'||
  (deployment.length ? !/^appgprj_[a-f0-9]{32}$/.test(manifest.project_id):manifest.project_id!=='fixture-ci-no-deploy'))
 throw Error('Invalid Worker manifest');
await fs.copyFile(path.join(root,manifestFile),path.join(dist,'.openai/hosting.json'));
await fs.cp(path.join(root,'drizzle'),path.join(dist,'drizzle'),{recursive:true});
console.log('Bundled Worker',Buffer.byteLength(out),'bytes; D1 migrations copied');
