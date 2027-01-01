# おくすり手帳・服薬・残薬管理（ChatGPT Sites版）
既存GAS版から独立した、本人限定のおくすり手帳・服薬・残薬管理アプリです。本番画面とローカル検証画面を区別し、ダミーデータ専用の注意はローカル模擬接続にのみ表示します。既存実薬剤・服用記録・患者情報の移行は実施していません。実機受入、認証、運用・プライバシーの未確認事項は検証記録に明示しています。服用判断・処方変更・相互作用判定を行うものではありません。

## 移行元
- https://github.com/sella-roum/okusuri-note
- 読取時点の main: `a3dc74260d3024a3a74fdc187ee4ea6f3f1d73bb`
- GAS版のコード・デプロイは独立して維持します。Sitesソースはこのリポジトリの `sites/` で管理します。
- 仕様と移行範囲は [MIGRATION_MATRIX.md](docs/MIGRATION_MATRIX.md)。
- 元main CI run 53082189208 は lint/format/lockfile と最終ゲート失敗のため CI 全体FAIL。その他の各ジョブの成功を全体成功と扱いません。未マージPR #3はGAS同期設定、#6はdev lockfile変更のみ。取り込みなし。

## 構成
- web/: 既存の HTML/CSS/Vanilla JS UIを分離、同一オリジンの HTTP RPCへ置換。端末内QR解析。
- server/core.mjs: 元Core.jsをそのまま再利用（ESM exportのみ追加）。
- server/backend.mjs: 元公開RPCの業務処理・検証・JST、冪等性、時系列在庫、論理取消、原本、バックアップを移植。
- server/store.mjs: D1の所有者別追記Journal、原本、原本分割、revisionの原子的CAS。毎回最新状態で検証、保存失敗時は全体ロールバックまたは結果不明。
- server/worker.mjs: 許可された本人のみ全画面・全RPCへアクセス。
- drizzle/: 初期スキーマ。リクエスト時にDDLを実行しない。
- scripts/build-worker.mjs: 決定論的単一Worker ESMバンドル。ルートのlockに固定されたQR UMDとライセンスをハッシュ確認後に生成し、HTML/CSS/JSとともに限定経路で配信。
- tests/: 架空データのみ。元Core期待値、QR合成画像、ドメイン・DB・RPC・ブラウザ状態の検証。Node SQLiteはHosted D1と同じではありません。

## ビルドと開発
ルートの指定Node/npmを用います（Sites単体試験はNode 24以降のSQLiteを使用）。リポジトリのルートから以下を実行します。
```sh
npm ci
npm --prefix sites run build
npm --prefix sites run validate
npm --prefix sites test
```
ビルドはルートのlockとインストール済みZXingのバージョン・SRI・UMD/license SHA-256を照合し、生成物をGit管理外に出力します。画像フィクスチャは既存の `tests/fixtures/qr/` を共用します。新規のランタイム依存なし。
`scripts/dev.mjs` はローカルの模擬本人・ダミーSQLiteのみ。Hosted Workerに同梱しない。ループバック（127.0.0.1）にのみbindし、外部へ転送・公開しないでください。アクセスは `http://127.0.0.1:3000/` （既定の場合）、実データは絶対に使用しないでください。模擬認証の成功を本番認証の成功とみなさない。実行用配布物はdist/のWorker・manifest・migrationsだけです。通常ビルドのmanifestは明示的な架空ID `fixture-ci-no-deploy` に固定され、**デプロイ不可**です。

## 実際の利用画面・QR
元の「QRを撮る」「次を撮る」、撮影済み画像、複数画像、CSV、文字貼付、JAHIS911・Structured Appendの保持と確認・登録導線を維持。ライブカメラはブラウザが許可した場合のみ背面優先で起動し、1回の起動で複数QRを連続読み取りできます。同じQRは重複追加しません。手動停止して候補を確認・解析します。新しい候補・連番の進捗が60秒ない場合は自動停止し、読み取り済み候補を保持します。停止・画面遷移・非表示・認可拒否・カメラ終了時にはトラックを解放します。カメラ拒否/未対応時は画像を選択。画像はサーバーへ送らず、必要な解析済み文字列だけを本人確認後RPCで送信。Sites版のStructured Append（SA）は数字・英数字・バイト・漢字の混合モードと対応ECI（Shift_JIS・UTF-8・ASCII）を検証して結合します。未対応のモード・文字コード、明示されたShift_JISとUTF-8の混在、文字コード未指定でUTF-8とShift_JISの両方に復元できて結果が異なる場合、非バイトモードとの境界をまたぐ不完全な文字は拒否します。JAHIS 911はQR結合後にCSVとして別途検証します。パリティ衝突識別は保証できないため、同じ調剤の1組ずつ読み取り、原本を確認してください。合成QR試験と実端末・実薬局QRでの受入は別です。元仕様にない薬剤の完全削除・自由属性編集は追加していません。

## 認証・データ保護
Sites公開範囲はowner-only。WorkerではSitesが付与する認証済みユーザーID/emailを必須にし、実行時secret `ALLOWED_EMAILS` の完全一致で毎回再認可。不明、空、不正設定、未許可は拒否し、DBに到達しません。サービスアクセスtokenは本人認証の代用にしません。D1の全データは認証済みSite固有IDで区分。APIは同一origin POST/JSON、メソッドallowlist。レスポンスno-store、CSP、camera=self、マイク・位置等拒否、外部CDN/APIなし。エラー時にユーザーの生のQR・薬剤情報をログへ出力しない。アプリは医療データをlocalStorageへ保存しない（元の未確定操作ID/hashとテーマのみ）。実運用前にホスト側のデータ管理・利用条件、端末とバックアップの安全な管理を本人が確認してください。

## バックアップと将来のデータ移行
設定からJSONバックアップを作成し、**空の別台帳のみ**に復元（元形式schema1/2対応、原本SHA、分割、Journal順Core.validateEvent、数量・日時・紐付けを全検証し原子的に保存）。上限800万UTF16文字、2万イベント、1イベント45,000文字を維持。ただし大容量のHosted D1実性能・制約は別途検証が必要です。
実データ移行は今回対象外です。将来実施時は旧GASと原本をバックアップ・原本保全、実端末QA/アクセス制御を先に完了、既存Sitesのダミー台帳は破壊せず空の新しい台帳または新規Siteを準備、旧GASのJSONを信頼できる端末で保存、復元前後の行数・日時・残数・原本ハッシュを照合。旧GASは残す。個人情報が含まれるバックアップを公開GitHub等に置かない。

## ソース取得
ルートのソースとlock、`sites/` があれば同一バンドルを再現できます。公開Gitには実プロジェクトID、本人メール、認証情報、ダミーを含む台帳・バックアップ・個別実行ログを入れません。ルートの既存GAS公開ガードを変更しない構成です。

実サイトへのデプロイは、運用者が対象Siteとowner-onlyの公開範囲を明示確認し、Git管理外の `sites/.openai/hosting.local.json` を手動設定した場合のみ準備できます。キーは `d1`（値 `DB`）と `project_id`（当該Siteの実ID）の2つです。secret `ALLOWED_EMAILS` はSitesの実行時設定に別途保存し、このファイルには記載しません。ルートから `npm --prefix sites run build:deploy` で対象Site用のdistを生成、`npm --prefix sites run validate` で構文検証します。このコマンドはデプロイ操作自体を行いません。実際のdist、ローカルmanifestは公開リポジトリ・CIへ送信しないでください。通常ビルドし直すと架空IDに戻ります。元main SHAと仕様対応表を保持します。
