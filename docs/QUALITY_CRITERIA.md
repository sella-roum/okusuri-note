# 品質判定基準

対象は本人専用の服薬・残薬・お薬手帳。PASS は明記した検証環境とケースの合格であり、未検証範囲を保証しない。テスト件数・カバレッジは診断指標であって本番判定の代替ではない。

| ゲート | 合格基準 | 証拠 |
|---|---|---|
| 構文・既存回帰 | 全テスト合格、失敗・スキップなし | test-results.txt |
| データ整合性（ローカル） | 在庫非負、数量内訳一致、原本不変、取消、冪等性、復元往復、不正復元拒否、拒否時の台帳・原本非変更 | core.test.js / server.test.js |
| 重要ルール検出力 | 対象の4変異をそれぞれ想定テストが検出 | mutation-check.js |
| ブラウザ | UIモックに加え本物のCore/Code+GASダブルで複数薬剤、複数ロット、応答消失、再試行、入力状態を検証 | browser-test-results.txt |
| レスポンシブ | 320/390/768/1280px×2テーマ、横はみ出しなし、入力境界コントラスト3:1以上 | browser-scenarios.js (responsive) |
| ローカル性能 | 在庫200ロット20薬剤、履歴50件、描画+強制レイアウト中央値100ms以内（初回除外7回、最大値も記録） | browser-scenarios.js (benchmark) |
| QR画像 | UTF-8、Shift_JIS、回転、複数QR画像の全文字列が期待値と一致 | browser-scenarios.js (qr) |
| QR連結 | Structured Appendの連番・総数・同一グループ・欠損・競合・日本語デコードを実画像で確認 | 実画像検証未完了。browser-scenarios.js (structuredAppend)、単一バイトモードのみ |
| 実GAS | TEST_PLANの実機受入試験、保存・復旧・同時操作 | 未実施 |
| 本人限定アクセス | 本人以外でアクセス拒否、専用Drive共有なし | 未実施 |
| 実QR | 本人端末で薬局原本と薬剤・数量・用法・日付が一致 | 未実施 |
| 実性能 | 目標：通常保存p95 2秒以内、初回起動p95 3秒以内。実端末・実通信で測定。達しない場合は原因・許容性を再評価 | 未実施 |

`PASS`=該当試験合格、`FAIL`=失敗、`BLOCKED`=必要な実装/環境がない、`NOT_RUN`=未実施、`PARTIAL`=一部しか検証できない（報告用）。`quality-results.json` はローカル実行の結果を生成する。実環境を自動でPASSにしない。全必須ゲート合格の記録が揃うまで `NOT_READY`。終了コード 1 は失敗、2 は未解決/未実施のゲートあり、0 は全合格。現行ランナーは実GASを操作しない。実機証拠を別途記録して判定に取り込めるが、未完了の間は終了コード2が正常な扱いである。

実機性能計測では架空データのみ使用し、各操作20回以上を目安に、開始・保存完了の端末経過時間、データ件数、端末/ブラウザ、通信、初回/ウォーム条件、中央値・p95・最大値を記録する。ローカルDOM計測と混同しない。性能最適化は実GASでボトルネックが確認された場合のみ追加する。

## 証拠の扱い

Node TAP の tests/pass/fail/cancelled/skipped/todo を検査。必須INV/FAULTテストIDは `tests/quality-gates.js` を正本とし、各1件が実行合格したことを確認する。重要テストの欠落・skip・todo・空実行はFAIL。SAロジックのみの合格では実画像ゲートをPASSにしない。

実機の4ゲート（gasAcceptance、pharmacyQr、realPerformance、accessControl）は `acceptance-results.json` に status、sourceHash、testedAt、environment、evidence（docs内の相対ファイル名）を記録。`quality-results.json` の対象ソースSHA-256と一致し、参照ファイルが存在する場合のみ採用。手動試験者が内容を確認して記載すること。自動認証・自動実機測定ではない。コード変更で証拠を無効化する。実際の薬剤情報は証拠に含めない。

## 公開CIの品質ゲート

GitHub Actionsの `CI quality gate` は、lint/formatter/lockfile、単体・模擬統合・必須ID、対象変異、3ブラウザ、3ブラウザでの実QR画像・画像から登録までの一貫テスト、ローカル性能、axe、公開安全性の全ジョブ成功を必要とする。未実行、失敗、取消は合格ではない。CI_READYは自動検証の判定であり、GAS実環境・薬局QR・実端末性能・アクセス権の受入を含むリリースREADYとは異なる。CIが生成したQRバンドルは現行ソースへの反映・実GAS検証を別途必要とする。実環境証拠は公開リポジトリに保存しない。

## 依存関係の脆弱性自動更新

公開CIのpublic-safetyジョブで `npm run test:security-policy` が全件合格すること。別のSecurity dependency mergeは、全13 CIジョブ成功・最新のテスト済みhead・信頼済み署名・依存変更のみ・厳格なmain rulesetを確認した場合のみマージを試行する。実GitHubでの動作検証は模擬APIテストとは別であり、初回の実PRで確認する。GASデプロイは対象外。

## 実行環境の固定

指定ランタイムの実版と正本・CI・Codespaces設定の一致を必須にする。Node.jsと同梱npmの完全版を照合し、固定されたnpm依存のみをインストールする。ローカル実行で指定版に不一致がある場合はリリース判定を合格にしない。`docs/RUNTIME_VERSIONS.md` 参照。

Playwrightレポートは件数だけでなく必須のテスト名・実行プロジェクト・各結果のpassedを照合する。棚卸しのINV-11、公開ガードPUB-01、自動マージSEC条件、CIレポートCI-01/02を回帰対象とする。

## メール許可リスト

ACCESS-01〜03を必須テストIDとして、拒否時の全公開関数・保護対象サービスへの非到達、許可・除外・取得失敗を検査する。実GASのアクセス制御は `ACCESS_CONTROL.md` の受入試験が別途必要。
