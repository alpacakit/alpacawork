# 外部からの実行

CI やスクリプト、ほかのサービスから自動化を実行し、実行履歴を取得する方法です。コマンド例の `A1`・`P1` は、自分の alpacawork にある自動化とプロジェクトの ID に置き換えて使います。プロジェクト ID は `alpacawork task list --kind project` で調べます（[CLI での作成と有効化](README.md#cli-での作成と有効化)）。

## 連携方法の一覧

| 用途 | 方法 |
| --- | --- |
| HTTP（受信 Webhook）で自動化を実行する | [受信 Webhook（HTTP 受信 URL）](incoming-webhook.md) |
| CLI で自動化を実行する | [CLI からの実行](#cli-からの実行)（`automation signal`） |
| AI ツール（MCP）から呼び出す | [MCP からの実行](#mcp-からの実行) |
| 外部プロジェクトから SDK を `import` して呼び出す | [SDK（ベータ）](sdk.md)（`@alpacakit/alpacawork-sdk`） |
| REST API で呼び出す | HTTP API を直接呼ぶ形の互換性は約束しない。Node.js からは [SDK（ベータ）](sdk.md)、HTTP からの呼び出しには [受信 URL](incoming-webhook.md) を使う |
| 自分のリポジトリで自動化を作成・登録する | [CLI での作成と有効化](README.md#cli-での作成と有効化) |
| 自動化から外部へ送信する（送信 Webhook） | [送信 Webhook（外部への送信）](outgoing-webhook.md) |
| 実行履歴を外部から取得する | [SDK（ベータ）](sdk.md#実行の履歴と結果を読む) または [実行履歴の取得](#実行履歴の取得)（CLI） |

- 外部からの実行と実行履歴の取得は、alpacawork と同じ PC か、[ネットワーク要件とリモート接続手順](#ネットワーク要件とリモート接続手順) を満たす別の PC から利用できます。
- 自動化の `main.ts` に書く `import type … from 'alpacawork'` は、`automation types` が書き出す型定義を参照するための書き方です。外部プログラムから呼び出す [SDK（`@alpacakit/alpacawork-sdk`）](sdk.md) とは別です。
- 画面と CLI が使う HTTP API はありますが、直接呼ぶ形の公開 API としての互換性は約束していません。Node.js からは [SDK（ベータ）](sdk.md)、HTTP からの呼び出しには [受信 URL](incoming-webhook.md)、タスクの取得・依頼には CLI または [MCP](#mcp-からの実行) を使います。

## CI からの実行手順

外部から `signal` を送信して実行できるのは、トリガーが外部呼び出し（`signal`）の自動化です。SDK・CLI・HTTP の受信 URL・MCP から送信できます。

CI から自動化を実行するまでの手順です。

1. トリガーが外部呼び出し（`signal`）の自動化を作成し、有効にします（[作成から有効化までの手順](README.md#作成から有効化までの手順)）。
2. HTTP または SDK の `sendHook` で呼び出す場合は、[受信 URL の作成と送信](incoming-webhook.md#受信-url-の作成と送信) の手順で受信 URL を作成して控えます。CLI で呼び出す場合は受信 URL は不要です。
3. alpacawork に接続できるランナーを使います。CLI で呼び出す場合は、そのランナーに CLI をインストールして接続先を指定します（[ネットワーク要件とリモート接続手順](#ネットワーク要件とリモート接続手順)）。
4. `curl` なら [受信 URL](incoming-webhook.md#受信-url-の作成と送信) へ POST し、Node.js なら [SDK の `sendHook`](sdk.md#受信-url-へ送る)、CLI なら [CLI からの実行](#cli-からの実行)（`automation signal`）を実行します。
   - alpacawork に接続できる環境では、受信 URL を知っていれば呼び出せるため、CI には受信 URL 全体をシークレットとして渡します。
   - `Idempotency-Key` や `--key` には、出来事ごとに異なり、同じ出来事を再送するときは変わらない値を指定します。
   - CI の1実行につき1件送信する場合は、実行 ID を使えます。
   - GitHub Actions では、失敗したジョブを再実行しても `github.run_id` は同じで、`github.run_attempt` が増えます。再実行を新しい呼び出しとして送信したい場合は、重複防止キーに `${{ github.run_id }}-${{ github.run_attempt }}` を使います。
5. 受付結果の JSON が返ったら、`receipt.status` が `accepted`・`coalesced`・`skipped` のいずれかを確認します。HTTP `204` の場合は自動化が無効であり、受付結果は返りません。受付後の実行結果の確認と照合は [実行履歴の取得](#実行履歴の取得) にあります。

1日の上限や前の回からの間隔など、`limits` の設定によって外部呼び出しもスキップまたは待機になります（[config の項目](README.md#config-の項目)）。ここでは、自動化の1回分の実行履歴（待機中やスキップを含む）を「回」と呼びます。

## CLI からの実行

`automation signal` で、有効な外部呼び出し（`signal`）の自動化へ呼び出しを送信します。CI や外部スクリプトからも `automation signal` で送信できます。

```sh
# 同じPCでの例。別のPCでは届くHTTPSの接続先に置き換える。
export ALPACAWORK_SERVER=http://127.0.0.1:5499

alpacawork automation signal --automation A1 \
  --key build-42 --data '{"status":"failed"}'
```

| オプション | 必須 | 説明 |
| --- | --- | --- |
| `--automation` | 必須 | 呼び出す自動化の ID（例 `A1`） |
| `--key` | 任意 | 重複防止キー。再送時は同じキーと同じ JSON を指定する |
| `--data` | 任意 | 渡す JSON。省略すると `null` |

- 成功時は標準出力に JSON を返します。形式は [受付結果](incoming-webhook.md#受付結果) の例と同じです。重複の照合と1分の受付上限は [重複防止と上限](incoming-webhook.md#重複防止と上限) と共有されます。
- CLI がエラーで終了すると、終了コードは `0` 以外になり、標準エラーに JSON が出力されます。`error.code` と `error.retry` を確認します。`error.retry` は、入力を修正するか中止する `fix`、最新の値を読み直してから判断する `reread`、時間をおいて同じ内容で再送できる `later`、書き込み済みか確認する `check` のいずれかです。書き込み結果が不明で `error.detail.operation.checkCommand` がある場合は、再送前にそのコマンドを実行します。
- 終了コードが `0` でも、`receipt.status` が `skipped` の場合は処理がスキップされています。
- `--key` を省略すると、`--op-id` が重複判定に使われ、`event.items[].key` は `null` になります。`--op-id` は CLI の書き込みを識別する操作 ID で、自分で指定でき、省略すると CLI が UUID を付けます。
- サーバーと同じ PC では、既定で `http://127.0.0.1:5499` を使えます。別の PC から使う準備と接続先の指定は [ネットワーク要件とリモート接続手順](#ネットワーク要件とリモート接続手順) にあります。
- 人・コーディネーター・同じプロジェクトのタスクの AI が `signal` を送信できます。ただし、自動化が作成したタスクの AI は送信できません。

Node.js からは通常 [SDK（ベータ）](sdk.md) を使います。CLI を子プロセスとして起動する場合は、標準出力を JSON として読み取れます。接続先は `ALPACAWORK_SERVER` で渡します。CLI がエラーで終了すると `execFileSync` は例外を投げ、標準エラーの JSON は例外の `stderr` に入ります。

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

外部の MCP クライアントからは、`automation signal`、`task get`、`task request` を呼び出せます。受信 URL を取得する `automation hook get` と、今すぐ1回実行する `automation run now` は MCP からは使えません。この2つは、AI の実行や会話に紐づかない端末で CLI から実行します。

## ネットワーク要件とリモート接続手順

受信 URL・SDK・CLI・MCP は、いずれも alpacawork と同じ PC から呼び出せます。別の PC から呼び出すには、Tailscale Serve（Tailscale の VPN 内でサービスを HTTPS で利用できるようにする機能）などで設定した非公開の HTTPS ホストへ接続できる必要があります。サーバー全体のインターネット公開はサポート対象外です。

別の PC や CI から呼び出すまでの手順です（Tailscale を使う例）。

1. alpacawork を動かす PC と、呼び出し側の PC（CI のランナーなど）を、同じ Tailscale のネットワーク（tailnet）に参加させます。手元の端末なら、Tailscale をインストールして同じアカウントでログインします。GitHub が用意するランナーの場合は、この節の GitHub Actions の段落にある方法を使います。
2. alpacawork を動かす PC で `alpacawork workspace url` を実行します。`publicUrl` に HTTPS の URL が出ており、呼び出し側からその URL を開ける場合は、手順5へ進みます。[スマートフォンで使う](../remote.md#スマートフォンで使う) の手順を済ませていれば、すでに設定されていることがあります。
3. `tailscale serve status` で alpacawork 用の HTTPS の入口を確認します。すでにあればその URL を手順4で使います。なければ、`alpacawork workspace url` の `localUrl` に出力されるポートを使い、`tailscale serve --bg --https=443 http://127.0.0.1:<ポート>` で入口を作成します。Linux では `sudo` が必要なことがあります。HTTPS を有効にする案内の URL が出た場合は、開いて設定します。
4. 出力された HTTPS URL から `https://` と末尾の `/` を除いた小文字の名前（例 `work.example.ts.net`、ポートがあればポートも）を、`alpacawork setup --yes --public-host <名前>`（[コマンド](../reference.md#コマンド)）に渡します。`setup` は設定を書き換え、alpacawork のサーバーを再起動します。
5. HTTP（`curl` や SDK の `sendHook`）で呼び出す場合は、alpacawork を動かす PC の、AI の実行や会話に紐づかない端末で `alpacawork automation hook get --automation A1` を実行し、返った受信 URL を呼び出し側に渡します。CLI または SDK の `AlpacaworkClient` で呼び出す場合は、呼び出し側で手順2で確認した `publicUrl` または手順4で設定した `https://<名前>` を指定します。

別の PC（CI のランナーなど）で CLI を使うには、Node.js 24.16 以降を用意して CLI をインストールします。導入の詳しい手順は [はじめかた](../getting-started.md) にあります。稼働中の alpacawork に接続するだけなら、その PC で `alpacawork setup` は不要です。通常の CLI 接続に alpacawork のログインや API キーはありません。

```sh
npm install -g alpacawork
alpacawork --server https://work.example.ts.net automation get --automation A1
```

`--server` には `https://work.example.ts.net` のように、スキームとホスト、必要ならポートまでを指定します。受信 URL の `/hooks/…` やクエリは付けません。接続先は `ALPACAWORK_SERVER` でも指定でき、`--server` が優先されます。

GitHub Actions から使う場合は、ランナーから alpacawork へ接続できる必要があります。GitHub が用意するランナーは、追加設定なしでは VPN 内などの非公開の接続先には届きません（[GitHub の説明](https://docs.github.com/en/actions/concepts/runners/private-networking)）。[Tailscale 公式の GitHub Action](https://tailscale.com/docs/integrations/github/github-action)（`tailscale/github-action`）を使うと、tailnet に参加させられます。このように接続先のネットワークにつなぐか、alpacawork へ接続できる場所に置いたセルフホストランナーから CLI または POST を使います。

GitHub のクラウド側 Webhook から非公開 URL へ直接は届きません。GitHub の Webhook 配信そのものを受け取る場合は、別途中継で GitHub の署名を検証し、非公開ネットワーク内の受信 URL に転送する構成が取れます。alpacawork にその中継機能はありません。

## 受け取った呼び出しの参照

渡した JSON は `event.items[].data` に入ります。`event` の項目と例は [トリガーと event の外部呼び出し（signal）](triggers.md#外部呼び出しsignal) にあります。

## 実行履歴の取得

自動化の実行履歴は、CLI で JSON として取得できます。Node.js からは [SDK（ベータ）](sdk.md#実行の履歴と結果を読む) でも取得できます。

```sh
alpacawork automation run list --automation A1 --limit 1
```

| コマンド | 主な引数 | 成功時の JSON |
| --- | --- | --- |
| `alpacawork automation run list` | `--automation`、`--task`、`--under`、`--limit`、`--cursor`、`--before N` | `{runs, nextCursor}` |
| `alpacawork automation run get` | `--automation A1 --number N` | `{run, event}` |

- `automation run list` の `--limit` は既定50、最大200です。次ページは `--cursor`、または自動化を指定して `--before N` で取得します。
- `automation run get` は、保持されているイベントがない場合 `event: null` になります。

### 呼び出しに対応する回の検索

受信 URL と `automation signal` の応答には、実行番号（`number`）が含まれません。

- `receipt.status` が `accepted` の場合は、`automation run list --automation A1` で `event.ref`（[共通の event 項目](triggers.md#共通の-event-項目)）が `receipt.id` と一致する行を探し、見つかればその `number` を使います。受付後にスキップされて既存の履歴にまとまると、一致する行が残らないことがあります。
- `coalesced` の `receipt.id` は、まとめ先の `event.ref` とは異なります。送信した `--key` または `Idempotency-Key` と、`automation run get` の `event.items[].key` を照合します。`items` は最新20件までのため、履歴から毎回照合できる保証はありません。

呼び出しごとの結果は、公開 IP で HTTPS を受け付ける自分のサービスへ `destinations.send` で送信できます。CI で照合できるように、呼び出しの本文と送信する結果の両方に同じ照合用 ID を入れます（[送信コードの例](outgoing-webhook.md#送信コードの例)）。

### 実行状態の確認

`run list` の `runs[]` と `run get` の `run` では、`state` と `finishedAt` で進行状況を確認できます。終了すると `finishedAt` に時刻が入ります。

| `state` | 意味 |
| --- | --- |
| `waiting` | 待機中 |
| `running` | 実行中 |
| `done` | 完了 |
| `skipped` | スキップ |
| `failed` | 失敗 |
| `stopped` | 中止 |

`run` が返した要約は `runs[].summary` または `run.summary` に入ります。保存された詳細な報告は `run get` の `run.report`、失敗の詳細は `error` や `reason` で確認できます。
