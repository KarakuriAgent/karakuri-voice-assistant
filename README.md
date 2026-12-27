# karakuri-voice-assistant

[Karakuri](https://github.com/KarakuriAgent/karakuri) の音声アシスタントです。Android のアプリと、Karakuri のプラグインでできています。

- **アプリ（`app/`）**：Karakuri と声で話します（`WS /v1/voice`）。Even Realities G2、EarFun Clip 2、スマホのマイクに対応しています。
- **プラグイン（`plugin/`）**：Bot の返信や承認待ちをアプリへ届けます。アプリの道具を Bot に渡します。

## できること

- 選んだ Bot が自分から動いたとき（予定・購読・ほかの Bot から）の返信を、イヤホンで読み上げます。声は、その Bot の声（Karakuri の音声合成）です。イヤホンがないときは読まず、通知欄にだけ出します。
- 承認待ちも知らせます。イヤホンをタップすると通話が始まり、声で承認・拒否できます。
- 通話中に届いた知らせは、通話が終わってから読みます。
- 知らせることがなく、Bot が黙って終えた回は届けません。
- Karakuri の画面で見ている会話の返信と承認待ちも届けません。画面が表に出ていて、2 分以内に操作していれば「見ている」とみなします。確かめるため、届くまで 5 秒ほど待ちます。
- Bot は `mobile_notify` でスマホに知らせを送り、`mobile_device_state` でイヤホンや Even G2 の状態を見られます。

## 入れ方

1. Karakuri の「設定 → プラグイン → プラグインを追加」で、このリポジトリの URL を入れます。「リポジトリ内のフォルダ」には `plugin` を入れます。
2. プラグインの設定タブ「音声アシスタント」で、知らせる Bot を選びます。何も選ばなければ、すべての Bot が対象です。
3. アプリをスマホに入れて Karakuri にログインし、設定の「Bot の知らせ・Android ツール」をオンにします。

アプリとプラグインは、Karakuri の WebSocket の中継（`/v1/plugins/voice-assistant/ws/node`）でつながります。ログインは音声通話と同じなので、別の URL やトークンは要りません。

## Bot にスマホを使わせる

Bot がスマホの画面と通知を読み、アプリを開き、押したり文字を入れたりできます。操作している間は通知が出て、「止める」で止められます。仕組みと制限は [docs/android-tools.md](docs/android-tools.md) にあります。

1. アプリの設定「Bot の知らせ・Android ツール」で「Android ツールを Bot に渡す」をオンにし、「アクセシビリティの設定を開く」から Karakuri Voice を有効にする。有効にできないときは、スマホの設定でアプリの情報を開き、右上のメニューから「制限付き設定を許可」を選ぶ
2. 「Bot が使うアプリを選択」で、読んでよいアプリを選ぶ。最初はどれも読めない
3. 通話していないときにも使うなら、「音声アシスタントの起動中以外も使う」をオンにする
4. Karakuri の「設定 → 道具」で「音声アシスタント」を更新し、Bot に `android_*` を選ぶ

ほかの制限（すべてのアプリ、ロック中、座標での操作など）も、同じ画面で 1 つずつ外せます。画面を読むだけの道具は最初から「許可」、操作する道具は「自動判定」です。`android_gesture` と、送信や削除のボタンを押すときは「承認」にしておくと安心です（設定の例は[設計書の 5 章](docs/android-tools.md#5-安全)）。

読んだ画面は会話の履歴に残り、Bot のモデルに送られます。

## 開発

- プラグイン：`cd plugin && npm install && npm test`。型の確認（`npm run typecheck`）には、隣に karakuri のリポジトリ（`../karakuri`）が要ります。
- アプリ：ビルドとテストは GitHub Actions（`.github/workflows/build.yml`）で行います。署名付きの APK を作るには、リポジトリの Secrets に `SIGNING_KEYSTORE_BASE64`・`SIGNING_STORE_PASSWORD`・`SIGNING_KEY_ALIAS`・`SIGNING_KEY_PASSWORD` を入れます。`v*` のタグを打つと、リリースに APK を付けます。
