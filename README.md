# お薬手帳・服薬・残薬管理 GAS

本人専用の Google Apps Script Web アプリ。HTML/CSS/Vanilla JavaScript（V8）、Google スプレッドシート、Google Drive で動作する。患者管理・体調記録は対象外。外部 CDN、外部 QR API、AI、実行時 npm・ビルド処理は不要。

**リリース判定：NOT_READY**。ローカル検証は `docs/quality-results.json` を参照。QRライブラリは検証済み生成ソースに同梱する。実GAS、薬局QR、実端末性能、本人限定アクセスは別途確認する。既存のお薬手帳を置き換えず、架空データで検証する。

## 導入（個人の Google アカウント）

QR画像を取り込む場合は、下記「QR」で案内する、同一コミットの検証済み生成ソースを使用する。Gitの `src/QRDecoder.html` はプレースホルダーであり、QR画像を使う環境の `QRDecoder` に貼り付けない。

1. https://script.google.com/ で新規プロジェクトを作成し、初期 `コード.gs` を生成ソースの `src/Code.js` で置き換える。
2. スクリプトファイル `Core` を追加し、同じソースの `src/Core.js` を貼り付ける。GAS 上の拡張子は `.gs`。
3. HTML ファイル `Index`、`Styles`、`Client`、`QRDecoder`、`QRSupport` を追加し、同じソースの同名ファイルを貼り付ける。
4. プロジェクト設定でマニフェスト表示を有効にして、同じソースの `src/appsscript.json` を設定する（Asia/Tokyo）。
5. プロジェクト設定 → スクリプト プロパティに `ALLOWED_EMAILS` を追加し、自分のGoogleアカウントのメールアドレスを設定する。複数指定はカンマ区切り（例：`owner@example.com,allowed@example.com`）。未設定・空欄・不正な値は全員拒否。エディタで `setup()` を実行して権限を許可する。My Drive に専用フォルダ、台帳、原本フォルダが作成される。
6. ウェブアプリとしてデプロイ。実行ユーザーは自分、アクセスできるユーザーは **自分のみ**。匿名・全員公開にしない。
7. テスト用 URL を本人端末で開き、まず `tests/fixtures/sample.csv`（架空データ）を使用。`docs/TEST_PLAN.md` の受入試験を行う。本番はテストとは別の GAS プロジェクトを使用する。

## アクセス制御（必須設定）

`ALLOWED_EMAILS` はデプロイ前に設定する。既存環境も新バージョン反映前に設定すること。本人のみ公開（`USER_DEPLOYING / MYSELF`）は維持し、アプリ側でさらにGoogleが返す実際のアクセスユーザーのメールを照合する。全公開RPCで毎回再検証し、拒否時はHTML空白・RPCはnull。既存タブも拒否応答を受けた時点で画面を空白化し、再読込まで復帰しない。設定はサーバーでのみ読み取り、キャッシュせず、クライアントへ返さない。詳細・制約・実機試験は [アクセス制御設計](docs/ACCESS_CONTROL.md) を参照。

## 基本操作

- 取り込み：画像・CSV・文字列の追加 → 解析 → 本人のデータ、薬剤、指示、調剤日、実在庫と基準日時を確認 → 登録。登録後に対象薬剤の服薬予定へ直接移動できる。
- 今日：未記録の予定を優先。実服用日時・量・消費元を確認し、服用・見送り・飲み忘れを記録。頓服・予定外服薬も記録可能。
- 在庫：同一薬剤の合算残数、調剤ロット内訳、手動登録、服薬予定、実残数の棚卸し。入力補助の時刻は候補のみで、処方指示・数量は自分で確認する。
- 服薬履歴：実績・取消・棚卸しの履歴。後続棚卸しがある服薬の取消は在庫整合性のため拒否する。
- お薬手帳：調剤履歴、日付・薬剤等の検索、保存済み JAHIS CSV 出力。
- 設定：JSON バックアップ、空の別台帳への復元、未確定操作照会、読み取り状態の再構築、テーマ。

## 在庫の時系列と既存データ（重要）

初回登録の実在庫基準日時および最新棚卸しをロットごとに保持する。新規棚卸しは秒単位。基準より前の服用は、消費済み数量の二重減算防止のため拒否する。基準と同じ時刻の記録は棚卸し後に服用した場合のみ行う。過去服薬の履歴のみ記録する機能は追加していない。旧棚卸しの基準は操作日時の分単位から導出する。旧台帳の残数やイベントを自動修正しない。

更新前に **Drive の台帳と専用原本フォルダを直接コピー** して保全する。QR画像取り込みを使う場合は、プレースホルダーで上書きせず、検証済み生成ソースの同一版で全ファイルを置き換えて新しいデプロイを作成する。設定→台帳から読み取り状態を再構築し、実際に残薬を数えて確認する。旧キャッシュ／チェックポイントは自動的に無効化される。新しい棚卸しイベントを保存した後は旧版へ戻さない。

旧版で基準前の服薬を登録済みなど、最新ルールに適合しない歴史的イベントがある場合、既存台帳はそのまま表示されるが、JSON出力・復元は拒否される場合がある。これは安全側の制約で、棚卸しによる残数修正だけでは過去イベントの不整合は解消しない。元の台帳・原本を消さず、個別確認すること。自動修復・既存台帳の上書きは行わない。

## QR（未完成の必須品質ゲート）

JAHIS 911 分割復元・複数CSV・文字列は検証済み。ブラウザ標準 BarcodeDetector / 任意の jsQR は端末依存で、Structured Append のメタデータを確実に取得できない。連結 QR をこれらだけで取り込まない。採用候補は package.json / package-lock.json で固定する @zxing/library（純 JavaScript、UMD）。オフライン同梱アダプタ、連結の単一バイトモード検証・結合、欠損表示、競合・パリティチェック、UTF-8/Shift_JIS の合成 SA 画像テストを追加した。合成・固定フィクスチャの3ブラウザ試験はCIで実施する。実際の薬局QR・スマートフォンの撮影画像・実GASの動作は、使用する環境で別途確認する。ECI・混合モードの SA は未対応。パリティは8ビットのため異なる文書の混在を完全に識別できない。同じ調剤の連結1組ずつ読み取り、登録前に原本と照合する。

信頼できるネットワーク利用可能な開発 PC で `docs/RUNTIME_VERSIONS.md` に従って環境を準備し、次を実行する。

```sh
npm run setup
npm run install:browsers
npm run vendor:qr
npm run generate:qr
npm run test:all
```

配布物の取得元・ライセンス・SHA-256 を確認。`npm run vendor:qr` は `artifacts/gas-source/src/QRDecoder.html` にのみ格納し、ライセンスと UMD ハッシュを記録する。追跡対象の `src/` は変更しない。`npm run generate:qr` は SpecQR の単一バイトモードと連結ヘッダーで合成画像を `artifacts/qr-generated/` に生成する。既存9枚の独立した正本フィクスチャは保持し、新旧画像とも `npm run test:qr` で検証する。検証済み生成ソースだけを手動でGASに反映する。GitHub Actionsを使う場合は、反映予定の `main` コミットでCI全体が成功した実行の Artifacts から、`ci-passed-gas-source-<コミットSHA>` を取得する。対象の成果物がない、または期限切れなら、同じコミットで上記の手順をローカル実行・検証する。PR用の `qr-tested-source-*` は本番受入の証拠ではない。

撮影画像が開けない場合は、端末上でJPEGまたはPNGに書き出して選び直す（拡張子の変更だけでは変換されない）。画像が開いてもQRが検出されない場合は、コードの周囲の白い余白を残して切り出し、反射・ぼけを避ける。画像取込画面に「同梱ZXing」と表示されない場合は、生成ソースの `QRDecoder` と利用中のデプロイ版を確認する。

## 開発時テスト・品質判定

`.node-version` の固定版を使用する（詳細は `docs/RUNTIME_VERSIONS.md`）。Playwright JavaScript と管理ブラウザを用意する。Python、pip、仮想環境は不要。アプリ本体は Vanilla JavaScript のまま。

```sh
node tests/run-tests.js
```

終了コード：0＝全必須ゲート合格、1＝失敗あり、2＝未完了のゲートあり。スキップ・todo・空のテスト・必須IDの欠落を合格扱いしない。実環境証拠は `docs/acceptance-results.example.json` を基に `docs/acceptance-results.json` に記録する。`quality-results.json` の sourceHash と対象ソースの一致、検証日時、環境、証拠ファイルが必要。手動の合格記録は自己申告であり自動実行の証明ではない。

- `docs/DESIGN.md` / `IMPROVEMENTS.md`：仕様・変更点
- `docs/TEST_PLAN.md` / `QUALITY_CRITERIA.md`：検証手順・判定基準
- `docs/REVIEW.md`：今回のレビュー対応・未解決事項
- `docs/test-results.txt` / `browser-test-results.txt` / `quality-results.json`：実行結果
- `CHANGELOG.md`：変更履歴

医療情報を外部に送信せず、ログ・テストフィクスチャに実際の患者情報を入れない。バックアップには医療情報が含まれるので安全に保管する。処方指示や服用判断を行うアプリではない。

## 公開GitHubリポジトリ・並列CI

`docs/REPOSITORY.md` に移行、Codespaces、初回lockfile生成、Lint/Formatter、並列CI、QR同梱、公開時のデータ分離、受入試験の手順を記載。`AGENTS.md` はAI開発ルール。実データを公開せず、GASは引き続き本人限定。CI_READYとリリースREADYを区別する。

## 依存ライブラリの脆弱性自動更新

`docs/SECURITY_UPDATES.md` にDependabot、並列CI合格後の安全な自動マージ、有効化条件、停止方法、QR配布物の管理を記載。npmの安全な更新のみ自動マージ、メジャー更新・Actions変更・不明な条件は手動確認。実GitHubでの実行は未検証。

### 公開前・依存更新の注意

`npm run check:runtime` でNode.jsとnpmの両方の固定版を照合し、初回lockfile生成後に `npm run audit` を実行する。`npm run check:public` はステージ済み内容と未追跡候補（CIではHEAD）を検査する。公開前に実医療情報がないかを目視確認する。自動マージはreviewed advisoryの独立確認と全CIの成功を要求し、判定不能は保留する。mainの `ci-passed-gas-source-*` は配布候補であり、実GASの受入試験・手動デプロイが別途必要。
