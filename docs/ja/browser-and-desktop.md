# ブラウザとアプリを AI に操作させる

alpacawork の AI は、そのままではブラウザやデスクトップのアプリを操作しません。次の2つのスキルを入れると、AI がページやアプリの画面を読み、押し、入力できるようになります。作った画面を AI が自分で確かめたり、サイトやアプリでの作業を任せたりするときに使います。

| スキル | できること | 出どころ |
|---|---|---|
| agent-browser | ブラウザでページを開いて読み、押し、入力し、画面を撮る | [vercel-labs/agent-browser](https://github.com/vercel-labs/agent-browser)（npm の [agent-browser](https://www.npmjs.com/package/agent-browser)） |
| agent-desktop | PC のアプリの画面を読み、押し、入力する | [vercel-labs/agent-desktop](https://github.com/vercel-labs/agent-desktop)（npm の [agent-desktop](https://www.npmjs.com/package/agent-desktop)） |

どちらも Vercel Labs が Apache-2.0 で公開しているもので、alpacawork の一部ではありません。

## 入れる

セットアップの画面の3つ目のステップでチェックを入れて「（数）個のスキルをインストール」を押すか、あとから 設定 → おすすめスキル の「インストール」を押します。セットアップでは、どちらも最初はチェックが入っていません。

インストールでは、ターミナルで次を順に実行するのと同じことをします。スキルは `~/.agents/skills` に置かれ、Claude Code があれば `~/.claude/skills` からリンクされます。

```sh
npm install --global agent-browser
npx skills add vercel-labs/agent-browser -g

npm install --global agent-desktop
npx skills add https://github.com/vercel-labs/agent-desktop --skill agent-desktop -g
```

スキルとコマンドの両方がそろうと、インストールが済んだことになります。設定 → おすすめスキル の「更新する」は、コマンドも最新にします。設定に出る「最新」の日付はスキルのものです。コマンドだけ新しい版が出たときは、ターミナルで `npm install --global agent-browser`（または `agent-desktop`）を実行します。

## 頼み方

入れたあとは、ふだんどおり頼みます。AI は、ブラウザやアプリの操作が要る作業でスキルを使います。確実に使わせたいときは、依頼に「ブラウザで開いて確かめて」のように書きます。

## 使う前に

- **agent-browser が使うブラウザ:** PC に入っている Chrome を使います。無いときは、ターミナルで `agent-browser install` を実行すると、操作用のブラウザ（Chrome for Testing）を `~/.agent-browser/browsers` に取得し、以後はそちらを使います。Ubuntu 23.10 以降では、取得したブラウザが OS の制限で起動しないことがあります。そのときは Chrome を入れて、`~/.agent-browser/browsers` を消します。起動しない原因は `agent-browser doctor` で確かめられ、足りないシステムのライブラリは `agent-browser install --with-deps` で入ります（sudo を使います）。
- **Mac で agent-desktop を使うとき:** 「システム設定 → プライバシーとセキュリティ」の「アクセシビリティ」の許可が要ります。画面を撮るには「画面収録」の許可も要ります。許可は agent-desktop を起動したアプリに付くので、ターミナルからではなく、alpacawork の入力欄で「agent-desktop の許可の案内を出して」と頼み、開いた案内に沿って許可します。
- **Linux で agent-desktop を使うとき:** デスクトップにログインしている間だけ使えます。`agent-desktop status` の `supported_surfaces` が空なら、アプリの画面を読めていません。
- Windows（WSL2）では試していません。

## 気をつけること

- alpacawork の AI は、実行中に許可を求めずに操作します。ブラウザやアプリでしてほしくないこと（買い物、送信、削除など）は、[プロジェクト方針](projects.md#プロジェクト方針)に書いてください。
- agent-browser は、ふだんの Chrome とは別のブラウザで開き、ふだんのログイン状態は使いません。ただし AI に Chrome のプロフィールを使うよう頼むと（`--profile`）、そのプロフィールでログインしているすべてのサイトに AI が入れます。
- agent-desktop は、開いているアプリの中身を読みます。
- 撮った画面や読んだ中身は、AI の提供元へ送られ、タスクのファイルや会話の記録に残ります。私的な内容があれば、それも含まれます。

## 消す

alpacawork をアンインストールしても、この2つは消えません。消すほうの行を、ターミナルで実行します。

```sh
# agent-browser
npm uninstall --global agent-browser
rm -rf ~/.agents/skills/agent-browser
rm -f ~/.claude/skills/agent-browser

# agent-desktop
npm uninstall --global agent-desktop
rm -rf ~/.agents/skills/agent-desktop
rm -f ~/.claude/skills/agent-desktop
```

取得したブラウザと、コマンドが残した設定や状態も消すときは、`rm -rf ~/.agent-browser` または `rm -rf ~/.agent-desktop` を実行します。

Mac でアクセシビリティや画面収録を許可していたら、システム設定のそれぞれの一覧から外します。
