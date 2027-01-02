# 開き直す・止める・更新する

## 画面を開き直す

画面の URL（`http://127.0.0.1:43127/` のような形）は、ブラウザを閉じても PC を再起動しても変わりません。ブックマークしておきます。

URL を忘れたときは、ターミナルで `alpacawork open` を実行すると、ブラウザで画面が開きます。SSH でつないだ PC のようにブラウザを開けない所では、URL と開き方が出ます。

## Windows で使うとき

Windows では alpacawork 0.2.0 以降が必要です。alpacawork、Node.js、AI エージェントは、Windows に直接入れます。WSL は使いません。

- ターミナルは、管理者として実行せずに開きます。
- データの置き場は、PC に内蔵か直結の NTFS のドライブで、OneDrive などの同期フォルダの外にします。初めの場所（ユーザーフォルダの `alpacawork`）は、ユーザーフォルダ全体を同期していなければそのままで使えます。
- PowerShell で「スクリプトの実行が無効になっている」と出たら、`npm` を `npm.cmd`、`alpacawork` を `alpacawork.cmd` と打ちます。
- alpacawork は、Windows にサインインしている間だけ動きます。画面をロックしても動き続け、サインアウトすると止まります。

このドキュメントの `~` は、ユーザーフォルダ（`%USERPROFILE%`）を指します。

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

デスクトップアプリの「この PC で AI を動かす」で入れた場合は、同じターミナルで先に次を実行します。実行しないと `alpacawork` が見つかりません。

```sh
export PATH="$(ls -d ~/.alpacawork/desktop-node/node-*/bin | tail -n 1):$PATH"
```

Windows では PowerShell で次を実行し、`alpacawork` を `alpacawork.cmd` と打ちます。

```powershell
$env:Path = (Get-Item "$env:USERPROFILE\.alpacawork\desktop-node\node-*" | Select-Object -Last 1).FullName + ";$env:Path"
```

サーバーを止めても、動いている AI の作業は止まりません。作業を止めるときは、タスクを [中止](guide.md#保留中止) します。

## 更新する

新しいバージョンが出ると、画面の左上のプロジェクト名の横のメニューアイコンと、開いたメニューの「設定」に印が付きます。「設定」を開いて「アップデート」を押し、確認の画面でもう一度「アップデート」を押します。終わって「再読み込み」が出たら押します。

- 作業中の AI は止まらずに続きます。前のバージョンには戻せません。
- 「アップデート」の代わりに「止める指示をコピー」が出るバージョンは、作業中の AI が止まってから入れます。コピーした指示を入力欄で送り、AI が止まったら更新し、そのあと「止めていた作業を再開して」と頼みます。
- 進まないときは、設定の上に出る文のボタン（「再試行」「続ける」など）を押します。それでも進まなければ AI に相談します。

画面を使わないときは `alpacawork deploy npm:alpacawork` を実行します。`npm install -g alpacawork` だけでは、動いている alpacawork は新しくなりません。

## アンインストールする

消し方は、この PC への入れ方で分かれます。

### デスクトップアプリを使っている場合

1. アプリの「設定 → 一般」→「その他」で「アンインストール…」を押します。アプリのメニューにもあります。Windows では「設定 → アプリ → インストールされているアプリ」からも始められます。
2. タスク・会話・AI が作ったファイルも削除するかを選び、「アンインストール」を押します。選ばなければ残り、入れ直したときに前のタスクが出ます。削除すると、元に戻せません。

アプリ、アプリの設定、アプリが入れたサーバーが消えます。アプリを別の PC への接続だけに使っている場合、接続先の PC には影響しません。

- AI が作業しているときは、作業を止めてアンインストールするか、キャンセルするかを選べます。
- Mac でアプリをゴミ箱に入れたときや、Linux で `apt` で消したときは、1分ほどのうちにブラウザが開き、サーバーもアンインストールするかを聞きます。
- サーバーを Claude Code や Codex、ターミナルから入れた場合、サーバーは残ります。次の手順で消します。

### Claude Code や Codex、ターミナルから入れた場合

1. ターミナルで次を実行します。消すものが表示されたら、Enter を押します。タスクと会話のデータも消すときは、`--delete-data` を付けます。

   ```sh
   alpacawork uninstall
   ```

2. 「alpacawork をこの PC から外しました」（`--delete-data` を付けたときは「alpacawork とデータをこの PC から消しました」）と出たら、次を実行します。先に実行すると、`alpacawork uninstall` をやり直せなくなることがあります。

   ```sh
   npm uninstall -g alpacawork
   ```

AI が作業している間は、`alpacawork uninstall` は何も消さずに止まります。終わるのを待つか、[中止](guide.md#保留中止) します。ターミナルで起動した Claude Code や Codex に「alpacawork をアンインストールして」と頼んでも消せます。

### アプリから消せないとき

アプリは消したのにサーバーが残っているときは、もう一度アプリを入れて、アプリからアンインストールします。何度試しても失敗するときは、ターミナルから消します。アプリが残っていれば、先に消します。Mac は「アプリケーション」フォルダの `alpacawork.app` をゴミ箱に入れ、Linux は `sudo apt remove alpacawork-desktop` を実行し、Windows は「インストールされているアプリ」から消します。

続けて次を実行します。消すものが表示されたら、Enter を押します。タスクと会話のデータも消すときは、`--delete-data` を付けます。

```sh
export PATH="$(ls -d ~/.alpacawork/desktop-node/node-*/bin | tail -n 1):$PATH"
alpacawork uninstall --desktop-app
```

Windows では、代わりに PowerShell で次を実行します。

```powershell
$env:Path = (Get-Item "$env:USERPROFILE\.alpacawork\desktop-node\node-*" | Select-Object -Last 1).FullName + ";$env:Path"
alpacawork.cmd uninstall --desktop-app
```

`alpacawork` が見つからない、または認識されないと出たら、alpacawork が入る前に導入が止まっています。代わりに次を実行します。

```sh
rm -r ~/.alpacawork/desktop-node ~/.alpacawork/desktop
```

Windows では、代わりに PowerShell で次を実行します。

```powershell
Remove-Item -Recurse "$env:USERPROFILE\.alpacawork\desktop-node", "$env:USERPROFILE\.alpacawork\desktop"
```

### ブラウザや PC のアプリを操作するツール

セットアップや設定で「ブラウザ操作を AI に任せる」か「PC のアプリ操作を AI に任せる」を入れていて、それも要らないなら、[消し方](browser-and-desktop.md#消す) に沿って消します。alpacawork の外の AI エージェントも使えるため、一緒には消えません。`npm` が見つからない、または認識されないと出た行は、飛ばしてかまいません。

## データの控えを取る

1. タスクの一覧の「作業中」に何も無いことを確かめます。
2. ターミナルで `alpacawork stop` を実行します（[止める・起動する](#止める起動する)）。
3. データの置き場をフォルダごと、新しいフォルダへコピーします。セットアップで別の場所を選んだ場合は、コマンドの中の場所を置き換えます。

   - Mac、Linux: `cp -a ~/alpacawork "<コピー先>"`
   - Windows (PowerShell): `robocopy "$env:USERPROFILE\alpacawork" "<コピー先>" /E`

4. コピー先に同じファイルがあることを確かめてから、`alpacawork start` を実行します。

## データの置き場と外へ送られるもの

タスク、やり取り、AI が作ったファイルは、PC のデータの置き場（初めは `~/alpacawork`）にあります。AI が読んだ秘密が残ることがあるので、このフォルダを人に渡しません。タスクの値（目的・結論・メモなど）を書き換えたり消したりしても、前の値はそこに残り、過去のある時刻のタスクを読めます。値にパスワードや鍵を書きません。消しても前の版は残ります。

開発元には、タスクや会話の中身は送られません。外へ出るのは次のものです。

- AI への指示と AI が読んだ内容: お使いの AI の提供元へ（ふだん Claude Code などを使うときと同じ）
- 新しいバージョンの確認と取得: npm へ
- 通知（タスクの番号と題）: ブラウザの通知サービスを暗号化されて通ります
- 使用統計データ: 送ると選んだときだけ（[使用統計データ](telemetry.md)）
