# 開発・検証ルール

- 個人利用のGAS。HTML/CSS/Vanilla JavaScript、Sheets、Drive、追記型Journalを維持する。患者管理・体調記録・実行時npm/CDNは対象外。
- 実医療データ、QR、バックアップ、認証情報、実GAS ID/URL、実端末の画面・ログをコミット、Issue、PR、CI、AI入力に含めない。公開物は架空データのみ。本人限定のマニフェストを変更しない。公開リポジトリでも本番GASを公開しない。
- 変更前に再現テストを追加し、期待値は実装から独立させる。境界値、状態遷移、時系列、障害復旧、不変条件、キャッシュ・復元を確認する。
- 実装・仕様・CHANGELOG・テストを同時更新。`npm run format`、`npm run lint`、`npm run format:check`、`npm test`、関連テストを実施。PR前に各種ローカルテストとCIを確認する。
- スキップ・欠落・未実行・障害をPASSとしない。CI_READYはローカル相当の自動検証のみ。実GAS、実薬局QR、実端末・性能、本人限定アクセスの証拠が揃うまでリリースNOT_READY。
- QRは最優先。固定バージョンのZXingを同梱し、通常画像・複数・Shift_JIS・Structured Appendを実画像で検証する。デコーダをモックしたテストだけで成功としない。ライセンス・ハッシュを確認する。
- 不要な追加フレームワーク、DB、同期基盤、性能最適化は禁止。計測で問題を確認して必要な範囲だけ修正する。
- 本番のclasp push/deploy、データ変更、認証情報操作、リポジトリの公開設定変更は明示的な承認なしで実施しない。CIにGAS認証を渡さない。
- 初期優先タスクは docs/REPOSITORY.md を参照。PRは小さく、目的・実行証拠・未検証を記載する。

- Dependabotのsecurity-only設定を維持する。自動マージは署名済みbotコミット・依存ファイル限定・全CI成功・厳格なmain ruleset・最新SHA一致が前提。判定不能時は手動確認、保護ルールの迂回禁止。`docs/SECURITY_UPDATES.md`参照。
- ZXingはlockfileから生成する配布物であり、生成済みQRDecoder.htmlをGitへコミットしない。CIのQR artifactが新しくても本番GASが更新済みとはみなさない。

- 開発ランタイムは Node.js のみ。`.node-version` に完全版固定。初期導入では安定版を選定し、以降の通常アップデートは禁止。ランタイムのセキュリティ更新は根拠付き手動PR、関連設定同期、全CI必須。EOL移行は別途承認。Python・pip・仮想環境を追加しない。
- QRフィクスチャの既存正本を削除せず、SpecQRによる新規生成画像と独立に検証する。生成画像を期待値の正本にしない。

- 自動マージは全変更版がreviewed GHSAの脆弱版から明示修正版への変更と独立確認できる場合に限る。不明・新規依存・同版lock変更は手動確認。マージ後main CI dispatchが失敗した場合は手動起動。
- コミット前のGit Index検査と医療情報の目視確認を必須にする。
- Node.js同梱npmの版も照合する。QRは3ブラウザ、配布候補はmainの全CI合格後に発行する。
