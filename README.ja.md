<p align="center">
  <a href="README.md">English</a> · <b>日本語</b> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.es.md">Español</a> · <a href="README.pt-BR.md">Português (Brasil)</a>
</p>

<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/wordmark-dark.png">
    <img src="docs/images/wordmark.png" alt="alpacawork" width="380">
  </picture>
</h1>

<h3 align="center">Claude Code や Codex など、対応する AI をひとつのチャットから使えます。</h3>

<p align="center">
  頼みごとを書くと、PC の Claude Code や Codex などの AI エージェントが仕事を分けて同時に進めます。<br/>
  あなたは AI からの質問に答えて、できあがりを確かめます。スマートフォンからも使えます。
</p>

<p align="center">
  <a href="#インストール"><b>インストール</b></a> ·
  <a href="#デスクトップアプリ"><b>デスクトップアプリ</b></a> ·
  <a href="docs/ja/getting-started.md">はじめかた</a> ·
  <a href="docs/ja/concept.md">考え方</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/alpacawork"><img alt="npm" src="https://img.shields.io/npm/v/alpacawork?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark-ja.gif">
    <img src="docs/images/hero-ja.gif" alt="1つの入力欄に書いた依頼を窓口の AI が受け、自社サイト・アプリ開発・マーケティングの3つのプロジェクトにタスクを作り、それぞれに opus · high や gpt-5 · high などの AI を付けて進める。1つのタスクが質問し、答えるとすべて終わる" width="640">
  </picture>
</p>

## alpacawork とは

alpacawork は、AI を連携させて仕事を進めるツール（タスクベースの AI オーケストレーションツール）です。いつもの Claude Code や Codex を1つのチャット欄から使えます。

チャット欄で窓口の AI（コーディネーター）に頼むと、進み具合を確認し、責任者の AI に指示を送ります。タスク分けや責任者への指示も任せられます。

<p align="center">
  <img src="docs/images/demo-dark-ja.gif" alt="左に流れの図、右に本物の画面。入力欄に書いた依頼を窓口の AI がタスクにし、3つの案に別々の AI（Claude と Codex）を付けて同時に進める。途中の変更も同じ入力欄から責任者の AI に届く。利用上限で止まった AI は別の AI に替わって記録から続け、会話が長くなると自動で圧縮し、さらに伸びたら新しい会話で続ける。質問には案を選んで答え、スマートフォンで右へスワイプして完了にする" width="800">
</p>

### 頼む

- 頼みごとも途中の変更も、1つの入力欄に書くだけ。[複数のプロジェクト](docs/ja/projects.md#プロジェクトを増やす)にまたがって頼めます。
- 「案を3つ、別々のモデルで」のように、[進め方も言葉で](docs/ja/concept.md#進め方は言葉で伝える)伝えられます。
- いまのログインと `CLAUDE.md`・スキル・MCP のまま使えます。[Copilot や pi にも対応](docs/ja/projects.md#使う-ai)。
- スキルを2つ足すと、AI が[ブラウザやアプリを操作](docs/ja/browser-and-desktop.md)できます。たとえば作った画面を自分で確かめます。

### 進む

- 仕事の単位は会話ではなく[タスク](docs/ja/concept.md#仕事は会話ではなくタスクを単位に進む)。AI や会話を替えても、経緯と結果はタスクに残ります。
- 上限やエラーで止まっても、[別の AI に替えて続きから](docs/ja/guide.md#止まったタスク)再開できます。
- 会話を重ねると[精度が落ちる](https://arxiv.org/abs/2505.06120)ので、AI が自分で圧縮するか、新しい会話で仕切り直します。

### 確かめる

- AI が決められないことは、選択肢とおすすめ付きの[質問](docs/ja/guide.md#質問に答える)で届きます。
- 質問や[報告](docs/ja/guide.md#報告を確かめる)には、直した後の画面や操作の動画も付くので、見て判断できます。
- 依頼も回答も確認も、[スマートフォン](docs/ja/remote.md#スマートフォンで使う)からできます。回答と確認は[スワイプ](docs/ja/guide.md#スマートフォンでは)で進みます。

## インストール

デスクトップアプリで入れるときは、[デスクトップアプリ](#デスクトップアプリ) に進みます。

PC の Claude Code や Codex に、次の文を貼り付けます。AI が alpacawork をインストールし、セットアップの画面の URL を伝えます。ふつうはブラウザでも開きます。

```text
次のドキュメントをダウンロードして全文を読み、その手順に従ってこの PC に alpacawork をインストールしてください。
https://raw.githubusercontent.com/alpacakit/alpacawork/main/skills/alpacawork/references/setup.md
```

コマンドで入れるときは、[Node.js](https://nodejs.org/ja/download) 24.24 以降を入れてから、ターミナルで次の2行を順に実行します。セットアップは、設定する内容を表示し、Enter を押すと始まります。Windows では、先に [Windows で使うとき](docs/ja/manage.md#windows-で使うとき) を読みます。

```sh
npm install -g alpacawork
alpacawork setup
```

動作環境は macOS（Apple シリコン）、Linux（x64）、Windows（x64。alpacawork 0.2.0 以降）です。入れたあとは [はじめかた](docs/ja/getting-started.md) に沿って、最初の1件を頼みます。

### デスクトップアプリ

デスクトップアプリは、alpacawork を専用のウィンドウで開きます。この PC に alpacawork がまだ無ければ、アプリがインストールします。別の PC の alpacawork にも接続できます。

1. この PC で AI を動かすなら、先に Claude Code や Codex などの AI エージェントを入れて、CLI でサインインしておきます（[AI ごとに要るもの](docs/ja/projects.md#使う-ai)）。alpacawork に要る Node.js は、アプリが入れます。
   - Windows: AI エージェントを WSL ではなく Windows に直接入れます。ユーザーフォルダ全体を OneDrive などで同期している PC には、alpacawork をインストールできません。その PC では、アプリから [別の PC で AI を動かす](docs/ja/server.md) 方法を使います。
2. PC に合うファイルをダウンロードします。リンクからは、いつも一番新しいバージョンが届きます。

   Ubuntu、Debian: ダウンロードフォルダに同じ名前の古いファイルがあれば、先に消します。

   | お使いの PC | ダウンロード |
   |---|---|
   | Mac（Apple シリコン） | [alpacawork-mac-arm64.dmg](https://github.com/alpacakit/alpacawork/releases/latest/download/alpacawork-mac-arm64.dmg) |
   | Windows（x64） | [alpacawork-win-x64.exe](https://github.com/alpacakit/alpacawork/releases/latest/download/alpacawork-win-x64.exe) |
   | Ubuntu、Debian（x64） | [alpacawork-linux-amd64.deb](https://github.com/alpacakit/alpacawork/releases/latest/download/alpacawork-linux-amd64.deb) |

3. アプリを入れて開きます。
   - Mac: ダウンロードしたファイルを開き、出てきた画面で alpacawork を「Applications」（アプリケーション）フォルダへドラッグします。その後、そのフォルダから alpacawork を開きます。
   - Windows: ダウンロードしたファイルを実行します。Windows 版のアプリには署名が無いため、「Windows によって PC が保護されました」と出ることがあります。出たら、「詳細情報」→「実行」を選びます。その後、スタートメニューから alpacawork を開きます。
   - Ubuntu、Debian: ファイルをダウンロードフォルダに保存した状態で、ターミナルで次を実行します。その後、アプリの一覧で alpacawork を開きます。

     ```sh
     sudo apt install "$(xdg-user-dir DOWNLOAD)"/alpacawork-linux-amd64.deb
     ```

4. この PC に alpacawork がまだ無ければ、アプリを開くと、AI をどの PC で動かすかを選ぶ画面が出ます。
   - この PC: 「この PC で AI を動かす」を選びます。セットアップの画面が開いたら、はじめかたの [セットアップの画面を進める](docs/ja/getting-started.md#3-セットアップの画面を進める) から続けます。
   - 別の PC: [別の PC で AI を動かす](docs/ja/server.md) に沿って、その PC の準備をしてからつなぎます。

alpacawork 本体、アプリ、アプリの設定の消し方は [アンインストールする](docs/ja/manage.md#アンインストールする) にあります。

### 画面を開く

ブラウザで画面を開く場合、Claude Code か Codex で次のように頼みます（Codex では `$alpacawork`）。

```text
/alpacawork 画面を開いて
```

ターミナルなら `alpacawork open` でも開けます。

## 知っておくこと

- **無料です（MIT License）。** AI の利用料は、お使いの Claude Code や Codex などの契約のとおりです。
- **あなたの PC で動きます。** 使っている間は PC を起動したまま、スリープしない設定にします。
- **AI エージェントは実行中に止まってツールの許可を求めません。** Claude Code は `bypassPermissions`、Codex は `danger-full-access` で起動します。OpenCode は自身のツールの許可設定に従います。既定では多くの操作を確認なしで行い、実行中に確認が必要な操作は断ります。やってほしくないことや、確認してほしいことは、[プロジェクト方針](docs/ja/projects.md#プロジェクト方針) に書けます。
- **タスクや会話、成果のファイルは PC に保存されます。** alpacawork の開発元が、これらを外部サーバーに送信することはありません。AI への指示や AI が読んだ内容は、各 AI エージェントを直接使う場合と同じように、AI の提供元へ送られます（[詳しいデータの扱い](docs/ja/manage.md#データの置き場と外へ送られるもの)）。

## ドキュメント

- [はじめかた](docs/ja/getting-started.md) — 入れて、1件頼んで、確かめるまで
- [ドキュメントの入口](docs/ja/README.md) — 使いかた、設定、困ったときなど、全ページの一覧
- 不具合の報告は [Issues](https://github.com/alpacakit/alpacawork/issues) へお願いします
- リリースのお知らせは、X の [@codemafia0000](https://x.com/codemafia0000) で発信しています

## ライセンス

[MIT License](LICENSE)。alpacawork-betterreport スキルに同梱している [@resvg/resvg-wasm](https://www.npmjs.com/package/@resvg/resvg-wasm) は [Mozilla Public License 2.0](skills/alpacawork-betterreport/scripts/vendor/resvg-wasm/LICENSE) です。
