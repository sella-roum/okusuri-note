# 依存関係の脆弱性自動更新・自動マージ

## 目的・範囲

Dependabot Security Updates が公開アドバイザリに基づいて修正PRを作成し、既存の並列CIがすべて合格した場合に限り安全な依存関係変更をsquash mergeする。npm・GitHub Actionsにsecurity-only設定を適用（通常version PRの上限0）。npmのlockfileに記録された間接依存を含む。OS・ブラウザバイナリなどすべての脆弱性修正を保証しない。Node.js本体は自動マージ対象外とし、公式セキュリティ告知に基づく手動PRでのみ変更する（サポート終了時の移行は別途承認）。詳細は RUNTIME_VERSIONS.md。メジャー、0.xのマイナー、ダウングレード、曖昧なバージョン、Actionsワークフロー変更、新規直接依存、コード変更は手動レビュー。lockfileの間接依存追加・削除、移動、同一版のメタデータ変更は手動レビュー。変更された全パッケージについてGitHub Global Security Advisoriesのreviewed・npm・affects=package@versionの照会により、旧版が脆弱、新版が未該当かつ明示されたfirst_patched_versionであることを要求する。PR本文やラベルだけを証拠にしない。取得先は該当パッケージ・版のnpm公式tarball URL、integrityはSHA-512 SRIを要求。全件確認できなければ保留（正常な修正に伴う別依存の更新やfirst_patched_versionより後の版も保留）。公開アドバイザリ照会であってリポジトリ固有のDependabotアラートIDとの対応付けは行わない。通常更新の既存PRがあるリポジトリで有効化する場合は先に手動処理する。

## GitHub側の初回設定（所有者が実施）

1. 初回の移行作業を終え、package-lock.jsonをコミット、Lint/Formatterを実行、全CIを合格させる。GitHub Actionsから本番へデプロイしない。
2. Settings → Security/Advanced Security（UI名称は変わり得る）で Dependency graph、Dependabot alerts、Dependabot security updates を有効にする。`.github/dependabot.yml` の通常更新停止を確認する。
3. Settings → Rules → Rulesets → New branch ruleset。mainを対象、Enforcement status Active、Require a pull request before merging、Require status checks to pass、`CI quality gate`（source: GitHub Actions）、Require branches to be up to date before merging を設定。既存の保護は弱めない。自動マージ対象に人間の承認を必須とする規則があるなら自動処理は保留される。個人repoで承認0件の運用を選ぶ場合に限り無人マージ可能。Bypass listに自動化botを追加しない。Force pushと削除を禁止することを推奨。
4. Settings → General → Pull Requests で Allow squash merging を有効。GitHubの「Allow auto-merge」オプションはこの実装では不要（CI完了後にREST mergeを直接呼ぶ）。
5. Settings → Secrets and variables → Actions → Variables に `SECURITY_AUTOMERGE` = `true` を登録。未設定・falseなら自動マージジョブを実行しない。PAT、Google credentials、追加のsecretsは不要。Actions設定や組織ポリシーでGITHUB_TOKENの書き込みが禁止される場合は保留。保護を迂回しない。
6. 最初の本物のDependabot脆弱性PRで、CI全ジョブ合格、ポリシーログ、マージ結果、依存更新を確認する。FAIL/不明/保留は手動レビュー。試験のために既知の脆弱版をmainへ導入しない。

## 安全な実行構成

CI (`pull_request`) はread-only、secretsなし。`Security dependency merge` はCIのworkflow_run(completed)でのみ起動し、成功・Dependabot actor・変数trueが前提。信頼済みdefault branchのソースだけcheckout、PRのコード・artifact・cacheは実行/読み込みしない。GitHub APIのJSONと依存マニフェストをデータとして検査する。最小限のcontents/pull-requests writeとactions write（CI dispatchを含む）を使用。`pull_request_target`、PAT、強制マージ、保護ルールのバイパス、自動approveは使用しない。PRとCIのhead SHA一致、最新run/attempt、13ジョブのすべてsuccess、変更ファイルの許可リスト、署名、バージョン、最新mainとの一致、Activeな厳格rulesetを確認する。REST mergeにhead SHAを渡し競合を拒否。判定できないケースはMANUAL_REVIEW、API障害はジョブ失敗として残す。Job SummaryにMERGED/HOLD/ERRORと理由を記録する。複数PRが競合した場合はDependabotの再baseと新しいCIを待つ（自動強制rebaseしない）。停止は変数をfalseにする。停止前から実行中のジョブは別途Cancelする。

GitHub標準のGITHUB_TOKENによるマージは通常pushトリガーを再起動しないため、マージ成功後にmainのCIをworkflow_dispatchで明示起動する。dispatch失敗はマージ済みの状態をJob Summaryに残しジョブ失敗にする（ロールバックしない）。所有者がmainのCIを手動起動する。複数PRの競合は厳格なrulesetで拒否し、再検証後のPRを対象とする。

## ZXingの更新反映

package.json・package-lock.jsonが依存の正本。3ブラウザのQRジョブで新旧合成画像を検証し、各エンジンの `qr-tested-source-<engine>-<SHA>` は中間成果物とする。mainの全12並列ジョブが合格した場合、集約ゲートが同一runのChromium成果物を取得し `ci-passed-gas-source-<SHA>` を発行する。実GASにはこの配布候補を手動で反映し、受入試験を別途実施する。追跡対象のQRDecoder.htmlはプレースホルダーのまま、実バンドルは artifacts/gas-source/ に分離する。CIから本番へは一切自動デプロイしない。artifact保存期間は7日。

## 検証と制約

`npm run test:security-policy` は外部通信不要。模擬APIで正しいマージと拒否パターンを確認し、CIのpublic-safetyにも組み込む。`npm run test:all` にも追加。実際のGitHub API・Dependabot・ruleset・実PRでの動作は初回移行後に確認が必要。ネットワーク制約によりlockfile生成、実依存の取得、Lint/Formatter、QR、axe、実CIは未完了。CIが全合格しない限り自動マージは動かない。自動更新は脆弱性ゼロや供給網攻撃の完全検知を保証しない。

公式資料:
- https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/configure-security-updates
- https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows
- https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets

- https://docs.github.com/en/rest/security-advisories/global-advisories
- https://docs.github.com/en/actions/concepts/security/github_token

`npm audit --json` は全依存を対象とし、脆弱性残存・通信失敗でもCIが失敗する。複数の未修正脆弱性が別々のPRに残る場合、各PRが保留されることがある。その場合は手動でまとめて修正し全CIを通す。自動で監査を無効化しない。
