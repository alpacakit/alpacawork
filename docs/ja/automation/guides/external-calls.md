# 外部からの実行

CI やスクリプト、ほかのサービスから自動化を実行し、実行履歴の取得やタスク操作を行う手順です。例の中の `A1`・`P1` は、自分の環境にある自動化 ID とプロジェクト ID（`alpacawork task list --kind project` で確認）に置き換えて使います。

## 連携方法の選び方

| 用途 | 使う方法 |
| --- | --- |
| HTTP（受信 Webhook）で自動化を実行する | [受信 Webhook（HTTP 受信 URL）](incoming-webhook.md) |
| CLI で自動化を実行する | [CLI からの実行](#cli-からの実行)（`automation signal`） |
| AI ツール（MCP）から呼び出す | [MCP からの実行](#mcp-からの実行) |
| 外部の Node.js プログラムから呼び出す | [SDK のはじめ方](../sdk/README.md)（`@alpacakit/alpacawork-sdk`） |
| タスクの作成・依頼・待機・回答・状態確認を行う | [SDK](../sdk/README.md)・CLI・[MCP](#mcp-からの実行) |
| REST API を直接呼ぶ | 内部 HTTP API の互換性は約束していません。Node.js は [SDK](../sdk/README.md)、HTTP は [受信 Webhook](incoming-webhook.md) を使ってください |
| 自分のリポジトリで自動化を作成・登録する | [CLI での作成と更新](cli-workflow.md) |
| 自動化から外部へ送信する（送信 Webhook） | [送信 Webhook（外部への送信）](outgoing-webhook.md) |
| 実行履歴を外部から取得する | [SDK リファレンス](../sdk/reference.md#実行履歴を読む) または [実行履歴の取得](#実行履歴の取得)（CLI） |

- 外部からの実行、タスク操作、実行履歴の取得は、alpacawork と同じ PC か、[ネットワーク要件とリモート接続手順](#ネットワーク要件とリモート接続手順) を満たす別の PC から利用できます。
- 自動化の作成・有効化や、確認待ちタスクの受け入れ・差し戻しは画面または CLI で行います。

## CI からの実行手順

外部から `signal` を送信して実行できるのは、トリガーが外部呼び出し（`signal`）の自動化です。SDK・CLI・HTTP 受信 URL・MCP のいずれからも送信できます。

1. トリガーが `signal` の自動化を作成し、有効にします（[チュートリアル](../tutorial.md) または [CLI での作成と更新](cli-workflow.md)）。
2. HTTP（`curl`）または SDK の `sendHook` で呼ぶ場合は、[受信 URL の作成と送信](incoming-webhook.md#受信-url-の作成と送信) の手順で受信 URL を作成して控えます。CLI や `AlpacaworkClient` で呼ぶ場合は受信 URL は不要です。
3. alpacawork へ接続できるランナーを用意します（[ネットワーク要件とリモート接続手順](#ネットワーク要件とリモート接続手順)）。
4. 受信 URL へ POST、SDK の `sendHook`、または `automation signal` で呼び出します。
   - 受信 URL を知っていれば接続先から呼び出せるため、CI にはシークレットとして渡します。
   - 重複防止キー（`Idempotency-Key`・`--key`・`key`）には、出来事ごとに一意で再送時に変わらない値を指定します。
   - GitHub Actions でジョブの再実行を新しい呼び出しにしたい場合は `${{ github.run_id }}-${{ github.run_attempt }}` を使います（`github.run_id` だけだと再実行で同じ値になります）。
5. 応答の `receipt.status`（`accepted`・`coalesced`・`skipped`）を確認します。HTTP `204` は自動化が無効であることを意味します。実行結果の追跡は [実行履歴の取得](#実行履歴の取得) にあります。

`limits`（1 日の上限や前の回からの間隔など）の設定により、外部呼び出しも待機またはスキップになります（[config.limits](../reference/program.md#configlimits)）。

## CLI からの実行

`automation signal` で、有効な `signal` 自動化へ呼び出しを送信します。

```sh
# 同じ PC での例。別の PC では届く HTTPS の接続先に置き換える
export ALPACAWORK_SERVER=http://127.0.0.1:5499

alpacawork automation signal --automation A1 \
  --key build-42 --data '{"status":"failed"}'
```

| オプション | 必須 | 説明 |
| --- | --- | --- |
| `--automation` | 必須 | 呼び出す自動化の ID（例 `A1`） |
| `--key` | 任意 | 重複防止キー（1〜512 文字）。再送時は同じキーと同じ JSON を渡す |
| `--data` | 任意 | 渡す JSON（64 KiB まで、入れ子 8 段まで）。省略時は `null` |

- 成功時は標準出力に JSON を返します（形式は [受付結果](incoming-webhook.md#受付結果) と同じ）。終了コード `0` でも `receipt.status` が `skipped` の場合は処理がスキップされています。
- 重複照合と 1 分の受付上限は [受信 Webhook](incoming-webhook.md#重複防止と上限) と共有されます。`--key` を省略すると `--op-id`（省略時は自動生成 UUID）が重複判定に使われ、`event.items[].key` は `null` になります。
- エラー時は終了コードが `0` 以外になり、標準エラーに JSON が出ます。`error.retry` の意味は [エラー出力と error.retry](../reference/cli.md#エラー出力と-errorretry) を参照してください。
- 人・コーディネーター・同じプロジェクトのタスク AI が送信できます（自動化が作ったタスクの AI は不可）。

Node.js からは通常 [SDK](../sdk/README.md) を使います。CLI を子プロセスから呼ぶ場合の例です。

```js
import { execFileSync } from 'node:child_process';

const reply = JSON.parse(execFileSync('alpacawork', [
  'automation', 'signal', '--automation', 'A1',
  '--key', 'node-build-42', '--data', JSON.stringify({ status: 'failed' }),
], { encoding: 'utf8' }));

console.log(reply.receipt.status);
```

## MCP からの実行

MCP は初期状態では無効です。次のコマンドで有効にします。

```sh
alpacawork setup --mcp on
```

有効にすると、MCP クライアントは HTTP の `/mcp` に接続するか、`alpacawork mcp` を標準入出力の中継として起動できます。

外部の MCP クライアントからは `automation signal`・`task get`・`task request` などを呼び出せます。受信 URL を取得する `automation hook get` と、今すぐ 1 回実行する `automation run now` は MCP からは使えないため、自分の端末から CLI で実行します。

## ネットワーク要件とリモート接続手順

受信 URL・SDK・CLI・MCP は、いずれも alpacawork と同じ PC から利用できます。別の PC から呼び出すには、Tailscale Serve などで設定した非公開の HTTPS ホストへ接続できる必要があります。サーバー全体のインターネット公開はサポート対象外です。

Tailscale を使って別の PC や CI から接続する手順です。

1. alpacawork を動かす PC と呼び出し側の PC（CI ランナーなど）を、同じ Tailscale のネットワーク（tailnet）に参加させます。
2. alpacawork を動かす PC で `alpacawork workspace url` を実行します。`publicUrl` に HTTPS の URL が出ており、呼び出し側から到達できるなら手順 5 へ進みます（[スマートフォンで使う](../../remote.md#スマートフォンで使う) を済ませていれば設定済みのことがあります）。
3. `tailscale serve status` で HTTPS の入口を確認します。なければ、`alpacawork workspace url` の `localUrl` のポートを使い、次を実行して入口を作成します（Linux では `sudo` が必要なことがあります）。

```sh
tailscale serve --bg --https=443 http://127.0.0.1:<ポート>
```

4. 出力された HTTPS URL から `https://` と末尾の `/` を除いた小文字のホスト名（例 `work.example.ts.net`、ポートがあればポートも含む）を `alpacawork setup` に渡します（[コマンド](../../reference.md#コマンド)）。サーバーが再起動します。

```sh
alpacawork setup --yes --public-host work.example.ts.net
```

5. 呼び出し側へ接続先を渡します。
   - HTTP（`curl` や SDK の `sendHook`）: alpacawork を動かす PC の自分の端末で `alpacawork automation hook get --automation A1` を実行し、返った受信 URL を渡します。
   - CLI または SDK の `AlpacaworkClient`: 手順 2 または 4 の `https://<ホスト名>` を渡します。

別の PC で CLI を使うには Node.js 24.16 以降を用意して CLI を入れます（導入の詳細は [はじめかた](../../getting-started.md)）。稼働中のサーバーへ接続するだけなら、その PC で `alpacawork setup` は不要です。

```sh
npm install -g alpacawork
alpacawork --server https://work.example.ts.net automation get --automation A1
```

- `--server` にはスキーム・ホスト・必要ならポートまでを指定します（`/hooks/...` やクエリは付けません）。`ALPACAWORK_SERVER` でも指定でき、`--server` が優先されます。
- GitHub が用意する標準ランナーからは非公開ホストへ届きません（[GitHub の説明](https://docs.github.com/en/actions/concepts/runners/private-networking)）。[Tailscale 公式の GitHub Action](https://tailscale.com/docs/integrations/github/github-action)（`tailscale/github-action`）で tailnet に参加させるか、接続できる場所に置いたセルフホストランナーを使います。
- GitHub のクラウド側 Webhook から非公開 URL へ直接は届きません。受け取る場合は別途中継で署名を検証して非公開ネットワーク内の受信 URL へ転送します（alpacawork に中継機能はありません）。

## 実行履歴の取得

CLI で自動化の実行履歴を JSON として取得できます。Node.js からは [SDK](../sdk/reference.md#実行履歴を読む) でも取得できます。

```sh
alpacawork automation run list --automation A1 --limit 1
alpacawork automation run get --automation A1 --number 1
```

オプションと出力の仕様は [CLI コマンド](../reference/cli.md#テスト実行履歴) を参照してください。

### 呼び出しに対応する回の検索

受信 URL と `automation signal` の応答には実行番号（`number`）が含まれません。

- `receipt.status` が `accepted` の場合: `automation run list --automation A1` で `event.ref` が `receipt.id` と一致する行を探し、その `number` を使います（受付後にスキップされて既存履歴にまとまると一致する行が残らないことがあります）。
- `coalesced` の場合: `receipt.id` はまとめ先の `event.ref` とは異なります。送信した `--key`（または `Idempotency-Key`）と `automation run get` の `event.items[].key` を照合します（`items` は最新 20 件まで）。

呼び出しごとの結果を確実に受け取りたい場合は、呼び出し本文と `destinations.send` の送信本文の両方に同じ照合用 ID を入れて外部へ送り返す構成が使えます（[送信コードの例](outgoing-webhook.md#送信コードの例)）。

### 実行状態の確認

`runs[]` や `run` の `state` と `finishedAt` で進行状況を確認します。終了すると `finishedAt` に時刻が入ります。`state` の値と意味は [実行の状態](../sdk/reference.md#実行の状態automationrunstate) にあります。

- `run` の要約は `summary`、詳細な報告は `run get` の `run.report`、失敗の詳細は `error`・`reason` に入ります。
