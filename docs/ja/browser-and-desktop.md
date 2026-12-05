# ブラウザとアプリを AI に操作させる

alpacawork の AI は、そのままではブラウザやデスクトップのアプリを操作しません。次の2つのスキルを入れると、AI がページやアプリの画面を読み、押し、入力できるようになります。作った画面を AI が自分で確かめたり、サイトやアプリでの作業を任せたりするときに使います。

| スキル | できること | 出どころ |
|---|---|---|
| agent-browser | ブラウザでページを開いて読み、押し、入力し、画面を撮る | [vercel-labs/agent-browser](https://github.com/vercel-labs/agent-browser)（npm の [agent-browser](https://www.npmjs.com/package/agent-browser)） |
| agent-desktop | PC のアプリの画面を読み、押し、入力する | [vercel-labs/agent-desktop](https://github.com/vercel-labs/agent-desktop)（npm の [agent-desktop](https://www.npmjs.com/package/agent-desktop)） |

どちらも Vercel Labs が Apache-2.0 で公開しているもので、alpacawork の一部ではありません。

## 入れる

セットアップの画面の3つ目のステップでチェックを入れて「（数）個のスキルをインストール」を押すか、あとから 設定 → おすすめスキル の「インストール」を押します。セットアップでは、どちらも最初はチェックが入っていません。

インストールでは、次の順に行います。

1. コマンドを入れる: `npm install --global agent-browser`（または `agent-desktop`）
2. agent-browser だけ、操作に使うブラウザ（Chrome for Testing）を `~/.agent-browser/browsers` に取得する: `agent-browser install`
3. スキルを `~/.agents/skills` に置き、Claude Code があれば `~/.claude/skills` からリンクする

画面では、スキルとコマンドの両方がそろったときに「インストール済み」と出ます。設定 → おすすめスキル の「更新する」は、コマンドも最新にします。

ターミナルで入れるときは、次のとおりです。

```sh
npm install --global agent-browser
agent-browser install
npx skills add vercel-labs/agent-browser -g

npm install --global agent-desktop
npx skills add https://github.com/vercel-labs/agent-desktop --skill agent-desktop -g
```

## 使う前に

- **Mac で agent-desktop を使うとき:** 「システム設定 → プライバシーとセキュリティ」の「アクセシビリティ」の許可が要ります。画面を撮るには「画面収録」の許可も要ります。許可は agent-desktop を起動したアプリに付くので、ターミナルからではなく、alpacawork の入力欄で「agent-desktop の許可の案内を出して」と頼み、開いた案内に沿って許可します。
- **Linux で agent-desktop を使うとき:** デスクトップにログインしている間だけ使えます。`agent-desktop status` の `supported_surfaces` が空なら、アプリの画面を読めていません。
- **Linux で agent-browser のブラウザが起動しないとき:** `agent-browser install --with-deps` で、ブラウザが要るシステムのライブラリも入れます（sudo を使います）。`agent-browser doctor` で原因を確かめられます。
- Windows（WSL2）では試していません。

## 気をつけること

- alpacawork の AI は、実行中に許可を求めずに操作します。ブラウザやアプリでしてほしくないこと（買い物、送信、削除など）は、[プロジェクト方針](projects.md#プロジェクト方針)に書いてください。
- agent-browser は、ふだんの Chrome とは別のブラウザで開き、ふだんのログイン状態は使いません。ただし AI に Chrome のプロフィールを使うよう頼むと（`--profile`）、そのプロフィールでログインしているすべてのサイトに AI が入れます。
- agent-desktop は、画面に出ているアプリの中身を読みます。私的な内容が出ていると、AI の提供元へ送られ、タスクのファイルに残ることがあります。
- 撮った画面や読んだ中身は、タスクのファイルや会話の記録に残ります。

## 消す

alpacawork をアンインストールしても、この2つは消えません。ターミナルで次を実行します。

```sh
npm uninstall --global agent-browser agent-desktop
rm -rf ~/.agents/skills/agent-browser ~/.agents/skills/agent-desktop
rm -f ~/.claude/skills/agent-browser ~/.claude/skills/agent-desktop
rm -rf ~/.agent-browser ~/.agent-desktop   # 取得したブラウザと、道具が残した設定や状態
```

Mac でアクセシビリティや画面収録を許可していたら、システム設定のそれぞれの一覧から外します。
