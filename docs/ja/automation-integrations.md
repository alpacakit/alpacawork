# 外部から呼ぶ・外へ送る

CI やスクリプト、ほかのサービスから自動化を動かす方法と、自動化の結果を外へ送る方法の一覧です。コマンド例の `A1`・`P2` は、接続先にある ID に置き換えて使います。

## 方法の一覧

| したい事 | 方法 |
| --- | --- |
| HTTP（受信 Webhook）で自動化を動かす | [HTTP の受信 URL](#http-の受信-url) |
| コマンドで自動化を動かす | [コマンド](#コマンド)（`automation signal`） |
| AI ツール（MCP）から呼ぶ | [AI ツール（MCP）から](#ai-ツールmcpから) |
| 外部プロジェクトから SDK を `import` して呼ぶ | なし。Node.js からは [コマンド](#コマンド) を起動するか、[受信 URL](#http-の受信-url) へ送る |
| REST API で呼ぶ | 外部向けに互換性を約束した REST API はなし。HTTP は [受信 URL](#http-の受信-url)、タスクの取得・依頼は CLI か [MCP](#ai-ツールmcpから) |
| 自分のリポジトリで自動化を書いて入れる | [コマンドで作る](automations.md#コマンドで作る) |
| 自動化から外へ送る（送信 Webhook） | [自動化から外へ送る](#自動化から外へ送る) |
| 動いた結果を外から読む | [動いた結果を外から読む](#動いた結果を外から読む) |

外から動かす方法と結果を読む方法は、alpacawork と同じ PC か、[届く範囲](#届く範囲)にある別の PC から使えます。

## 外から自動化を動かす

外から `signal` を送って動かせるのは、トリガーが外部呼び出し（`signal`）の自動化です。CLI・受信 URL・MCP から送れます。受け付けた呼び出しは上限に従って実行されます。

### HTTP の受信 URL

画面では `signal` 自動化の「概要」タブで「CLI の呼び出し方法」を開き、「受信 URL を作成」を押します。作成後は「受信 URL と呼び出し方法」から表示・コピー・再発行できます。

人の権限で受信 URL を作り、`curl` で送る例です。

```sh
a=A1
hash=$(alpacawork automation get --automation "$a" | jq -er '.automation.hash')
alpacawork automation hook new --automation "$a" --expected-hash "$hash"

url=$(alpacawork automation hook get --automation "$a" | jq -er '.url')
curl -i --request POST "$url" \
  --header 'Content-Type: application/json' \
  --header 'Idempotency-Key: delivery-42' \
  --data-binary '{"status":"failed"}'
```

初回の成功時は `202` で次の形の JSON が返ります。同じキーと同じ本文で再送すると `200` になり、同じ受領 ID で `duplicate` が `true` になります。

```json
{
  "automation": {"id": "A1", "project": "P2"},
  "receipt": {
    "id": "8c54436e-cb7e-4b8f-9548-4bfb054f632e",
    "at": "2026-12-13T07:03:46.547Z",
    "status": "accepted",
    "reasonKind": null
  },
  "duplicate": false
}
```

リクエストの条件と上限です。

- `POST` に `Content-Type: application/json` を付け、UTF-8 の JSON を本文に渡します。空本文は受理されません。
- 本文は 65,536 バイトまで、オブジェクト・配列の入れ子は最上位を1として8段までです。
- 受信 URL のトークンが認証に使われ、API キーや署名ヘッダーは不要です。Standard Webhooks や送信元サービスの署名は検証しません。
- 重複防止には `Idempotency-Key` を使います。無い場合は `webhook-id` を使います。採用するヘッダーは前後の空白を除いて1〜512文字の値を1つ渡します。
- 両方省くと受信ごとに新しいキーが付与され、イベント上の `key` は `null` になります。
- 同じ自動化に同じキーと同じ JSON を送ると、CLI・受信 URL・MCP をまたいでも前の受領結果が返ります。同じキーで内容を変えると `409` です。
- 最新版が `signal` なら、自動化を有効にする前にも URL を作れます。同じ自動化に `hook new` を重ねても既存 URL は変わりません。
- 受信 URL と `automation signal` は、自動化ごとに1分12件、ワークスペース全体で1分60件の上限を共有します。再送もこの件数に入ります。

返る HTTP ステータスです。

| HTTP | 意味 | 呼ぶ側がする事 |
| --- | --- | --- |
| `202` | 新しい呼び出しを受領し、JSON を返す | 実行の完了は `automation run get` などで確認する |
| `200` | 同じキーと同じ本文を受領済み（`duplicate: true`） | 前の受領結果を受け取り、再送を止める |
| `204` | 有効な受信 URL で自動化が無効（空の本文） | 自動化を有効にしてから送る |
| `400` | ヘッダー、JSON、UTF-8、入れ子の不正 | ヘッダーと本文の形を直す |
| `403` | サーバーが Host または Origin を拒否 | 接続先のホスト設定を確かめる |
| `404` | URL・トークン無効、対象が `signal` 以外、`POST` 以外 | URL・メソッド・対象の版を確かめる |
| `408` | 本文が5秒以内に届き切らず切断（空の本文） | 送り直す |
| `409` | 同じキーに異なる本文、または受領記録の上限超過 | 別の内容なら別のキーを使う |
| `413` | 本文サイズが 65,536 バイトを超過 | 本文を 65,536 バイト以下にする |
| `429` | 1分の受付上限に到達（`Retry-After: 60`、空の本文） | 60秒待ってから再送する |
| `503` | メンテナンス中など一時的に処理できない | 時間をおいて再送する |

`202` の `receipt.status` は、`accepted`（新規受領）、`coalesced`（待機中の回への追加）、`skipped`（日次上限や期限によるスキップ）のいずれかです。

### コマンド

`automation signal` で有効な `signal` 自動化へ呼び出しを届けます。

```sh
# 同じPCでの例。別のPCでは到達できるHTTPSの接続先に置き換える。
export ALPACAWORK_SERVER=http://127.0.0.1:5499

alpacawork automation signal --automation A1 \
  --key build-42 --data '{"status":"failed"}'
```

| オプション | 必須 | 説明 |
| --- | --- | --- |
| `--automation` | 必須 | 呼ぶ自動化の ID（例 `A1`） |
| `--key` | 任意 | 重複防止キー。再送時は同じキーと同じ JSON を使う |
| `--data` | 任意 | 渡す JSON。省くと `null` になる |

- 成功時は標準出力へ `{automation, receipt, duplicate}` の JSON を返します。`receipt` は `{id, at, status, reasonKind}` です。
- `--key` を省くとコマンドの操作 ID が重複判定に使われ、`event.items[].key` は `null` になります。
- 別の PC でも、CLI を入れ、到達できる HTTPS の接続先を `--server` または `ALPACAWORK_SERVER` で指定すれば使えます。`--server` が優先されます。サーバーと同じ PC では、既定で `http://127.0.0.1:5499` を使えます。
- 外部スクリプトから通常の CLI を使うと、人の権限で呼ばれたことになります。このとき `event.items[].by.kind` は `human` になります。
- 人・コーディネーター・同じプロジェクトのタスクの AI が `signal` を送れます。ただし、自動化が作ったタスクの AI は送れません。

外部の Node.js スクリプトから呼ぶ場合は、CLI を子プロセスとして起動し、標準出力を JSON として読めます。

```js
import { execFileSync } from 'node:child_process';

const reply = JSON.parse(execFileSync('alpacawork', [
  'automation', 'signal', '--automation', 'A1',
  '--key', 'node-build-42', '--data', JSON.stringify({ status: 'failed' }),
], { encoding: 'utf8' }));

console.log(reply.receipt.status);
```

### AI ツール（MCP）から

MCP は初期状態では無効で、`alpacawork setup --mcp on` で有効にします。MCP クライアントは HTTP の `/mcp` に接続するか、`alpacawork mcp` を標準入出力の中継として起動できます。外部 MCP クライアントはコーディネーター権限で、`automation signal` や `task get`・`task request` を呼べます。人に限る `automation run now` や `automation hook get` は使えません。

### 届く範囲

受信 URL・CLI・MCP は、いずれも alpacawork と同じ PC から呼べます。別の PC から呼ぶには、Tailscale Serve などで設定した非公開の HTTPS ホストに到達できる必要があります。サーバー全体のインターネット公開はサポート対象外です。

GitHub のクラウド側 Webhook から非公開 URL へ直接は届きません。GitHub Actions なら、同じネットワークにいるセルフホストランナーから CLI または POST で呼ぶ構成が取れます。GitHub の Webhook 配信そのものを受ける場合は、別途中継で GitHub の署名を検証し、非公開ネットワーク内の受信 URL に転送する構成が取れます。alpacawork にその中継機能はありません。

### 受け取った呼び出しの読み方

渡した JSON は `event.items[].data` に入ります。`event` の項目と例は [トリガーと event の外部呼び出し（signal）](automation-triggers.md#外部呼び出しsignal) にあります。

## 自動化から外へ送る

送信先の登録手順は [作ってから有効にするまで](automations.md#作ってから有効にするまで)、送る操作は [destinations.send](automation-context.md#destinationssend) にあります。

署名鍵付きの送信先を登録する例です。新規の鍵は `printf 'whsec_%s\n' "$(openssl rand -base64 32)"` で作れます。

```sh
: "${RECEIVER_URL:?受信先のHTTPS URLを設定してください}"
: "${WEBHOOK_SECRET:?受信側と共有したwhsec_形式の鍵を設定してください}"

alpacawork automation destination set --under P2 --name notify \
  --url "$RECEIVER_URL" --signing-key "$WEBHOOK_SECRET"
```

応答は `{"destinations":[{"name":"notify","host":"receiver.example.com","ready":true,"usedBy":[]}]}` の形です。URL 全体や署名鍵は応答に出ません。

- 宛先はサーバーから到達できる公開 IP の HTTPS ホストが必要です。ループバック、プライベートアドレス、Tailscale のアドレス帯などは拒否され、リダイレクトは追いません。
- `--signing-key` には、`whsec_` に続けて Base64 で表した24〜64バイトの共有鍵を登録できます。画面に署名鍵の入力欄はなく、鍵を付けずに送信先を保存し直すと既存の鍵は外れます。
- 署名鍵がある送信先への実送信では `webhook-id`、`webhook-timestamp`、`webhook-signature` が付きます。テスト実行での実送信にも付きます。
- プレビューの `destinations.send` は送信せず、`destinations.get` に署名は付きません。`--header` で `webhook-` から始まるヘッダーを上書きすることはできません。
- 受信側では、共有鍵と受け取ったままの本文で [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md#verifying-webhook-authenticity) の署名を検証します。署名は `<id>.<timestamp>.<本文>` の HMAC-SHA256 を Base64 にした `v1,<署名>` です。
- JSON に解析して書き戻す前に検証し、許容する時刻差を確認します。再試行は同じ `webhook-id` を使うので、受信側で処理の重複も防げます。

## 動いた結果を外から読む

自動化の実行履歴は、CLI で JSON として読めます。

```sh
alpacawork automation run list --automation A1 --limit 1
```

| コマンド | 主な引数 | 成功時の JSON |
| --- | --- | --- |
| `alpacawork automation run list` | `--automation`、`--task`、`--under`、`--limit`、`--cursor`、`--before N` | `{runs, nextCursor}` |
| `alpacawork automation run get` | `--automation A1 --number N` | `{run, event}` |

- `automation run list` の `--limit` は既定50、最大200です。次ページは `--cursor`、または自動化を指定して `--before N` で読みます。
- `automation run get` は、保持されているイベントがなければ `event: null` になります。

## 受信 URL を作り直す・消す

届く範囲にいる人なら、受信 URL を知っているだけで呼べます。URL が漏れたときや不要になったときは、再発行するか削除します。

| コマンド | 引数 | 成功時の JSON |
| --- | --- | --- |
| `alpacawork automation hook get` | `--automation A1` | `{url}` |
| `alpacawork automation hook rotate` | `--automation A1 --expected-hash HASH` | `{automation}` |
| `alpacawork automation hook delete` | `--automation A1 --expected-hash HASH` | `{automation}` |

- 再発行・削除の `--expected-hash` には、作成時と同じ方法でその時点の `automation.hash` を取り直して渡します。
- 再発行・削除の後は古い URL が無効になります。
- 画面では「受信 URL と呼び出し方法」から再発行できます。URL だけを削除する操作は CLI の `hook delete` です。
- `hook get`・`rotate`・`delete` は人だけが使えます。
