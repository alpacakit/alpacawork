# デスクトップ版（試作）

デスクトップ版は、alpacawork の画面を専用のウィンドウで開くアプリです。タスクやデータは、これまでどおり alpacawork のサーバーにあります。アプリはそのサーバーにつなぎます。

ふだん使う画面はブラウザで開きます（[画面を開く](../../README.ja.md#画面を開く)）。ブラウザの画面も、Chrome・Edge の「インストール」や Safari の「Dock に追加」でアプリとして入れられます（[画面を開き直す](manage.md#画面を開き直す)）。このページのデスクトップ版は、それとは別のアプリです。

このページは、デスクトップ版を作って使う人向けです。アプリの作りや開発の手順は [デスクトップ版の開発者向け README](../../apps/desktop/README.md)（英語）にあります。

## 2つの試作

| | 接続専用版 | サーバー同梱版 |
|---|---|---|
| できること | 動いている alpacawork のサーバーにつなぐ | 上に加えて、「この PC にサーバーを用意」でこの PC にサーバーを用意する |
| 使う PC に要るもの | `alpacawork setup` まで済ませたサーバー（Windows では WSL2 の Ubuntu 内）、または別の PC のサーバーの URL | なし（Node.js も npm も要りません） |
| 作れる PC | Linux（x64）、macOS、Windows 11（x64） | Linux（x64、glibc）、macOS（Apple シリコン） |
| できあがるもの | Linux は実行ファイル、macOS は .app、Windows は NSIS インストーラー（.exe） | Linux は Debian パッケージ（.deb）、macOS は .app |

## 今の状態

- インストーラーは配布していません。リポジトリのソースから自分でビルドします。
- 接続専用版の起動と接続を確かめたのは Linux（x64）だけです。macOS や Windows での利用（NSIS インストーラーのビルド、スタートメニューからの起動、WSL2 サーバーへの接続、日常操作）と、ほかの PC のサーバーへの接続は実機で確かめていません。
- Linux（x64）で Debian パッケージを作り、試験用のサービス管理で導入を確認しました。macOS の .app のビルドと動作は未確認です。サーバー同梱版は Windows を対象外としています。
- 署名した配布物とアプリの自動更新は、どちらの試作にもありません。

## 準備する

ビルドする PC に次を入れます。サーバー同梱版をほかの PC で使うときも、ビルドはこの PC で行います。

1. ビルドの道具を入れます。Git、Node.js 24.16 以降、pnpm、[rustup](https://rustup.rs/)、Tauri が使うシステムツール（[Tauri の前提条件](https://v2.tauri.app/start/prerequisites/)）が要ります。
   - Ubuntu・Debian で入れるパッケージは [デスクトップ版の開発者向け README](../../apps/desktop/README.md#prerequisites)（英語）にあります。
   - Windows 11（x64）では、Windows 側に Git、Node.js、pnpm、rustup、Microsoft C++ Build Tools（Visual Studio Build Tools の「C++ によるデスクトップ開発」ワークロード）を入れます。Microsoft Edge WebView2 は Windows 11 に標準で入っています（入っていない場合は WebView2 ランタイムを入れます）。
2. 試作があるブランチ（`desktop-tauri-window-and-connection`。デスクトップ版はまだ `main` に入っていません）を指定してリポジトリを取得し、ルートで依存物を入れます（Windows では PowerShell で実行します）。

   ```sh
   git clone --branch desktop-tauri-window-and-connection https://github.com/alpacakit/alpacawork.git alpacawork-source
   cd alpacawork-source
   ```

   Windows では、PowerShell で次のコマンドを実行してデスクトップ版のビルドに必要な依存物を入れます。

   ```powershell
   pnpm --filter @alpacawork/desktop install --frozen-lockfile --os=win32 --cpu=x64
   ```

   Linux と macOS では、リポジトリのルートで `pnpm install` を実行します。

3. 接続専用版を使うときは、使う PC にサーバーを用意します。別の PC のサーバーをすでに利用できる場合は、この手順は不要です。サーバー同梱版では要りません（Linux と macOS のみ対象）。
   - Linux・macOS では、[インストール](../../README.ja.md#インストール) の手順で alpacawork を入れ、`alpacawork setup` まで済ませます。
   - Windows では、サーバーを Windows 本体ではなく WSL2 の Ubuntu の中に置きます。すでに Ubuntu に導入済みで稼働している場合は、この手順を飛ばし再導入しません。
     - **WSL2 の Ubuntu がまだ無い場合（管理者権限の PowerShell）:** `wsl --install -d Ubuntu` を実行し、必要に応じて Windows を再起動したあと、Ubuntu の初回起動でユーザーを作成します（詳しくは [Microsoft の WSL インストール手順](https://learn.microsoft.com/windows/wsl/install)）。Ubuntu が導入済みならここは飛ばします。
     - **Ubuntu 側に Node.js を入れる（WSL2 の Ubuntu）:** 新規の Ubuntu には Node.js と npm が入っていません。`nvm`・`fnm`・`mise` などのバージョン管理ツールのように、`sudo` なしで `npm install -g` を使える方法で Ubuntu 内に Node.js 24.16 以降を入れます（詳しくは [Node.js 公式の Linux 向けダウンロード案内](https://nodejs.org/en/download)）。入れたら Ubuntu で `node -v` と `command -v node npm` を実行し、24.16 以降であることと、出力パスが `/mnt/`（Windows 側）ではなく Ubuntu 内であることを確認します。
     - **サーバーを入れてセットアップする（WSL2 の Ubuntu）:** Ubuntu の中で [Windows で使うとき](manage.md#windows-で使うとき) と [インストール](../../README.ja.md#インストール) の手順をたどり、`npm install -g alpacawork` と `alpacawork setup` まで済ませます。AI エージェントは `alpacawork setup` の必須条件ではありませんが、仕事を依頼する前に Ubuntu 内で対応する AI コマンドを入れてログインしておく必要があります（[始める前に](getting-started.md#始める前に)）。`alpacawork setup` が終わったら、表示された URL を控えて下の「つなぐ」でデスクトップ版の接続に進みます（Windows のブラウザで開く必要はありません）。

## 接続専用版を起動する

Linux では、リポジトリのルートでアプリをビルドして起動します。初回のビルドには数分かかります。

```sh
pnpm --filter @alpacawork/desktop tauri build --no-bundle
./target/release/alpacawork-desktop
```

2回目からは、`./target/release/alpacawork-desktop` だけで起動します。

macOS では [アプリをビルドして開く手順](../../apps/desktop/README.md#macos-app-bundle)（英語）に従います。

Windows 11（x64）では、アプリのビルドと起動を Windows 側で行い、サーバーは WSL2 の Ubuntu 側で動かします。

1. **Windows 側（PowerShell）:** リポジトリのルートで NSIS インストーラーをビルドします。初回のビルドには数分かかります。

   ```powershell
   pnpm --filter @alpacawork/desktop tauri build --bundles nsis
   ```

   `target/release/bundle/nsis/` に NSIS インストーラー（`*-setup.exe`）が作成されます。これを実行してインストールし、スタートメニューから **alpacawork** を起動します。
2. **Ubuntu 側（WSL2）:** スタートメニューから Ubuntu を開き、alpacawork を使う間は Ubuntu のウィンドウを開いたままにします。導入済みなら再導入は不要です。`alpacawork status` で稼働状況を確認し、止まっていれば `alpacawork start` で起動します。`alpacawork setup` が表示した URL を使うか、Ubuntu で `alpacawork workspace url` を実行して `localUrl` に出た実際の URL（例: `http://127.0.0.1:43127/`）を控えます。

アプリが起動したら、下の「つなぐ」に進みます。

## サーバー同梱版を作って入れる

この試作の対象は Linux（x64、glibc）と macOS（Apple シリコン）のみです。Windows は対象外です。

この試作が入ったコミットをチェックアウトし、リポジトリのルートで次を実行します。ビルドの途中で依存物と Node.js を取得するので、ネットワークにつながっている必要があります。

```sh
pnpm --filter @alpacawork/desktop build:preview
```

できあがったものは次の場所にあります。

- Linux: `target/release/bundle/deb/` の .deb。使う PC で `sudo apt install ./<ファイル名>.deb` を実行して入れ、アプリの一覧から起動します。
- macOS: `target/release/bundle/macos/alpacawork.app`。「アプリケーション」フォルダへ移して開きます。

アプリには、ソースと同じコミットの alpacawork サーバーと、Node.js 24 の公式版が入っています。

## この PC で使う（サーバー同梱版）

この PC にサーバーが用意されていない場合は、初回起動で「接続先の設定」が開きます。接続待ちの画面からも開けます。「この PC にサーバーを用意」を選び、「用意して接続」を押します。

- サーバーが動いていれば、そのまま使います。
- 前に入れたサーバーが止まっていれば、起動します。
- まだ無ければ、アプリに入っている Node.js、サーバー、管理スキルをあなたのユーザー用に入れ、ユーザーのサービスとして起動します。初めてのときは数分かかることがあります。

入れたサーバーは、[インストール](../../README.ja.md#インストール) の `alpacawork setup` で入れたものと同じです。データの置き場（[データの置き場と外へ送られるもの](manage.md#データの置き場と外へ送られるもの)）も、起動のしかたも変わりません。アプリを閉じても、サーバーは動き続けます。

導入に失敗したら、画面に出た文を読んで、もう一度「用意して接続」を押します。途中から続きます。別の PC のサーバーにつなぐときは、同じ画面で URL を入力します（下の「つなぐ」）。

アプリは次のことはしません。

- AI エージェントの導入とログイン。Claude Code や Codex などは、別に入れてログインしておきます（[始める前に](getting-started.md#始める前に)）。
- サーバーの自動更新と、すでにあるサーバーの入れ替え。

## 別の PC で使う

ほかの PC にサーバーを入れるときは、これまでどおり [インストール](../../README.ja.md#インストール) の npm の手順が使えます。その PC のサーバーには、下の「つなぐ」の手順で URL を入力してつなぎます。

## つなぐ

Linux・macOS で保存した URL が無いとき、アプリはこの PC で動いているサーバーを探します。Windows ではサーバーが WSL2 の Ubuntu 内で動くため「この PC に自動接続」は表示されず、初回起動で「接続先の設定」が開きます。Ubuntu で取得した URL を「サーバー URL を指定」に入力します。起動時に接続できなくても、自動で接続を試し続けます。「今すぐ再試行」で次の確認を早めたり、「接続先の設定」で URL を変えたりできます。

1. つなぐサーバーの URL を調べます。この PC のサーバーなら、ターミナル（Windows では WSL2 の Ubuntu）で次を実行し、`localUrl` の URL を使います。

   ```sh
   alpacawork workspace url
   ```

   ほかの PC のサーバーにつなぐときは、先にその PC で [スマートフォンで使う](remote.md#スマートフォンで使う) の設定を済ませ、その PC で同じコマンドを実行して `publicUrl` の URL を使います（設定するまでは空です）。
2. 「接続先の設定」で「サーバー URL を指定」を選び、URL を入力して「保存して接続」を押します。URL は `http://` か `https://` で始まり、ユーザー名やパスワードを含まないものにします。設定ウィンドウは OS の言語で表示されます（英語なら "Use a server URL"、"Save and connect"）。
3. 保存した URL は、次に起動したときも使われます。

「この PC に自動接続」（Linux・macOS）では、ポートが変わっても同じワークスペースを探し直します。入力が消えるおそれがあれば、接続を切り替える前に確認します。手入力した URL（Windows を含む）は、設定を変えるまでそのまま使います。

## 使い始めたあと

画面の使い方はブラウザと同じです。違うのは次の点です。

- 通知: プッシュ通知は届きません。アプリを開いている間は、あなたの番のタスクが画面の「確認待ち」に並びます。離れている間に知らせを受けるには、ブラウザかスマートフォンで [通知を受け取る](remote.md#通知を受け取る) 設定をします。
- スマートフォンの設定: 「設定（歯車）→ アプリ・スマホ」は、ブラウザの画面で開きます。
- 更新: npm で入れた alpacawork は [更新する](manage.md#更新する) のとおりに更新します。アプリ自体はそれでは新しくなりません。アプリを新しくするときは、リポジトリを更新してビルドからやり直します。サーバー同梱版で入れたサーバーの更新手順は未確認です。
- 再読み込みは「alpacawork → Reload」から行います。macOS では ⌘R、Linux・Windows では Ctrl+R でも操作できます。保存していない入力が消えるおそれがあれば、確認が出ます。

## つながらないとき

- 「接続先の設定」は、アプリのメニュー「alpacawork → Connection Settings…」（`Ctrl+,`）でいつでも開けます。
- Windows（WSL2）でサーバーが止まったとき（Windows を再起動したあとや、Ubuntu のウィンドウをすべて閉じたあとなど）: スタートメニューから Ubuntu を開き、ウィンドウを開いたままにします。まだつながらない場合は Ubuntu で `alpacawork start` を実行します。接続待ちの画面は自動で再試行しますが、「今すぐ再試行」（`Ctrl+R`）でもすぐ確認できます。
- Windows（WSL2）でサーバーのポートが変わったとき: Ubuntu で `alpacawork workspace url` を実行し、`localUrl` と「接続先の設定」（接続待ちの画面か「alpacawork → Connection Settings…」、`Ctrl+,`）に出ている現在の URL を見比べます。違っていれば新しい URL を入力し、「保存して接続」を押します。
- Linux・macOS で「起動中のローカルサーバーが見つかりませんでした」と出たら、`alpacawork start` でサーバーを起動して「この PC に自動接続」を選ぶか、URL を入力します。
- 「サーバーの応答を待っています」が続くときは、サーバーが動いているか確認してください。保存した URL を直すには「接続先の設定」を開きます。Linux・macOS でこの PC のサーバーに切り替えるには「この PC に自動接続」を選び、「保存して接続」を押します（Windows では代わりに Ubuntu で確認した URL を入力します）。
- 同梱の Node.js を準備できないときは、試作を作り直すか、サーバー URL を入力します。
- 導入に失敗したときは `~/.local/share/alpacawork/desktop-setup/last-error.log` に今回の原因が残ります。既存の alpacawork スキルがあるときは、ターミナルでセットアップ内容を確認するか、サーバー URL を入力します。
- 「別の準備がまだ進んでいます」と出る（サーバー同梱版）: ほかの導入が終わるのを待ってから、もう一度押します。
- 「接続先を保存しました。アプリを再起動して接続してください」と出る: アプリを閉じて、もう一度起動します。
- それでも開けないときは、ブラウザで画面を開きます。サーバー側の問題は [困ったとき](troubleshooting.md) を見ます。
