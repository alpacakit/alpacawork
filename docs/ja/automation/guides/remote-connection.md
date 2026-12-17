# リモート接続の設定

別の PC や CI ランナーから、受信 Webhook・SDK・CLI・MCP で alpacawork サーバーへ接続するための設定手順です。

## ネットワーク要件

- 受信 URL・SDK・CLI・MCP は、いずれも alpacawork と同じ PC から利用できます。
- 別の PC や CI から接続するには、Tailscale Serve などで設定した非公開の HTTPS ホストへ接続できる必要があります。
- サーバー全体のインターネット公開はサポート対象外です。

## Tailscale Serve と `--public-host` の設定

Tailscale を使って別の PC や CI から接続する手順です。

1. alpacawork を動かす PC と呼び出し側の PC（CI ランナーなど）を、同じ Tailscale のネットワーク（tailnet）に参加させます。
2. alpacawork を動かす PC で `alpacawork workspace url` を実行し、`status` が `'serving'` であることを確認します。`status` が `'unavailable'` や `'unverified'` で `localUrl`・`publicUrl` が両方 `null` の場合は起動中のサーバーを確認できていないため、先に `alpacawork status` や `alpacawork start` でサーバーが稼働していることを確認します。`status: 'serving'` で `publicUrl` に HTTPS の URL が出ており、呼び出し側から接続できるなら手順 5 へ進みます（[スマートフォンで使う](../../remote.md#スマートフォンで使う) を済ませていれば設定済みのことがあります）。
3. `tailscale serve status` で HTTPS の入口を確認します。なければ、手順 2 で `status: 'serving'` のときに出た `localUrl` のポート番号（既定は `5499`）を `PORT` に入れ、次を実行して入口を作成します（Linux では `sudo` が必要なことがあります）。

```sh
PORT=5499
tailscale serve --bg --https=443 "http://127.0.0.1:${PORT}"
```

4. 出力された HTTPS URL から `https://` と末尾の `/` を除いた小文字のホスト名（例 `work.example.ts.net`、ポートがあればポートも含む）を `alpacawork setup` に渡します（[コマンド](../../reference.md#コマンド)）。サーバーが再起動します。

```sh
alpacawork setup --yes --public-host work.example.ts.net
```

5. 呼び出し側へ接続先を渡します。
   - HTTP（`curl` や SDK の `sendHook`）: alpacawork を動かす PC の自分の端末で `alpacawork automation hook get --automation A3`（`A3` は対象の自動化 ID）を実行し、返った受信 URL を渡します。
   - CLI・MCP・SDK の `AlpacaworkClient`: 手順 2 または 4 の `https://work.example.ts.net`（設定した HTTPS オリジン）を渡します。

## 別の PC から CLI を使う

別の PC で CLI を使うには Node.js 24.16 以降を用意して CLI を入れます（導入の詳細は [はじめかた](../../getting-started.md) にあります）。稼働中のサーバーへ接続するだけなら、その PC で `alpacawork setup` は不要です。

```sh
npm install -g alpacawork
alpacawork --server https://work.example.ts.net automation list
```

- `--server` にはスキーム・ホスト・必要ならポートまでを指定します（`/hooks/...` やクエリは付けません）。環境変数 `ALPACAWORK_SERVER` でも指定でき、`--server` が優先されます。

## CI ランナーと GitHub Webhook の注意点

- GitHub が用意する標準ランナーからは非公開ホストへ接続できません（[GitHub の説明](https://docs.github.com/en/actions/concepts/runners/private-networking)）。[Tailscale 公式の GitHub Action](https://tailscale.com/docs/integrations/github/github-action)（`tailscale/github-action`）で tailnet に参加させるか、接続できる場所に置いたセルフホストランナーを使います。
- GitHub のクラウド側 Webhook から非公開 URL へ直接は接続できません。受け取る場合は別途中継で署名を検証して非公開ネットワーク内の受信 URL へ転送します（alpacawork に中継機能はありません）。
