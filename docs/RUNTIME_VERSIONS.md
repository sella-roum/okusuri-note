# 実行環境・依存関係の固定

2026-12-12 の初期導入選定。Node.js のみを管理対象ランタイムとする。`.node-version` が正本、package.json engines.node と devcontainer feature が同期。CIは setup-node の version-file を使い全ジョブで実行版を照合する。Node.js 26.15.0 LTS は 2026-12-09 のセキュリティリリース。Pythonのインストール、pip、venvは不要。

| npm開発依存 | 初期固定版 | 選定理由 |
|---|---|---|
| @playwright/test | 1.66.0 | 安定版、3エンジン・レポート |
| @zxing/library | 0.23.0 | 安定版、連結メタデータ取得 |
| specqr | 2.4.0 | 安定版、明示的な単一バイトモードとSAヘッダー（テスト生成のみ） |
| axe-core | 4.14.1 | 安定版 |
| eslint | 10.16.0 | 安定版 |
| globals | 17.15.0 | 安定版 |
| prettier | 3.10.2 | 安定版 |

確認元: https://nodejs.org/en/blog/release/v26.15.0/ 、npm公式パッケージページ、https://github.com/SpecQR/SpecQR/tree/v2.4.0 、https://github.com/zxing-js/library/tree/v0.23.0 。bwip-js 4.11.4 は2026-08公開で、上流BWIPPのSA追加（2026-10-15）以前のため採用しない。指定環境・ライブラリの実取得は未検証。安定版の選定は互換性保証ではない。

## 導入

```sh
nvm install "$(cat .node-version)"
nvm use "$(cat .node-version)"
npm run setup
npm run install:browsers
npm run format
npm run lint
npm run format:check
npm test
```

初回だけ lockfile を生成し、その内容を確認してコミットする。以後 npm ci を使用。CI は lockfile 不在を拒否する。通常更新を禁止し、Dependabot security updates のみ依存修正PRを自動生成。Node.js本体は公式セキュリティ告知に基づき手動PRで版・engines・devcontainerを同期する。EOL対応は別途判断。npm自身、OS、Actionsランナーイメージ、Playwrightブラウザの独立した脆弱性までは自動検知・修正しない。

Node.js 26.15.0の同梱npm 11.21.3をpackage.json engines.npm / packageManagerに固定する。公式アーカイブ https://nodejs.org/en/download/archive/v26.15.0 を参照。check-runtime.js と install-dev.js が版を照合する。npm単独の無条件更新はしない。
