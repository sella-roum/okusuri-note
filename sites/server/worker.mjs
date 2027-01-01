// Sites dispatch supplies authenticated identity headers. Never accept a browser-supplied
// identity from JSON, query parameters, cookies, or the service bypass credential.
import { createBackend } from './backend.mjs';
import { createStore } from './store.mjs';

const RPC_ARITY = Object.freeze({
    getData: 0, operationStatus: 2, getBook: 0, getHistory: 1, previewImport: 1,
    mutate: 1, getOriginal: 1, exportBackup: 0, restoreBackup: 2, rebuildData: 0
});
const MAX_REQUEST_BYTES = 32 * 1024 * 1024;
const SECURITY_HEADERS = Object.freeze({
    'Cache-Control': 'no-store, private, max-age=0',
    'Pragma': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Resource-Policy': 'same-origin'
});
function normalizeEmail(value) {
    if (typeof value !== 'string') return null;
    const s=value.trim().toLowerCase();
    if (s.length > 254 || !/^[a-z0-9_%+\-]+(?:\.[a-z0-9_%+\-]+)*@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(s) || s.split('@')[0].length>64) return null;
    return s;
}
function authenticatedOwner(request, env) {
    const raw = env?.ALLOWED_EMAILS;
    if (typeof raw !== 'string' || raw.length > 4096) return null;
    const allowed = raw.split(',').map(normalizeEmail);
    if (!allowed.length || allowed.some(x => !x)) return null;
    const email=normalizeEmail(request.headers.get('oai-authenticated-user-email'));
    const id=request.headers.get('oai-authenticated-user-id');
    if (!email || !id || !/^[A-Za-z0-9_:-]{1,200}$/.test(id) || !allowed.includes(email)) return null;
    return id;
}
function response(body, status, mime) {
    const headers=new Headers(SECURITY_HEADERS);
    if (mime) headers.set('Content-Type',mime);
    return new Response(body,{status,headers});
}
function json(value,status=200) {
    return response(JSON.stringify(value),status,'application/json; charset=utf-8');
}
function deny() { return response(null,403,'text/plain; charset=utf-8'); }
class ClientInputError extends Error {}
async function readBody(request) {
    const declared=request.headers.get('content-length');
    if (declared!==null && (!/^\d+$/.test(declared) || Number(declared)>MAX_REQUEST_BYTES))
        throw new ClientInputError('入力容量が大きすぎます');
    if (!request.body) throw new ClientInputError('入力がありません');
    const reader=request.body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});
    let count=0, result='';
    try {
        for (;;) {
            const {done,value}=await reader.read();
            if (done) break;
            count+=value.byteLength;
            if (count>MAX_REQUEST_BYTES) {
                await reader.cancel();
                throw new ClientInputError('入力容量が大きすぎます');
            }
            result+=decoder.decode(value,{stream:true});
        }
        result+=decoder.decode();
    } catch (error) {
        if (error instanceof ClientInputError) throw error;
        throw new ClientInputError('入力を読み取れません');
    } finally { reader.releaseLock(); }
    try { return JSON.parse(result); }
    catch { throw new ClientInputError('入力形式が不正です'); }
}
const STATIC_ERRORS = new Set([
    "1〜100件のデータを選択してください",
    "1〜100件を選択してください",
    "1操作の保存容量を超えました。小分けにしてください",
    "CSVの引用符が不正です",
    "CSVの引用符が閉じていません",
    "CSVデータが不正です",
    "JAHISヘッダーがありません。QR連結または文字コードを確認してください",
    "RP番号が不正です",
    "この薬剤・時刻の予定は記録済みです",
    "アプリで復元できるバックアップ上限（800万文字・2万操作）を超えています。台帳と原本を別途保全してください。",
    "サーバー設定が不正です",
    "バックアップ形式または件数が不正です",
    "プレビューと原本が一致しません",
    "ページ番号が不正です",
    "不正な操作",
    "予定と服用在庫の薬剤が一致しません",
    "予定なしの未服用記録はできません",
    "予定を1〜12件入力してください",
    "予定時刻が不正です",
    "予定時刻が重複しています",
    "予定種別が不正です",
    "予定量は正数にしてください",
    "他の操作で台帳が更新されました。最新の内容を確認して再試行してください。",
    "他の操作で台帳が更新されました。閉じて更新し、実残数を数え直してください。",
    "保存または読み取り結果を確認できません。通信状態を確認してください。",
    "入力がありません",
    "入力を読み取れません",
    "入力容量が大きすぎます",
    "入力形式が不正です",
    "分割ヘッダーが不整合です",
    "分割制御レコードが不正です",
    "分割制御レコードが複数あります",
    "分割数が一致しません",
    "医療機関発行の対応JAHISデータのみ取り込めます",
    "単位不明：手動登録してください",
    "原本がありません",
    "原本が不整合です",
    "原本が不足しています",
    "原本の整合性エラー",
    "原本分割情報が不整合です",
    "取り消し可能な記録がありません",
    "取り消せる調剤がありません",
    "取り込み対象の調剤薬がありません",
    "取り込み済みのデータです",
    "取消対象が不正です",
    "台帳に復元上限を超える操作があります",
    "台帳イベントが不正です",
    "同じ連番に異なるデータがあります",
    "同一RPの用法が重複しています",
    "同一薬剤に重複する予定があります。旧予定の停止を確認してください",
    "名称・単位は必須です",
    "在庫不足：実残数を確認してください",
    "在庫内訳が不正です",
    "在庫内訳と服用量が一致しません",
    "在庫基準日時が未来です",
    "在庫数量を確認してください",
    "完全な調剤データを1件ずつ確定してください",
    "実在庫の基準日時より前の服薬は記録できません（消費済みの二重減算防止）",
    "復元イベントの内容が不正です: ",
    "復元可能性を確認できません。台帳と原本を別途保全してください：",
    "復元後の薬剤在庫が不正です",
    "操作IDの再利用",
    "操作ID不正",
    "操作内容が不正です",
    "数量が不正です",
    "数量が不足しています",
    "数量は小数5桁以内で入力してください",
    "数量件数が一致しません",
    "文字化けまたはサイズ超過",
    "文字数上限を超えています",
    "既存台帳には復元できません。空の別台帳を使用してください",
    "日付が不正です",
    "旧版のバックアップに原本変更が含まれています。元の台帳を更新版で再出力してください",
    "時刻が不正です",
    "服用対象が不正です",
    "服用日時が不正です",
    "服用状態が不正です",
    "服用量は正数にしてください",
    "服薬・棚卸し・有効な予定があるため取り込み取消不可",
    "未参照の原本が含まれています",
    "未対応の操作です",
    "未復元または不正なJAHISデータ",
    "未来の予定は記録できません",
    "未来の台帳イベントは復元できません",
    "未来の服用は記録できません",
    "未来開始の予定に切り替える場合は開始日に旧予定を停止してください",
    "未知のイベント",
    "確認文字列が必要です",
    "空データ",
    "終了日が開始日より前です",
    "薬剤が存在しません",
    "薬剤IDが重複しています",
    "薬剤と用法の対応が不完全です",
    "薬剤名がありません",
    "記録後に棚卸しがあるため取消できません。実残数を維持するための制限です",
    "該当する服薬予定がありません",
    "調剤データが保存上限を超えています",
    "調剤日より前に調剤レコードがあります",
    "調剤日を解釈できません",
    "調整理由は必須です"
]);
function safeError(error) {
    const raw=typeof error?.message==='string'?error.message:'';
    const rejected=raw.startsWith('[REJECTED] ');
    const m=rejected?raw.slice(11):raw;
    if (STATIC_ERRORS.has(m)) return (rejected?'[REJECTED] ':'')+m;
    if (/^復元イベントの内容が不正です: (?:import|manual|schedule|take|undo|adjust|cancelImport)$/.test(m)) return m;
    if (m.startsWith('復元可能性を確認できません。')) return '復元可能性を確認できません。台帳と原本を別途保全してください。';
    if (rejected) return '[REJECTED] 入力内容が不正です。';
    if (error instanceof SyntaxError) return '入力形式が不正です';
    return '処理結果を確認できません。入力と通信状態を確認してください。';
}
export function createWorker(assets={}) {
    return {async fetch(request,env) {
        const owner=authenticatedOwner(request,env);
        if (!owner) return deny();
        const url=new URL(request.url);
        if (url.pathname==='/api/rpc') {
            if (request.method!=='POST') return json({ok:false,error:'未対応の操作です'},405);
            // Same-origin browser POST supplies Origin; prevent cross-origin writes.
            if (request.headers.get('origin')!==url.origin ||
                (request.headers.get('sec-fetch-site') && request.headers.get('sec-fetch-site')!=='same-origin'))
                return deny();
            if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))
                return json({ok:false,error:'入力形式が不正です'},415);
            let input;
            try { input=await readBody(request); }
            catch (error) { return json({ok:false,error:safeError(error)},400); }
            if (!input || typeof input!=='object' || Array.isArray(input) ||
                Object.keys(input).some(key=>!['method','args'].includes(key)) ||
                typeof input.method!=='string' || !Object.hasOwn(RPC_ARITY,input.method) ||
                !Array.isArray(input.args) || input.args.length>RPC_ARITY[input.method] ||
                input.args.length<(input.method==='operationStatus'?1:input.method==='getHistory'?0:RPC_ARITY[input.method]))
                return json({ok:false,error:'未対応の操作です'},400);
            if (!env.DB || typeof env.DB.prepare!=='function')
                return json({ok:false,error:'保存先に接続できません'},503);
            try {
                const api=createBackend({store:createStore(env.DB,owner),ownerKey:owner});
                const result=await api.dispatch(input.method,input.args);
                return json({ok:true,result});
            } catch (error) {
                const message=safeError(error);
                return json({ok:false,error:message},
                    message.startsWith('[REJECTED]')?400:
                    message.includes('結果を確認できません')?503:400);
            }
        }
        if (request.method!=='GET' && request.method!=='HEAD')
            return response(null,405,'text/plain; charset=utf-8');
        const route=url.pathname==='/'?'/index.html':url.pathname;
        const asset=Object.hasOwn(assets,route)?assets[route]:null;
        if (!asset) return response(null,404,'text/plain; charset=utf-8');
        return response(request.method==='HEAD'?null:asset.body,200,asset.mime);
    }};
}
export default createWorker();
