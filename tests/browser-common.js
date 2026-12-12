const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const ROOT = path.resolve(__dirname, '..');
const MOCK = `<script>
const mockLot={id:'r-aaaaaaaaaaaaaaaa',name:'架空薬A',initial:2100000,balance:2100000,unit:'錠',date:'2026-12-12',pharmacy:'架空薬局',hospital:'架空病院',usage:'毎食後',schedule:{mode:'daily',start:'2026-12-12',end:'',slots:[{time:'08:00',qty:100000,label:'朝食後'}]}};
const mockState={lots:[mockLot],imports:[],logs:[],adjustments:[],usedSlots:{},today:'2026-12-12'};
function mockRun(name,args){if(name==='getData')return mockState;if(name==='getBook')return [];if(name==='getHistory')return {rows:mockState.logs.map(x=>({...x,kind:'log',when:x.at})),total:mockState.logs.length};if(name==='operationStatus')return {committed:false,data:mockState};if(name==='mutate'){const r=args[0];if(r.type==='take'){const i=r.payload.items[0];mockLot.balance-=Math.round(Number(i.qty)*100000);const item={...i,qty:Math.round(Number(i.qty)*100000)};mockState.logs.push({id:r.id,at:r.payload.at,items:[item],void:false});mockState.usedSlots[i.slot]=r.id;}return mockState;}if(name==='previewImport')return {pending:[{id:'12345678901234',received:1,total:2}],documents:[]};throw Error('mock unexpected '+name);}
const google={script:{get run(){let ok,bad;return new Proxy({withSuccessHandler(fn){ok=fn;return this},withFailureHandler(fn){bad=fn;return this}},{get(o,k){return k in o?o[k]:(...args)=>{try{ok(mockRun(k,args));}catch(e){bad(e);}}}});}}};
</script>`;
const BRIDGE = `<script>
let loseNext=false, loseStatus=false;
const google={script:{get run(){let ok,bad;return new Proxy({withSuccessHandler(fn){ok=fn;return this},withFailureHandler(fn){bad=fn;return this}},{get(o,k){return k in o?o[k]:async (...args)=>{
  await new Promise(r=>setTimeout(r,25));
  const reply=await bridge(k,args);
  if(k==='mutate'&&loseNext){loseNext=false;bad({message:'synthetic response lost'});return;}
  if(k==='operationStatus'&&loseStatus){loseStatus=false;bad({message:'synthetic status lost'});return;}
  if(reply.error)bad({message:reply.error});else ok(reply.result);
};}});}}};
</script>`;
function html(mock = MOCK, src = path.join(ROOT, 'src')) {
    let value = fs.readFileSync(path.join(src, 'Index.html'), 'utf8');
    for (const name of ['Styles', 'QRDecoder', 'QRSupport', 'Client'])
        value = value.replace(
            `<?!= include_('${name}'); ?>`,
            () =>
                (name === 'Client' ? mock : '') +
                fs.readFileSync(path.join(src, name + '.html'), 'utf8')
        );
    return value
        .replace('<base target="_top">', '')
        .replace(
            '<head>',
            '<head><meta name="viewport" content="width=device-width, initial-scale=1">'
        );
}
async function withPage(browser, options, fn) {
    const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        timezoneId: 'Asia/Tokyo',
        ...options
    });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    try {
        await fn(page);
        assert.deepEqual(errors, []);
    } finally {
        await page.close();
    }
}
const button = (p, name) => p.getByRole('button', { name, exact: true });
const heading = (p, name) => p.getByRole('heading', { name, exact: true });
const text = (p, t) => p.getByText(t, { exact: true });
const label = (p, t) => p.getByLabel(t, { exact: true });
module.exports = { ROOT, MOCK, BRIDGE, html, withPage, button, heading, text, label };
