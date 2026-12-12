# Node.js統一・移行検証記録

## 現状

GAS本体はVanilla JavaScript、テストと補助処理はNode.js。Python実行依存なし。既存の9枚のQR画像・バイト列フィクスチャは保持し、SpecQRで別系列を生成する。QRの実ライブラリは未取得。

## 実行済み補助検証

- 実環境 Node.js 22.16.0 / npm 10.9.2。目標 Node.js 26.15.0 / npm 11.21.3 ではない。
- `node tests/ci-unit.js`: 89/89 PASS、失敗・skip・todo 0、必須不変条件欠落0。
- `node tests/mutation-check.js`: 6/6 検出（業務4、セキュリティ2）。
- 同じシナリオ関数を既存Playwright JSドライバ＋ローカルChromiumで補助実行: 14/14 PASS（基本・8画面条件・統合・競合・初回リトライ・性能）。正式Playwright Testとは区別。`browser-migration-results.txt` にログ。
- 在庫200ロット: 中央値3.7ms、最大5.0ms、DOM149。履歴50件: 中央値6.9ms、最大9.9ms。ローカル描画のみ。
- JSON/YAML/JS構文、公開ガード、ステージ済み秘密情報検出: PASS。

## 未完了・制約

- npm registryへの接続 EAI_AGAIN。lockfile未生成、固定ランタイム、実Lint/Formatter、npm audit、正式Playwright、Firefox/WebKit、axe、SpecQR実生成、ZXing実デコード、実GitHub Actionsは未検証。
- 一括評価 `node tests/run-tests.js` はruntimeVersion FAIL、依存関連BLOCKED、実GAS等NOT_RUN、NOT_READY（exit 1）。成功した補助検証を正式ゲートへ転記しない。
- GitHub APIのadvisory照会、マージ、main dispatchは模擬試験のみ。複数の脆弱性が残る場合npm auditが自動マージを保留させる。
- QRの同一parity・総数で別グループの断片を混ぜる場合、必ず識別できる保証はない。1組ずつ取り込み、元データを確認する。ECI・混合モードは未対応。
- 既存のLintルールにeqeqeqを追加。no-unused-varsの適用範囲、初回整形、キャッシュ効果は実CI結果に基づき判断する。
- GitHub repo作成/push、実GAS/実薬局QR/実端末/アクセス受入・デプロイは未実施。

初回は `docs/REPOSITORY.md` の手順で固定版の実取得、lockfile、整形、実CIを実施する。失敗は調査対象としテストを弱めない。
