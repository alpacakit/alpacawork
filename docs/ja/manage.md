# 開き直す・止める・更新する

## 画面を開き直す

画面の URL（`http://127.0.0.1:43127/` のような形）は、ブラウザを閉じても PC を再起動しても変わりません。ブックマークしておきます。

URL を忘れたときは、ターミナルで `alpacawork open` を実行すると、ブラウザで画面が開きます。SSH でつないだ PC のようにブラウザを開けない所では、URL と開き方が出ます。

## Windows で使うとき

alpacawork、Node.js、AI エージェントは、WSL2 の Ubuntu の中に入れます。インストールの文も、Ubuntu の中の AI に貼ります。WSL2 が無ければ、Windows の AI に同じ文を貼ると準備から案内します。

画面は Windows のブラウザで開きます。alpacawork は Ubuntu が動いている間だけ動きます。Ubuntu のウィンドウをすべて閉じると止まることがあるので、使っている間は1つ開いたままにします。Windows を再起動したら、スタートメニューから Ubuntu を開くと、alpacawork も起動します。

systemd が無効と言われたときは、次の順に有効にします。

1. Ubuntu で `/etc/wsl.conf` に次の2行を足します（`sudo` が要ります）。

   ```ini
   [boot]
   systemd=true
   ```

2. PowerShell で `wsl --shutdown` を実行し、Ubuntu を開き直します。

## SSH でつないだ PC に入れたとき

その PC の URL は、手元のブラウザでは開けません。その PC の AI に「alpacawork をほかの端末から使えるようにして」と頼み、伝えられた `https://` の URL を開きます。

## 止める・起動する

alpacawork は PC にログインすると自動で起動します。自分で操作するときは、ターミナルで次を実行します。

| すること | コマンド |
| --- | --- |
| 止める | `alpacawork stop` |
| 止めたあとに起動する | `alpacawork start` |
| 再起動する | `alpacawork restart` |
| 動いているか見る | `alpacawork status` |

サーバーを止めても、動いている AI の作業は止まりません。作業を止めるときは、タスクを [中止](guide.md#保留中止) します。

## 更新する

新しいバージョンが出ると、画面の左上のプロジェクト名の横のメニューアイコンと、開いたメニューの「設定」に印が付きます。「設定」を開いて「アップデート」を押し、確認の画面でもう一度「アップデート」を押します。終わって「再読み込み」が出たら押します。

- 作業中の AI は止まらずに続きます。前のバージョンには戻せません。
- 「アップデート」の代わりに「止める指示をコピー」が出るバージョンは、作業中の AI が止まってから入れます。コピーした指示を入力欄で送り、AI が止まったら更新し、そのあと「止めていた作業を再開して」と頼みます。
- 進まないときは、設定の上に出る文のボタン（「再試行」「続ける」など）を押します。それでも進まなければ AI に相談します。

画面を使わないときは `alpacawork deploy npm:alpacawork` を実行します。`npm install -g alpacawork` だけでは、動いている alpacawork は新しくなりません。

## アンインストールする

alpacawork を消す PC で、上から順に行います。

- デスクトップアプリを使っていなければ、手順 3 と 4 は要りません。
- アプリを別の PC への接続だけに使っていたなら、手順 3 と 4 だけを行います。

1. タスクの一覧の「作業中」に何も無いことを確かめます。あれば、終わるのを待つか、[中止](guide.md#保留中止) します。AI が作業している間は、手順 2 の `alpacawork uninstall` が何も消さずに止まります。

2. alpacawork 本体を消します。

   - `alpacawork uninstall` を実行したら、「alpacawork をこの PC から外しました」と出るまで次のコマンドには進みません。先に進むと、`alpacawork uninstall` をやり直せなくなることがあります。
   - セットアップで別のデータの置き場を選んだ場合は、`alpacawork uninstall` が表示する場所を控えます。手順 5 で使います。

   手順は入れ方で分かれます。

   - デスクトップアプリの「この PC で AI を動かす」で入れた場合:

     1. アプリを終了します。
     2. ターミナルで次を実行します。消すものが表示されたら、Enter を押します。

        ```sh
        export PATH="$(ls -d ~/.local/share/alpacawork/desktop-node/node-*/bin | tail -n 1):$PATH"
        alpacawork uninstall
        ```

     3. 「alpacawork をこの PC から外しました」と出たら、次を実行して、アプリが一緒に入れた Node.js を消します。案内される `npm uninstall -g alpacawork` は要りません。

        ```sh
        rm -r ~/.local/share/alpacawork/desktop-node
        ```

   - Claude Code や Codex、ターミナルから入れた場合:

     1. ターミナルで次を実行します。消すものが表示されたら、Enter を押します。

        ```sh
        alpacawork uninstall
        ```

     2. 「alpacawork をこの PC から外しました」と出たら、次を実行します。

        ```sh
        npm uninstall -g alpacawork
        ```

     ターミナルで起動した Claude Code や Codex に「alpacawork をアンインストールして」と頼んでも消せます。

3. デスクトップアプリを消します。先にアプリを終了します。

   - Mac: 「アプリケーション」フォルダの `alpacawork.app` をゴミ箱に入れます。
   - Linux: `sudo apt remove alpacawork-desktop` を実行します。

4. デスクトップアプリの設定を消します。

   - Mac: `rm -r ~/Library/Application\ Support/alpacawork-desktop` を実行します。
   - Linux: `rm -r ~/.config/alpacawork-desktop` を実行します。

   アプリの接続先と、まだ送っていない書きかけの文が入っています。残すと、アプリを入れ直したときに前と同じ接続先につながります。

5. データが要らないときや、まっさらな状態から入れ直したいときは、データの置き場を消します。タスク、やり取り、AI が作ったファイルが入っています。残すと、入れ直したときに前のタスクが出ます。セットアップで別の場所を選んだ場合は、`~/alpacawork` をその場所に置き換えます。消すと元に戻せません。

   ```sh
   rm -rf ~/alpacawork
   ```

手順 2 では、設定と API キーのファイル、alpacawork に同梱のスキルも消えます。セットアップや設定で入れたほかのスキルは残ります（[agent-browser と agent-desktop の消し方](browser-and-desktop.md#消す)）。

## データの置き場と外へ送られるもの

タスク、やり取り、AI が作ったファイルは、PC のデータの置き場（初めは `~/alpacawork`）にあります。AI が読んだ秘密が残ることがあるので、このフォルダを人に渡しません。タスクの値（目的・結論・メモなど）を書き換えたり消したりしても、前の値はそこに残り、過去のある時刻のタスクを読めます。値にパスワードや鍵を書きません。消しても前の版は残ります。

開発元には、タスクや会話の中身は送られません。外へ出るのは次のものです。

- AI への指示と AI が読んだ内容: お使いの AI の提供元へ（ふだん Claude Code などを使うときと同じ）
- 新しいバージョンの確認と取得: npm へ
- 通知（タスクの番号と題）: ブラウザの通知サービスを暗号化されて通ります
- 使用統計データ: 送ると選んだときだけ（[使用統計データ](telemetry.md)）

控えを取るときは、alpacawork を止めてから `cp -a ~/alpacawork <コピー先>` でフォルダごとコピーします。
