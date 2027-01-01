# おくすり手帳 Sites 移行仕様・受入対応表

## 1. 移行元と検証境界

- 移行元: <https://github.com/sella-roum/okusuri-note> main、取得確定 commit `a3dc74260d3024a3a74fdc187ee4ea6f3f1d73bb`。原本 Git 作業ツリーは変更しない。GAS デプロイ・Drive/Sheets の医療記録を読み取り・変更・移行しない。本検証は架空情報のみ。
- 主要根拠: README、`docs/{DESIGN,IMPROVEMENTS,ACCESS_CONTROL,REVIEW,QUALITY_CRITERIA,TEST_PLAN,MIGRATION_VALIDATION,RUNTIME_VERSIONS,REPOSITORY,SECURITY_UPDATES}.md`、`src/{Core.js,Code.js,Client.html,Index.html,Styles.html,QRSupport.html,QRDecoder.html,appsscript.json}`、`tests/`、`.github/workflows/{ci.yml,security-automerge.yml}`。
- 実コードを優先: 一部の旧レビュー文書には「ZXing未取得」「SA画像未検証」「lockfile未生成」等の歴史的記載が残る。mainではlockfileと生成スクリプトが存在。提供元QRDecoder.htmlは**プレースホルダー**で、mainのQRブラウザCI3件は成功しているものの、総合CI不合格のため main の CI-passed 配布物を保証しない。実薬局QR・物理端末・実GAS/実Sites は別の受入。
- CI run [53082189208](https://github.com/sella-roum/okusuri-note/actions/runs/53082189208): main CI は failure。Critical-rule mutation, unit/mock integration/coverage, public-repo guard, Chromium/Firefox/WebKit browser, 3 QR decoder jobs, local performance, axe は success。Lint/Formatter/lockfile と CI quality gate は failure。未マージ [#3](https://github.com/sella-roum/okusuri-note/pull/3) は GAS同期用 .claspignore / example.clasp.json / appsscript.json / sync.bat、[#6](https://github.com/sella-roum/okusuri-note/pull/6) は minimatch 等の開発用 lockfile 差分。無条件取り込みしない。Issue の該当結果なし（取得時）。既知不具合はスマホQR取り込み失敗、原因未確定。GAS iframe / カメラアクセス制約は仮説であり、移行だけで解決を宣言しない。
- 独立補助検証（移行元をそのまま、ローカル Node 24.24.0/npm 11.21.3）: `node --test tests/core.test.js tests/qr-assembly.test.js tests/qr-fixture-input.test.js tests/server.test.js tests/access-control.test.js` **70/70 PASS、失敗/取消/skip/todo 0、exit 0**。これは最新 main のドメイン処理・模擬GAS・連結ロジックの基準であり、Sitesの検証ではない。指定 Node 26.15.0 と異なるため、元リポジトリ正式ゲートをこの補助試験で置換しない。実テスト結果は Sites 側の証跡で更新する。

## 2. 既存業務機能（F01〜F13の拡張）

以下は**要求・受入対応**を定義する。移行済み・PASSは実装および実行証拠と照らして別に記録する。

| ID | 既存仕様とコード根拠 | Sites 移行方法・保持すべき受入 |
|---|---|---|
| F01 QR/画像 | `Client.html: decodeFile/zxingRead/getDetector/importPage`。15MB/枚・最大3000万画素、画像は端末内処理／複数ファイル・多重QR探索・回転・縦横分割。カメラ撮影 input capture=environment、次を撮る。 | 同梱ZXing UMD + 元QRSupport/画像処理を再利用、外部CDN・QR APIなし。画像とCSVの分離・端末内デコード・候補数、エラー、画像選択・撮影キャンセル・フォーカス復帰。getUserMedia（明示許可、背面カメラ優先、1回の起動中に複数QRを連続取り込み、重複追加なし、手動停止→候補確認・解析、60秒新進捗なしで自動停止・候補保持、画面遷移／非表示／認可拒否／カメラ終了でtrack解放）。端末カメラ画像入力代替は保持。 |
| F02 CSV/文字列 | `decodeFile/qrText/Core.csv/assemble`。厳格UTF-8+BOM、失敗時Shift_JIS；複数ファイル、貼り付け；最大20万文字/データ、100件/バッチ。 | 同仕様、異常・文字化け・NUL・不正引用符・空入力・過大入力を拒否。QR画像同様の候補状態、個別除外・一括全クリア確認。 |
| F03 JAHIS 911 | `Core.assemble`。14桁固有ID、2〜999分割、連番1〜総数、順不同・重複除外、一致不可の同連番や総数競合は拒否、欠損は保留。独立グループと混在時も部分確定可。 | 元Coreをそのまま再利用。読み取り済み件数・欠損連番・グループ、不正の表示。未完成グループはコミット不可。 |
| F03b Structured Append | `QRSupport.part/createCollector`、`Client.zxingRead`。ZXingのSAメタデータ、パリティ・順番・Byte modeの純粋なバイト結合、UTF-8/Shift_JIS復元。候補外しで完了グループを除外、途中状態リセット機能。 | Sites版では数字・英数字・バイト・漢字の複数モード、ECI 20 (Shift_JIS)・26 (UTF-8)・27/170 (ASCII、7bit) を検証して結合。明示Shift_JIS・UTF-8の同一組内混在は拒否。文字コード未指定のバイト列はUTF-8/Shift_JISを厳格復元し、両方成立して異なる結果なら拒否。非バイトモードとの境界をまたぐ不完全なコードポイントも拒否。未知・非対応形式は拒否し、JAHIS 911は別段階で検証。別文書の8bit parity衝突を完全識別できないため一組ずつ。非SA検出器のみではSAを完全検証したとみなさない。合成画像のバイト/分割試験と実薬局QR・端末は区別。 |
| F04 解析 | `Core.parse/units/date/jahisDate/timestamp/suggest/csv/encode`。JAHISTC01〜08、出力区分1、5調剤日/11薬局/51医療機関/55医師/201薬剤/301用法、同処方・RP整合。元号と西暦、固定小数点整数5桁。 | Coreを変えず純粋domainロジックとして使用。認可後サーバで同様に再解析、不正ヘッダ/日付/数量/RP/剤形等を拒否または数量未提示。旧版すべての形式互換・元号境界すべて未検証。 |
| F05 取込確認・登録 | `Code.previewImport/prepare_/mutate(import)/validateOriginal_`。解析分離・不正グループだけエラー。各調剤1完全文書の登録、本人・数量・基準日時確認、数量入力時確認解除。SHA-256の復元済正規化原本、dup防止、原本再検証、ロット・用法と原本保全。 | D1へのイベント＋原本同一トランザクション。サーバで完全文書再解析、プレビューhash一致、登録済み拒否、実在庫は本人入力。入力全体の業務検証が通るまでイベント保存禁止。原本画像は保存しない。 |
| F06 お薬手帳・検索 | `Client.bookPage`, `Code.getBook/getOriginal`。調剤単位、薬剤・薬局・医療機関・日付検索、検索条件保持・遅延取得・50件ページ切替、手動登録も表示。復元済CSV出力（UTF-8）。 | 既存表示/絞込/ページング・原本hash/再構成検証、認可を維持。完全JAHISエクスポート・元バイト列保証はない（復元正規化CSV）。 |
| F07 手動登録 | `Client.manual`, `Code.mutate(manual)`。名称・規格/単位/日付/実在庫/基準日時/用法/購入先必須と任意項目。 | 同じ入力・日時/数量検証、固定小数点整数化、保存の操作ID冪等性。自由な薬剤レコード編集・物理削除は元機能にない。 |
| F08 予定 | `Client.scheduleEdit`, `Core.schedule/command(schedule)`。毎日または予定なし/頓服/休薬、開始・終了日、1日最大12時刻、数量/ラベル、予定重複は停止確認、現在の予定を未来開始で誤停止しない。原本指示の自動予定化なし。 | 予定追加・変更・削除（時刻行と予定停止）、重複する同一薬剤の別ロット予定停止、明示確認。数量の自動確定・医療判断なし。 |
| F09 今日・服用実績 | `Client.todayPage/takeDialog`, `Core.command(take)`。当日未記録優先・進捗、服用/見送り/飲み忘れ、実日時・数量・消費ロット選択、頓服/予定外、一括服用・複数同一薬ロット配分。 | 当日・日本時間、同一薬剤/日/時刻の重複記録拒否、在庫超過や未来拒否、配分合計一致・在庫非負。未記録を飲み忘れと自動解釈なし、見送り忘れは残数消費無し。 |
| F10 在庫 | `Client.stockPage/medicationGroups/lowStock`, `Core.state/medicationKey`。NFKCコード種別・コード・名称・単位の一致、合算残量・明示ロット内訳、残日数/3日以下警告・期間終了を考慮、非activeゼロ隠し、実消費でのみ減算。 | 表示、検索、服用予定/棚卸しへの操作、今の計算と条件を維持。自動薬剤振替、FIFO、単位換算なし。 |
| F11 訂正・取消 | `Client.historyPage`, `Core.command(undo/cancelImport)`。記録全体/薬剤単位の取消→必要なら再登録。残量復元・予定ID解除、二重取消拒否、後続棚卸し後の古い取消拒否。調剤取込取消は使用/調整/有効予定なしのみ、原本/台帳保持・再取込可。 | append-onlyの論理取消・再登録を保持。物理消去、任意日時の直接上書き、任意薬剤属性の更新・削除は**既存機能ではなく対象外**。原本の不変性。 |
| F12 棚卸し | `Client.stockPage`, `Core.command(adjust)`, `Code.mutate`。実残数+理由、差分記録、最新基準日時秒単位、同時操作のexpectedRevision（元空revision 1）厳密一致。 | stale revision拒否、基準より前の消費は全体拒否、同時刻・後は許容、見送り等は消費なし、同一ID成功済み再試行を先に判定。 |
| F13 バックアップ/更新 | `Client.settingsPage`, `Code.exportBackup/restoreBackup/validateBackup_/rebuildData`。schema 2/正常1、台帳全イベント・原本、8,000,000 UTF-16文字/20,000イベント/45,000文字イベント、完全なプレフライト、空のみ復元、原本ID再マップ、未確定操作照会/解除、明示確認、読み取りモデル再構築・テーマ。 | D1でも同じJSON互換と検証。復元がatomicで空だけ、上限・SQLite/D1実制約を明示、黙って切り捨てない。保存失敗時不整合なし。GAS→Sites実データ移行は今回しない。将来は元GAS自己バックアップを空Sitesへ、実機/認可/証拠の確認後に別承認。 |
| F14 初回/通信/UI | `Client.initialize/refresh/render/run/mutate/recover`。空状態の取込/手動登録導線、5タブ（今日/お薬手帳/在庫/服薬履歴/設定）、ナビ/横はみ出し、入力フォーム、ダイアログ、focus、ダーク/light、同時/未確定操作制御、初期取得失敗時再試行。 | Vanilla JS/CSSを再利用し、google.script.runを同origin RPCに置換。通信不明と確定拒否の区分、保存後応答消失で同操作ID/hash照会、過去応答遮断、未確定IDのみlocalStorage（医療本文・QR・画像は保存しない）。403/null認可拒否時は画面・状態消去、再読込まで新RPCなし。 |
| F15 履歴 | `Code.getHistory`, `Client.historyPage`。服用/見送り/忘れ/取消/棚卸し、日付検索、50件単位・総数、JST表示。 | API応答のデータ最小化、日付検査・安定ページング、残数整合性。 |

## 3. サーバー/保存/セキュリティの変換

| GASコード/機能 | 移行先の要求 |
|---|---|
| `doGet` / include / HtmlService/Index.html | HTTPS Worker+静的同origin assets、テンプレート置換、CSPの確認、モバイルviewport。 |
| `google.script.run` | 同origin POST RPC（明示 allowlist：getData, operationStatus, getBook, getHistory, previewImport, mutate, getOriginal, exportBackup, restoreBackup, rebuildData）。任意関数名・constructor/プロトタイプ等は拒否。 |
| `Session` + `PropertiesService.ALLOWED_EMAILS` | Sites owner-private（アクセス政策の所有者1人、外部0、グループ0）+ 信頼されるプラットフォーム由来の visitor ID/emailをサーバ側の許可リストと照合。欠落、不正設定、ユーザー不一致、サービスバイパス（訪問者主体なし）を拒否。秘密は環境変数に保管。クライアント自己申告のemail/IDは信用しない。各APIごとに認可し、D1もownerをキーにスコープ。 |
| `setup()` / Sheet/Drive ID | 新規Site D1 binding と schema migrations に置換。初回アクセスでDDLや既存GAS変更を実行しない。実データの初期投入無し。 |
| `Journal` + Drive originals | D1上のユーザー分離された順序付きイベント正本と原本。id/at/type/requestHash/payloadJson、原本hash/source/parts/参照。数量は×100000。JSONをDBバインドして式実行なし、業務イベントは変更・削除しない。 |
| `LockService` / flush | D1 atomic transaction/CAS revision/一意性、競合時の再検証、発生し得る応答消失の照会、別端末の同時保存の受入。 |
| Sheets/Drive 両方の書込部分障害 | D1で台帳と原本を同一のatomic commitに置換。元の孤立ファイル対策に対応する失敗時の非変更・再試行を検証。 |
| `CacheService`/checkpoint | 元のGAS固有read cacheを独立Sitesに持ち込む必要はない。読み取りモデルは正本から再生、正本不変、容量/性能の実測または未検証明記。GASにしかないwarm cache等をPASS扱いしない。 |
| `Utilities.formatDate`/hash | UTC保存 ISO、JSTの日付・表示／元と同じSHA256入力正規化。日付境界検査。 |
| `PropertiesService`/ログ | 変数名だけ共有、秘密値・薬剤/服用履歴・QR原文・画像をログ、Git、診断証拠に出さない。 |
| `appsscript.json` | GASの MYSELF/USER_DEPLOYING/TZは元のまま。Sitesのowner-only政策、サーバ認可、D1 owner分離、日本時間を独立に確保。 |

### 意図的な非対象
患者管理・体調記録・診断、飲み合わせ判定・処方量や医療指示の推奨変更、自動FIFO・予定自動生成、物理削除、既存台帳上書き復元、周期/段階的予定、通知・PDF・期限管理・QR再生成、GASの書き換え/配布/PR。元のJAHIS/QR画像/SAの限定互換性を広げたと主張しない。薬剤編集・削除に見える要求は元仕様の論理取消／予定や実在庫の訂正として実装範囲を説明。不明な履歴・旧データへの自動推測補正は不可。

## 4. 受入ゲートと回帰テスト対応

| ゲート | 元テスト・期待値（実装に合わせて移植し、期待値は弱めない） | Sites追加検証 |
|---|---|---|
| Pure Core | `tests/core.test.js`（CSV/日付/JAHIS/911/数量/予定/在庫/取消/多ロット） | Core同一性、全元テストを実移植先で実行。文字コードはブラウザ/TextDecoder側。 |
| QR / SA | `qr-assembly.test.js`, `qr-fixture-input.test.js`, `browser-scenarios.js` (qr/structuredAppend/qrImport)、正本9画像＋SpecQR生成画像 | 同梱ZXingのversion/SHA・ライセンス、通常/回転/多重QR/UTF-8/Shift_JIS/SA元バイト一致、reverse/重複/不正/欠損/競合/parity、画像から確定/在庫/重複拒否。対応混合モード・ECIは復元、未知・非対応・曖昧な文字コード・非バイト境界の不完全文字は拒否。 |
| INV-01〜11＋05A | `core.test.js`, `server.test.js` （過剰消費、重複slot、複数ロット、undo、冪等、最新基準、復元原本不変、不正復元、キャッシュ不整合、原本破損、照会hash、stale revision） | 実Backend＋D1（または模擬D1は明確に区別）、同一操作ID同payload/異payload、複数同時操作、同時棚卸し、復元後残量/予定/原本一致、座標不明なら登録不可。旧GASのcache実装に特化した期待値は該当なしに置換理由を記録。 |
| FAULT-01〜03 | Drive作成・Sheet書込・flush曖昧・checkpoint失敗・restore途中障害 | D1 atomic failure、CAS競合、応答失敗時同ID再試行、復元途中失敗は全ロールバック、古いrevision期待値拒否。 |
| ACCESS-01〜05 | 全公開入口拒否→保護対象に非到達、正規化・失効、主体/設定取得失敗、認可拒否の副作用なし、許可リスト不正 | 未認証/他ユーザー/欠落header/direct API、サービスバイパス、偽装headerの扱い、Origin/CSRF・未知method、ダミーデータ入り台帳の認可拒否で非変更、認可拒否遅延応答・再読込・照会復旧。プラットフォームのowner政策も別途確認。 |
| Mutation | `mutation-check.js`: 主要4業務変異（ゼロ服用/未来設定/基準日時/未来slot）＋認可・セキュリティ関連変異、`quality-gates.js` | 重要検証の削除に失敗検出。GAS/CI固有変異とSitesの認可・D1書込原子性の変異を区別する。 |
| UI Browser | `browser.spec.js` の16基本ケース/各ブラウザ、320/390/768/1280×2theme、更新focus、実Core/Codeフロー、回復、競合 | 同じユーザー導線で実Sites HTTP RPC＋実移植Backend/D1経路。画像アップロードの所有・カメラ模擬操作許可/拒否/失敗/停止/再開/ページ移動/非表示/重複。Chrome/Firefox/WebKitエンジンと物理Android/iOS区別。 |
| a11y / 性能 | axe light/dark、描画200ロット20薬剤と履歴50件、7回中央値100ms以内；コントラスト3:1、横はみ出しなし | スマホ縦横（320px狭幅含む）、タップ可能なUI、フォーカス・読み取りステータス、アクセシビリティ。実通信のp95保存2s起動3sは物理端末・実運用データ相当の架空台帳で別測定（未測定を合格にしない）。 |
| 出版/依存/ソース | `tests/public-policy.test.js`, `security-policy.test.js`, `runtime-policy.test.js`, `ci-gates.test.js`、lockfile | 公開GAS/GitHub変更しない。Sites source/worker bundleに秘密や実データ、不必要な外部通信/システムtokenなし。新サイトの公開政策確認とエクスポート可能性、実装commitと検証hashを保存。依存は正本バージョンの取得を検証。 |

### 実環境でのみ確定する受入（架空データ限定）
1. 本人のAndroid Chrome/iOS SafariをHTTPSで**トップレベル**開く。埋込表示の場合だけの挙動と区別。ブラウザ権限/OS設定のカメラ許可・拒否・取り消し、端末カメラの切替、背景化/画面切替/中断で消灯を確認。mock/captured画像で合格しても物理端末取得は未検証。
2. QRはテストフィクスチャ/独立ダミー印刷画像（正規/逆順SA・911・重複/欠損/不正）で、原本の文書・薬剤・日付・用法・数量と一致。次のQR・キャンセル・保存後初期化。失敗時は画像選択/CSVにフォールバック。実薬局QRは今回、この受入が済むまで使用せず別途確認。
3. 2タブ・2端末の同一ユーザーで書込の同時性、再読込/ブラウザ閉じて復帰、通信失敗・リトライ。架空の残数/服用を明示確認。owner-private と別未許可アカウントによるアクセス検証を分ける。
4. ダミーJSONのexport/空台帳へのrestore、復元一致・上書き拒否・不正原本/数量の拒否。検証用の本番台帳と本番実データを分離。実データを使わず、実データ移行は別承認。
5. iOS Safari/Android Chrome/PC Chromeで表示幅、入力、アクセシビリティ、実端末性能。結果は PASS/FAIL/BLOCKED/NOT_RUN/PARTIAL を分け、UI模擬は実機でない。公開URLが正常表示しただけでREADYとしない。

## 5. テスト移植の具体案

- Core の `require('../src/Core')` を移植先 ESM import に変更する以外、固定のassertとfixtureを維持する。移植先で独立計算の固定シード120操作を再実行。
- browser-common/browser-backend のGAS wrapper組み立てを Sites の同一bundle/実RPCに置換（元シナリオの期待値・test titleを保持、元GAS固有の通信スクリプトだけ置換）。元の browser.spec 66想定の未実施を既存CIの成功で代用しない。
- 原本と台帳を分けたため生じる障害を D1 原子性・CASで再設計した場合、FAULT-01〜03 の「拒否時正本を変更しない」「応答消失から再試行しても1件」「復元失敗は全-or-nothing」という業務期待値は保持する。
- 元の実GAS受入A01〜A24は、A01初期化=Sites D1 migration/空rev1確立（GAS setupではない）、A02 owner政策+RPC認可、A15同時保存、A20/21 atomic原本台帳、A24認可解除をSitesの同等者へ対応。残りのユーザー操作・期待結果は変更しない。アクセス制御は平台policyとアプリの両方を検証。
- 旧仕様でのみ利用していたHTML Serviceのiframe・SpreadsheetApp等を使用していないこと、非機密のクライアント設定以外をlocalStorageに保存しないことを静的/動的に確認。元の承認済みクライアント保護（accessDenied時未確定操作 ID/hash を残す、非空遅延応答無視、再読込まで再通信なし）を維持。

## 6. 検証ステータスの取り扱い
本書は移行元確認と移行受入条件を記録する。Sitesの実装・デプロイ・テスト成果は統合担当の実行ログ・移行最終レポートに別記し、成功・失敗・未実施が分かる形にする。元リポジトリCIの部分成功または本書の70件補助検証を、移行後Sitesや物理端末の合格と扱わない。
