# Sites移行検証（2027-01-01 JST）
- 移行元 main `a3dc74260d3024a3a74fdc187ee4ea6f3f1d73bb`。実装中にread-onlyで再確認した時点でも同一SHA。移行作業では元のGASソース・デプロイを変更していない。
- 元テストの補助実行：70/70（Core・QR結合・フィクスチャ・GASサーバー模擬・アクセス制御、Node24実行。元指定Node26の正式ゲートではない）。元CI 53082189208 は lint/format/lockfile と総合gate FAIL。
- Sites最終ビルド：Worker ESM単一バンドル・D1 migrations・資産の構文チェック合格。Coreは元バイト＋末尾ESM exportのみ、ZXingはlock固定0.23.0 UMD（SHA一致・ライセンス同梱）。
- Sites `npm test`: **108 tests, 108 PASS, 0 failed/skipped/todo/cancelled**。初回の試験結果要約。元Core移植31、バックエンド14、RPC統合16、クライアント12、QR12、D1 storage19、静的4。DB試験は実SQLiteのD1-shaped adapter、QRは合成画像と模擬カメラ。
- Chrome managed preview: 実画像 UTF-8架空QR→候補1/163文字→JAHIS C08の解析→架空薬A/B 21/5錠登録→服用2錠で19錠、履歴→取消で21錠、再読込後も保持、手動架空QA薬C7錠登録。PC幅での横スクロールなし、在庫可視ボタン44px以上を確認。詳細 `../tests/integration-browser-plan.md`。最終版再ビルドで在庫21/5/7、検索フィルタ入力「架空QA錠C」で7錠の該当行のみ表示を実UI確認。
- 模擬カメラ：背面指定、起動/停止、権限拒否、非表示・遅延権限・キャンセル後解放、1結果で停止、重複/SА途中保持の12件クライアント試験。実センサーではない。
- 実ブラウザ制約：managed Chromeのview設定APIなし。別のPlaywright実行はシステムChromiumバイナリ不在で起動できなかった。スマホ幅の実ブラウザ、Android Chrome/iOS Safari、物理カメラ、実薬局QR、Hosted D1の上限付近性能は未実施。レスポンシヴCSS・viewportは実装済み、実スマホでの判定に代えない。
- D1の20kイベント/原本・800万文字近傍、競合/ロールバック/分離/復元をローカルSQLiteで検証。Hosted D1へはダミーデータのみ、実データ未投入。
- セキュリティ：Sites owner-only＋Workerの認証済みID/email・server-only allowlist。プラットフォームのヘッダ付与を信頼境界とし、実際の本人訪問・未許可訪問は本番で要受入確認。認証失効/CSRF/別ユーザー/設定不正/直API拒否は模擬テスト済み。実データ利用のREADY宣言は行わない。

## リポジトリ統合用の再検証（2027-01-01）
- 実IDを架空のCI用manifestへ置換し、実デプロイ設定・生成物・ログをGit管理外に分離。ルートの既存QRフィクスチャを直接参照し、画像・デコーダ重複コミットなし。
- ルートのlockから開発依存をインストールし、固定UMDとライセンスを検証して生成、build/validate合格。Node 24.24.0 / npm 11.21.3の補助実行で、ルートNode 26.15.0の指定とは異なる旨の警告あり。
- Sites単体・統合・静的検証 **109/109 PASS、失敗・skipなし**。従来108件にライセンス表示の静的検証1件を加えたv2の品質基準を維持。既存公開リポジトリガードも合格。
- 環境固有の生ログは公開せず、CIで再現する。物理スマートフォン、実サイトの認証、Hosted D1の本番性能は本結果で合格扱いしない。
