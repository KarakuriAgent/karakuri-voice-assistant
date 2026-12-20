# karakuri-voice-assistant

[Karakuri](https://github.com/KarakuriAgent/karakuri) の音声アシスタントです。Android のアプリと、Karakuri のプラグインでできています。

- **アプリ（`app/`）**：Karakuri と声で話します（`WS /v1/voice`）。Even Realities G2、EarFun Clip 2、スマホのマイクに対応しています。
- **プラグイン（`plugin/`）**：Bot の返信や承認待ちをアプリへ届けます。アプリの道具を Bot に渡します。

## できること

- 選んだ Bot が自分から動いたとき（予定・購読・ほかの Bot から）の返信を、イヤホンで読み上げます。声は、その Bot の声（Karakuri の音声合成）です。イヤホンがないときは読まず、通知欄にだけ出します。
- 承認待ちも知らせます。イヤホンをタップすると通話が始まり、声で承認・拒否できます。
- 通話中に届いた知らせは、通話が終わってから読みます。
- Bot は `mobile_notify` でスマホに知らせを送り、`mobile_device_state` でイヤホンや Even G2 の状態を見られます。

## 入れ方

1. Karakuri の「設定 → プラグイン → プラグインを追加」で、このリポジトリの URL を入れます。「リポジトリ内のフォルダ」には `plugin` を入れます。
2. プラグインの設定タブ「音声アシスタント」で、知らせる Bot を選びます。何も選ばなければ、すべての Bot が対象です。
3. アプリをスマホに入れて Karakuri にログインし、設定の「Bot の知らせ・Android ツール」をオンにします。

アプリとプラグインは、Karakuri の WebSocket の中継（`/v1/plugins/voice-assistant/ws/node`）でつながります。ログインは音声通話と同じなので、別の URL やトークンは要りません。

## 開発

- プラグイン：`cd plugin && npm install && npm test`。型の確認（`npm run typecheck`）には、隣に karakuri のリポジトリ（`../karakuri`）が要ります。
- アプリ：ビルドとテストは GitHub Actions（`.github/workflows/build.yml`）で行います。署名付きの APK を作るには、リポジトリの Secrets に `SIGNING_KEYSTORE_BASE64`・`SIGNING_STORE_PASSWORD`・`SIGNING_KEY_ALIAS`・`SIGNING_KEY_PASSWORD` を入れます。`v*` のタグを打つと、リリースに APK を付けます。
