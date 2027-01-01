# SitesのD1永続ストレージ

移行元: `sella-roum/okusuri-note` main `a3dc74260d3024a3a74fdc187ee4ea6f3f1d73bb`。元リポジトリ/GAS/実医療データは未変更。本資料のテストは架空レコードのみ。

## 方式

- GASの追記Journal論理形式 `{id, at, type, requestHash, payload}` を維持。D1では `ledger_heads`（owner別revision、空は1）、`journal`（owner/seq主キー、owner/id一意）、`originals`、`original_parts` に分割。全queryのownerはサーバー側認可から受け、bindパラメータに限定。
- D1 `batch()` 1回が原子トランザクション。named CHECK `revision_cas` で期待revision不一致を明示的な失敗にし、無変更と誤認される0行更新を防ぐ。同一batch内に元原本・パート・イベントを置き、部分保存・孤立原本を防止。複数端末は同じrevisionから片方だけ成功。
- SQL guard以外の例外（通信失敗、応答途絶等）は成功/失敗が確定していないものとして扱う。保護対象の値やSQLエラーデータを公開ログへ出さない。冪等性ID/hash再照会はbackend担当。
- バックアップ復元はCoreによる全イベント/原本の検証後、空のowner台帳のみを条件に1 batchで実行。JSON_eachによる1.5MB以下のbindに分けるがtransactionは分割しない。1行の原本は最大20万文字、原本パートは100まで個別のrowに保存。
- 読み込みはownerのrevisionを一回のSQLで観測し、不可変イベントのseqでその時点だけを復元。headとcountが矛盾すれば拒否。最大512件/page、owner別payload最大UTF8バイトを観測して15MB/(2×max+1024)を上限として縮小する。元原本のパートは16件/page、パート数・順序不整合を拒否。
- 多数原本のバックアップ読込は512ハッシュごとのowner-scoped JSON bindでまとめ、原本/パートのUTF-8 bytes集計に基づく15MBの応答予算を超える場合はグループを二分。単一原本は16パート/pageへフォールバック。要求したハッシュ・全パートのexactness・件数・順序を確認し、総原本文字列のUTF-8が2400万bytes超（800万UTF-16文字には収まらないことが確実）の場合は取得前に拒否。
- D1の保存は永続ストレージであり、localStorage/ブラウザ履歴が消えても記録は残る。Hosted D1の実配備とアクセス制御の確認はrootの実HTTP検証を参照。

## 公式D1制約と対応

- [Limits](https://developers.cloudflare.com/d1/platform/limits/)（2026-12-23更新）: 文字列/行2,000,000 bytes、SQL文100KB、100 bind/query、結果50MB、DB request 30秒（batch全体含む）、Free 1,000 queries/Worker invocation、Paid既定10,000。batchは1 queryとして計上。
- [D1 Database batch](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch): 全prepared statementはトランザクションで実行、文失敗/commit不能なら変更は一切適用されない。
- [Query JSON](https://developers.cloudflare.com/d1/sql-api/query-json/): bindしたJSON配列をjson_eachで行へ展開可能。
- Worker 128MB isolateメモリ・D1 30秒のネットワーク/処理費用制約は大容量で別途実測が必要。最大2万操作・800万UTF-16コード単位という既存バックアップ上限は維持。制約超過時は汎用の保存結果不明エラーとし、部分復元は行わない。

## 検証（SQLite実トランザクション）

`node --test tests/store-atomic.test.mjs`（Node v24.24.0）: 19/19 PASS。SQLiteファイルの再接続、同revision並行追記の片方のみ成功、別owner/同ID/同hash分離、SQL injection風owner入力、原本/イベント/guardの失敗rollback、commit後応答喪失の読戻し、空台帳のみ復元、restore/append競合、immutable snapshot、20,000イベント・7,200,074 UTF-16コード単位（14,400,074 UTF-8 bytes）のバックアップ1batch復元/読戻し一致・典型データread 41回以下、20万文字×20パートの読戻し、欠損検出、最大サイズ多バイトpayload時のadaptive pageを検証。さらに原本2万件＋イベント2万件のストレージ境界でload+bulk読込161 query以下、bind1.5MB以下、bulk群分割・単一fallback、他owner/欠損/重複/破損/確実なサイズ超過拒否を検証。原本2万件fixtureはストレージ境界用の架空文字列であり、JAHIS意味検証済みバックアップの保証ではない。

D1 API・SQLite相当の制約を模擬する試験であり、実Cloudflareネットワーク/Hosted D1の最大境界・処理時間の証明ではない。
