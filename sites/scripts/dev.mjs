// Local dummy preview only. Never bundled/deployed, and never opens real data.
import http from 'node:http';
import { previewBody } from './preview-notice.mjs';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from '../dist/server/index.js';
import { createTestDb } from '../tests/store-test-d1.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const folder=path.join(root,'.preview-data');mkdirSync(folder,{recursive:true});
const DB=createTestDb(path.join(folder,'dummy.sqlite'));
const env={DB,ALLOWED_EMAILS:'owner@example.test'};
const args=process.argv.slice(2),portArg=args.indexOf('--port');
const PORT=Number(process.env.PORT|| (portArg>=0?args[portArg+1]:3000));
const server=http.createServer(async (req,res)=>{
 try {
  const headers=new Headers();
  for(const [k,v] of Object.entries(req.headers)) if(v!==undefined) headers.set(k,Array.isArray(v)?v.join(','):v);
  // Mock authenticated owner only in this test fixture. All deployed routes still
  // use platform-provided headers and configured server-only allowlist.
  headers.set('oai-authenticated-user-id','owner-preview-dummy');
  headers.set('oai-authenticated-user-email','owner@example.test');
  const host=headers.get('host');
  // No proxy/Origin trust in the dummy preview. Reject rebinding and foreign hosts.
  if(!['127.0.0.1:'+PORT,'localhost:'+PORT].includes(host)){res.writeHead(403);res.end();return}
  const origin='http://'+host;
  const requestUrl=new URL(req.url,origin);
  if(requestUrl.origin!==origin){res.writeHead(403);res.end();return}
  const init={method:req.method,headers};
  if(!['GET','HEAD'].includes(req.method)){init.body=req;init.duplex='half'}
  const response=await worker.fetch(new Request(requestUrl,init),env);
  const preview=await previewBody(response,req.method);
  res.writeHead(response.status,Object.fromEntries(preview.headers));
  res.end(preview.body);
 }catch{res.writeHead(500,{'Content-Type':'text/plain','Cache-Control':'no-store'});res.end('Preview error')}
});
server.listen(PORT,'127.0.0.1',()=>console.log('Local dummy preview ready on http://127.0.0.1:'+PORT));
process.on('SIGTERM',()=>server.close(()=>{DB.close();process.exit(0)}));
