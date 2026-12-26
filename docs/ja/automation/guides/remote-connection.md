# リモート接続の設定

別の PC や CI ランナーから、受信 Webhook・SDK・CLI・MCP で alpacawork サーバーへ接続する設定手順です。同じ PC 内から使うときは設定不要です。サーバー全体のインターネット公開はサポート対象外で、Tailscale Serve などの非公開 HTTPS ホストを使います。GitHub の標準ランナーを使う場合は、先に [CI ランナーと GitHub Webhook の注意点](#ci-ランナーと-github-webhook-の注意点) を確認してください。

## Tailscale Serve と `--public-host` の設定

あらかじめ、alpacawork を動かす PC と呼び出し側（別の PC や CI ランナー）の両方に Tailscale を入れておきます。

1. alpacawork を動かす PC と呼び出し側を、Tailscale の同じネットワーク（tailnet）に参加させます。
2. alpacawork を動かす PC で `alpacawork workspace url` を実行し、`status` が `'serving'` であることを確認します。
   - `localUrl` と `publicUrl` が両方 `null` のときは、`alpacawork start` でサーバーを起動してからやり直します。
   - `publicUrl` にすでに HTTPS URL が出ていて、呼び出し側が手順 1 の同じネットワークにいるなら、手順 5 へ進みます（つながるかは手順 6 で確かめます。[スマートフォンで使う](../../remote.md#スマートフォンで使う) を済ませていれば設定済みのことがあります）。
3. `tailscale serve status` で HTTPS の入口を確認します。
   - すでに HTTPS の入口があり、転送先が手順 2 の `localUrl` のとき: そこに出ている URL を手順 4 で使います。
   - 入口が無いとき: 手順 2 の `localUrl` のポート番号（既定 `5499`）を `PORT` に入れて入口を作ります（Linux では `sudo` が必要なことがあります）。
   - HTTPS の 443 番を別の転送先が使っているとき: `--https=8443` のように別のポートにし、手順 4 のホスト名にもそのポートを含めます。

   ```sh
   PORT=5499
   tailscale serve --bg --https=443 "http://127.0.0.1:${PORT}"
   ```

4. 出力された HTTPS URL から `https://` と末尾の `/` を除いた小文字のホスト名を `alpacawork setup` に渡します（例 `work.example.ts.net`、[コマンド](../../reference.md#コマンド)）。ポート番号があるときはポートも含めます。サーバーが再起動します。

   ```sh
   alpacawork setup --yes --public-host work.example.ts.net
   ```

5. 呼び出し側へ接続先を渡します。

   | 呼び出し方法 | 渡す値 |
   | --- | --- |
   | HTTP（`curl`・SDK の `sendHook`） | alpacawork を動かす PC の自分の端末で `alpacawork automation hook get --automation A3`（`A3` は自分の自動化の ID に置き換える）を実行して取得した受信 URL（未作成なら先に [受信 URL の作成と送信](incoming-webhook.md#受信-url-の作成と送信) で作る） |
   | CLI・MCP・SDK の `AlpacaworkClient` | 手順 2 の `publicUrl`、または手順 3 で確かめた HTTPS の URL（末尾の `/` は除く。例 `https://work.example.ts.net`）。MCP の HTTP 接続ではその後ろに `/mcp` を付ける |

6. 呼び出し側からつながることを確認します。呼び出し側で `alpacawork --server https://work.example.ts.net automation list` を実行して一覧が返るか確かめます（CLI が無ければ [別の PC から CLI を使う](#別の-pc-から-cli-を使う) の手順で入れて試すか、受信 URL へ送って（[HTTP POST で送る](incoming-webhook.md#3-http-post-で送る)）応答を確認します。受信 URL へ送ると、有効な自動化は実際に動きます）。

つながらないときは、次の順に確認します。

1. 両方の PC で `tailscale status` を実行し、互いが一覧に出ているか（手順 1）。
2. alpacawork を動かす PC で `tailscale serve status` を実行し、転送先が `localUrl` になっているか（手順 3）。
3. `alpacawork workspace url` の `publicUrl` が、呼び出し側へ渡した URL と同じか（手順 4）。

## 別の PC から CLI を使う

Node.js 24.16 以降を用意して CLI を入れます（[はじめかた](../../getting-started.md)）。接続するだけなら、その PC で `alpacawork setup` は不要です。

```sh
npm install -g alpacawork
alpacawork --server https://work.example.ts.net automation list
```

`--server` にはスキーム・ホスト・必要ならポートまでを指定します。`/hooks/...` やクエリは付けません。環境変数 `ALPACAWORK_SERVER` でも指定でき、`--server` が優先されます。

## CI ランナーと GitHub Webhook の注意点

- GitHub の標準ランナーからは非公開ホストへ接続できません（[GitHub の説明](https://docs.github.com/en/actions/concepts/runners/private-networking)）。[Tailscale 公式の GitHub Action](https://tailscale.com/docs/integrations/github/github-action)（`tailscale/github-action`）で tailnet に参加させるか、接続できるセルフホストランナーを使います。
- GitHub のクラウド側 Webhook から非公開 URL へ直接は接続できません。受け取る場合は別途中継で署名を検証し、非公開ネットワーク内の受信 URL へ転送します。alpacawork に中継機能はありません。
