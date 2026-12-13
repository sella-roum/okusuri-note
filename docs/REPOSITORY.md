# 公開リポジトリ・開発環境への移行

## 公開境界

ソース、仕様、合成データ・テスト、CI設定のみ公開する。実患者・処方・服薬・残数データ、Google認証情報、GAS URL/ID、バックアップ、実環境の検証証拠はリポジトリ外で管理する。`.gitignore` は事故軽減であり、既に追跡されたファイルや任意の個人情報を完全に防げない。`npm run check:public` と目視確認を行う。`src/appsscript.json` は MYSELF のまま。CIはread-only token、GitHub標準ランナー、push(main)/pull_request/manual、`pull_request_target` なし、GAS secretsなし。脆弱性自動マージだけ別の信頼済みworkflow_runで最小書き込み権限を使う（SECURITY_UPDATES.md参照）。外部PRはGitHub側の承認ポリシーを利用する。プロジェクトのライセンスは所有者が選択するまで未設定（Publicは自動的なオープンソース許諾ではない）。ZXing同梱時は上流ライセンスを保持する。

## 初回セットアップ（固定版）

`docs/RUNTIME_VERSIONS.md` に従って `.node-version` の完全版番号を有効化する。

```bash
npm run check:runtime
npm run setup
npm run install:browsers
npm run format
npm run lint
npm run format:check
npm test
npm run test:mutation
npm run vendor:qr
npm run generate:qr
npm run test:qr
npm run test:browser -- chromium
npm run test:browser -- firefox
npm run test:browser -- webkit
npm run test:performance
npm run test:a11y
npm run test:security-policy
npm run check:public
```

現行のリポジトリでは `package-lock.json` を追跡済み。固定版のNode.jsとnpmで `npm run setup` を実行すると、lockfileに沿って `npm ci` が実行される。既存のcheckoutではlockfileを作り直さない。移行時の旧ZIPなどlockfileのないソースから新規に構築するときだけ、`npm run setup` がlockfileを生成する。CIは未コミットlockfileを拒否し、Lint/Formatterに違反があれば失敗する。他ジョブは初回から独立して実行する。npmの直接・間接依存を固定し、通常の更新を禁止する。ランナーOS更新までは固定していない。Codespacesの初期化はdevcontainerに定義済み。Pythonは不要。ローカルChromiumがない場合はPlaywrightの管理ブラウザを使用。

### 初回公開用の旧移行手順

以下はまだリポジトリが存在しない旧移行時だけの手順。現行のcheckoutでは実行しない。

```bash
git init -b main
git add .
git diff --cached --stat
git diff --cached --name-only
npm run check:public
# 目視で全追加ファイルに実データ・認証情報がないことを確認する
git commit -m "Initial public repository and CI"
gh repo create okusuri-gas --public --source=. --remote=origin --push
```

`gh`未認証の場合は `gh auth login` を先に実施する（資格情報は公開しない）。既存の同名リポジトリがある場合は上書きせず確認。初回push前にlockfileと整形を済ませるのが推奨。先に空のPublic repoを作成してCodespacesで初期化してもよい。GASはデプロイしない。`clasp` を使う場合は個人PCまたは隔離されたテスト環境で `npx @google/clasp ...` を使用し、版を確認してから導入する。`.clasp.json`/`.clasprc.json` はコミット禁止。`rootDir: src` の設定で実際のpush対象を確認（`.claspignore` はルート用テンプレート、clasp版により確認が必要）。本番pushは別承認。

## CIジョブ（並列）

| Job | 内容 |
|---|---|
| style | ESLint・Prettier check・追跡済みlockfileの確認 |
| unit | Node標準テスト、TAP件数・必須ID、カバレッジ |
| mutation | 重要ルールの対象変異検出 |
| browser | Chromium/Firefox/WebKit matrix。全エンジンで11ケース（FirefoxではisMobileを無効化）。JSONの実行件数・失敗・skipを照合 |
| qr | npm固定版ZXing同梱、実合成画像・SA。欠落時は失敗、正常時のみデコーダ成果物を公開 |
| performance | 在庫200ロットと履歴50件の描画。実GAS通信は別 |
| accessibility | axe-core、ライト/ダークのホーム・服薬ダイアログ・在庫。WCAG全体への適合宣言ではない |
| public-safety | 禁止パス・既知秘密鍵パターン・GAS本人限定マニフェスト |
| quality-gate | 先行すべて成功のみCI_READY。失敗/取消/スキップは不合格 |

Actions設定で標準hosted runnersを使用。`CI quality gate` を main の必須ステータスチェックに設定（初回実行後に選択）。自動マージを使う場合はActiveなbranch rulesetで厳格な最新mainの検証を必須とする。詳細は `docs/SECURITY_UPDATES.md`。並列はGitHubの同時実行制限内。古い同一PR実行はキャンセル。PRごとにコードレビューと品質ゲート確認、CIからGASはデプロイしない。

ESLintは実行時の未定義名・構文・明白な不具合を優先。GASグローバルとブラウザグローバルを分離。PrettierはJS/埋め込みJS・CSS・設定に適用。GASテンプレートIndexと第三者QRDecoderの中身、Markdown、フィクスチャは整形対象外（既存の置換文字列と正本のバイト列を壊さないため）。

## 変更時とリリース候補の確認

1. 追跡済みlockfileを使い、Formatter、Lint、CIの結果を確認する。
2. QRジョブが実際のZXingで成功するか確認する。失敗時は実画像・アダプタ・文字コード・連結を調査。テストを弱めない。特にShift_JIS途中分割、SAの生バイト取得を確認。混合モード/ECIは未対応。
3. mainの全CI合格後の成果物 `ci-passed-gas-source-*` を確認し、必要なら `npm run vendor:qr` で同じバンドルを生成する。生成したQRDecoder.html・ライセンス・ハッシュは artifacts/gas-source/ に分離し、Gitにはプレースホルダーとlockfileだけをコミットする。全CI合格を別途確認する。CIが生成しただけでは既存GASへ反映済みではない。
4. Firefox/WebKitとaxeの初回実行結果に基づき不具合修正。iPhone実機代替とはみなさない。
5. 別のテストGASで本人限定アクセス、保存・復元・実通信性能を確認。薬局QRと実端末はローカルで確認。実環境の証拠は公開しない。

## ローカルとCI判定

`npm run test:all` は既存の統合ランナー。終了2は未完了、1は失敗、0は全必須ゲート合格。公開CIの `CI_READY` とは別の判定。手動受入の証拠は `docs/acceptance-results.json` と `docs/acceptance-evidence/`（gitignore）に保存。ソースhash一致を確認する。QRのCI artifactは合成画像検証だけを保証する。アプリ全体がリリース可であること、実薬局QR互換性を保証しない。

コミット前の `npm run check:public` はGit Indexと未追跡候補、CIはHEADを検査する。既知パターンのみの簡易検査であるため、初回公開前の医療情報・履歴・ライセンスの目視確認とGitHub Secret scanning / Push protectionも必要。
