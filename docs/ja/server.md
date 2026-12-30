# 別の PC で AI を動かす

AI に作業させる alpacawork を、ふだん使う PC とは別の PC（画面の無い Linux など）に置きます。ふだん使う PC では、アプリからそこにつなぎます。スマートフォンからも同じ所を開けます。

## 1. 両方の PC に Tailscale を入れる

AI を動かす PC と、ふだん使う PC の両方に [Tailscale](https://tailscale.com/)（個人利用は無料）を入れ、同じアカウントでログインします。離れた所からも、自分の端末だけでつなぐためです。

## 2. AI を動かす PC に入れる

その PC の Claude Code か Codex に、次の文を貼ります。AI が alpacawork を入れ、ほかの端末からつなぐ準備をして、最後につなぐアドレスを伝えます。

```text
次の手順書を読み、この PC に alpacawork を入れて、別の PC の alpacawork アプリからつなげるようにしてください。最後に、つなぐアドレスを教えてください。
https://raw.githubusercontent.com/alpacakit/alpacawork/main/skills/alpacawork/references/setup.md
```

自分で入れるときは、Node.js 24.24 以降を入れて `npm install -g alpacawork` と `alpacawork setup` を実行し、ほかの端末からつなぐ準備は[セットアップの手順書の「Connect」](../../skills/alpacawork/references/setup.md#connect)に沿って進めます。

## 3. アプリでつなぐ

ふだん使う PC でアプリを開き、「別の PC で動いている AI に接続する」を選び、伝えられたアドレス（`https://my-pc.example.ts.net` のような形）を入れます。初回の設定はアプリの中で進みます。

## つながらないとき

AI を動かす PC が起きているか（スリープしていないか）、両方の PC が同じアカウントで Tailscale にログインしているかを確かめます。それでもつながらないときは、[困ったとき](troubleshooting.md)を見ます。
