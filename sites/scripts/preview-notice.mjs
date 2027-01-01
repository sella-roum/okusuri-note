// Test-only HTML response decorator. Never included in the deployed Worker.
const header='<header><h1>お薬手帳</h1></header>';
const notice='<p class="test-notice" role="note">ローカル検証環境：ダミーデータ専用です。実際の薬剤・服用記録・個人情報は入力しないでください。</p>';
export async function previewBody(response,method) {
 const headers=new Headers(response.headers);
 if(method==='HEAD') return {headers,body:undefined};
 if(response.ok && method==='GET' && /^text\/html(?:;|$)/i.test(headers.get('content-type')||'')) {
  const html=await response.text();
  if(html.split(header).length!==2) throw Error('Local preview HTML header mismatch');
  headers.delete('content-length');
  headers.delete('etag');
  return {headers,body:Buffer.from(html.replace(header,header.replace('</header>',notice+'</header>')))};
 }
 return {headers,body:Buffer.from(await response.arrayBuffer())};
}
