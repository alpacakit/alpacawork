# 外から呼ぶ・外へ送る

CI やスクリプト、ほかのサービスから自動化を動かす方法と、自動化の結果を外へ送る方法の一覧です。コマンド例の `A1`・`P2` は、接続先にある ID に置き換えて使います。

## 方法の一覧

| したいこと | 方法 |
| --- | --- |
| HTTP（受信 Webhook）で自動化を動かす | [HTTP の受信 URL](#http-の受信-url) |
| コマンドで自動化を動かす | [コマンド](#コマンド)（`automation signal`） |
| AI ツール（MCP）から呼ぶ | [AI ツール（MCP）](#ai-ツールmcp) |
| 外部プロジェクトから SDK を `import` して呼ぶ | なし。Node.js からは [コマンド](#コマンド) を起動するか、[受信 URL](#http-の受信-url) へ送る |
| REST API で呼ぶ | 外部向けに互換性を約束した REST API はなし。HTTP は [受信 URL](#http-の受信-url)、タスクの取得・依頼は CLI か [MCP](#ai-ツールmcp) |
| 自分のリポジトリで自動化を書いて入れる | [コマンドで作る](automations.md#コマンドで作る) |
| 自動化から外へ送る（送信 Webhook） | [自動化から外へ送る](#自動化から外へ送る) |
| 動いた結果を外から読む | [動いた結果を外から読む](#動いた結果を外から読む) |

- 外から動かす方法と結果を読む方法は、alpacawork と同じ PC か、[届く範囲](#届く範囲)にある別の PC から使えます。
- 自動化の `main.ts` に書く `import type … from 'alpacawork'` は、`automation types` が書き出す型定義を読む行で、外から呼ぶライブラリではありません。

## 外から自動化を動かす

外から `signal` を送って動かせるのは、トリガーが外部呼び出し（`signal`）の自動化です。CLI・HTTP の受信 URL・MCP から送れます。

CI から自動化を動かすまでの手順です。

1. トリガーが外部呼び出し（`signal`）の自動化を作り、有効にします（[作ってから有効にするまで](automations.md#作ってから有効にするまで)）。
2. HTTP で呼ぶ場合は、[HTTP の受信 URL](#http-の受信-url) を作って控えます。有効にする前に先に作った場合は、自動化を有効にする直前に `automation.hash` を取り直します。CLI で呼ぶ場合は受信 URL は不要です。
3. alpacawork の接続先に届くランナーを使います。CLI で呼ぶ場合は、そのランナーに CLI を入れて接続先を指定します（[届く範囲](#届く範囲)）。
4. `curl` なら [受信 URL](#http-の受信-url) へ POST し、CLI なら [コマンド](#コマンド)（`automation signal`）を実行します。再送に備え、同じ呼び出しには同じ `Idempotency-Key` または `--key` を使います。
5. `receipt.status` で受付・取りまとめ・スキップを確認します。HTTP `204` の場合は、自動化が無効で受付結果は返りません。受け付けた後の実行結果は [動いた結果を外から読む](#動いた結果を外から読む) で確認します。複数の呼び出しから自分の結果を照合する必要がある場合は、本文に CI の実行 ID を入れ、外へ返す結果にもその ID を含めます。

1日の上限（`limits.perDay`）に達しているか、最後に動く日（`limits.until`）を過ぎている場合は、外部呼び出しもスキップされます。前の回からの間隔（`limits.cooldownMinutes`）や、前の回が依頼したタスク（`limits.waitForPrevious`）を待つ間は、外部呼び出しを待機させます（[config の項目](automations.md#config-の項目)）。受信 URL と CLI が共有する1分あたりの受付上限は、呼び出しを受け付ける段階で適用されます。

### HTTP の受信 URL

画面では、外部呼び出し（`signal`）の自動化の「概要」タブで「CLI の呼び出し方法」を開き、「受信 URL を作成」を押します。作成後は「受信 URL と呼び出し方法」から表示・コピー・再発行できます。

有効な版のトリガーが外部呼び出し（`signal`）の自動化を使います。自分の端末で受信 URL を作り、`curl` で送ります。

```sh
hash=$(alpacawork automation get --automation A1 | jq -er '.automation.hash')
alpacawork automation hook new --automation A1 --expected-hash "$hash"

url=$(alpacawork automation hook get --automation A1 | jq -er '.url')
curl -i --request POST "$url" \
  --header 'Content-Type: application/json' \
  --header 'Idempotency-Key: delivery-42' \
  --data-binary '{"status":"failed"}'
```

保存した最新の版のトリガーが外部呼び出し（`signal`）なら、自動化を有効にする前にも受信 URL を作れます。同じ自動化に `hook new` を重ねても、既存の URL は変わりません。

`curl` は、`4xx`・`5xx` が返っても終了コード `0` で終わります。CI で失敗として扱うには `--fail-with-body` を付けます。

新しい呼び出しには `202` と次の形の受付結果が返ります。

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

`receipt.status` の値です。

| 値 | 何が起きたか | 呼ぶ側がすること |
| --- | --- | --- |
| `accepted` | 新しい呼び出しを受け付けた | [動いた結果を外から読む](#動いた結果を外から読む) の手順で追う |
| `coalesced` | すでに待機中の回に今回の呼び出しを追加した | [動いた結果を外から読む](#動いた結果を外から読む) の手順で追う |
| `skipped` | 受付の時点でスキップされた | `receipt.reasonKind` で理由を確認する |

- `coalesced` でまとまった回が動くと、呼び出しは `event.items` に新しい順で最大20件入ります。まとめた件数は `event.count` で確認できます。
- `receipt.status` が `skipped` のとき、`receipt.reasonKind` は、1日の上限に達した場合の `daily_limit` か、最後に動く日を過ぎた場合の `automation_expired` です。`accepted` と `coalesced` では `null` です。
- 受付後にその回がスキップされた場合は、実行履歴で理由を確認します。

リクエストの条件です。

- `POST` に `Content-Type: application/json` を付け、UTF-8 の JSON を本文に渡します。空の本文は受け付けられません。
- 本文と、解析した値を JSON にしたときのサイズは、それぞれ 64 KiB（65,536 バイト）までです。オブジェクト・配列の入れ子は最上位を1として8段までです。
- 受信 URL のトークンが認証に使われ、API キーや署名ヘッダーは不要です。Standard Webhooks や送信元サービスの署名は検証しません。

重複防止と上限です。

- 重複防止には `Idempotency-Key` を使います。無い場合は `webhook-id` を使います。採用するヘッダーは前後の空白を除いて1〜512文字の値を1つ渡します。
- 両方省くと受信ごとに新しいキーが付き、`event.items[].key` は `null` になります。
- 受付記録が残っている間は、同じ自動化へ同じキーと同じ JSON を送ると、CLI・受信 URL・MCP をまたいでも前の受付結果が返ります。受信 URL では `200` になり、同じ `receipt.id` で `duplicate` が `true` になります。同じキーで内容を変えると `409` です。
- 受付記録は、対応する回の終了から7日を過ぎると定期整理で削除されます。
- 受信 URL と `automation signal` は、自動化ごとに1分12件、ワークスペース全体で1分60件の上限を共有します。再送もこの件数に入ります。

返る HTTP ステータスです。

| HTTP | 意味 | 呼ぶ側がすること |
| --- | --- | --- |
| `202` | 新しい呼び出しを受け付け、JSON を返す | `receipt.status` を確認し、[動いた結果を外から読む](#動いた結果を外から読む) の手順で追う |
| `200` | 同じキーと同じ本文を受け付け済み（`duplicate: true`） | 前の受付結果を受け取り、再送を止める |
| `204` | 有効な受信 URL で自動化が無効（空の本文） | 自動化を有効にしてから送る |
| `400` | ヘッダー、JSON、UTF-8、入れ子の不正 | ヘッダーと本文の形を直す |
| `403` | サーバーが Host または Origin を拒否 | 接続先のホスト設定と送信時の Origin を確かめる |
| `404` | URL・トークン無効、有効な版（無ければ保存した最新の版）のトリガーが `signal` 以外、`POST` 以外 | URL・メソッドと、自動化のトリガーを確かめる |
| `408` | 本文が5秒以内に届き切らず切断（空の本文） | 同じキーと同じ本文で送り直す |
| `409` | 同じキーに異なる本文、または受付記録が上限を超えた | `idempotency_conflict` はキーと本文を確認する。`busy` は受付記録が空いてから再送する |
| `413` | 本文または解析後の JSON が 64 KiB（65,536 バイト）を超えた | 送るデータを減らす |
| `429` | 1分の受付上限に達した（`Retry-After: 60`、空の本文） | 60秒待ってから同じキーと同じ本文で再送する |
| `503` | メンテナンス中など一時的に処理できない | 時間をおいて同じキーと同じ本文で再送する |

- `409` で `error.code` が `busy` なら、受付記録が満杯です。上の「重複防止と上限」のとおり、回が終わった記録は定期整理で削除されます。受け付けられなかった呼び出しは、空きができてから同じキーと同じ本文で再送します。1分の受付上限とは別なので、60秒待っても空くとは限りません。
- 表は alpacawork が受信 URL を処理するときの主な応答です。受信処理で予期しない障害が起きた場合は `503` が返ります。ヘッダーが大きすぎる場合の `431` や、接続経路の中継サーバーが返す `500` など、表にない応答を受け取ることもあります。
- 応答が得られず受付を確認できないときは、時間をおいて、同じ受信 URL に同じ `Idempotency-Key` と同じ JSON を送ります。前の受付記録が残っていて照合できれば、`200` と `duplicate: true` が返り、新しい呼び出しは追加されません。最初の送信でキーを指定しなかった場合や、上の定期整理で受付記録が削除された後は、再送による重複を防げません。

### コマンド

`automation signal` で、有効な外部呼び出し（`signal`）の自動化へ呼び出しを届けます。

```sh
# 同じPCでの例。別のPCでは届くHTTPSの接続先に置き換える。
export ALPACAWORK_SERVER=http://127.0.0.1:5499

alpacawork automation signal --automation A1 \
  --key build-42 --data '{"status":"failed"}'
```

| オプション | 必須 | 説明 |
| --- | --- | --- |
| `--automation` | 必須 | 呼ぶ自動化の ID（例 `A1`） |
| `--key` | 任意 | 重複防止キー。再送時は同じキーと同じ JSON を使う |
| `--data` | 任意 | 渡す JSON。省くと `null` になる |

- 成功時は標準出力へ JSON を返します。形は上の [HTTP の受信 URL](#http-の受信-url) の応答例と同じです。
- CLI がエラーで終わると、終了コードは `0` 以外になり、標準エラーに JSON が出ます。`error.code` と `error.retry` を確認します。書き込み結果が不明で確認コマンドが表示されたら、再送する前にそのコマンドで確かめます。終了コードが `0` でも、`receipt.status` が `skipped` なら処理はスキップされています。
- `--key` を省くと、コマンドごとに自動で付く操作 ID（`--op-id`）が重複判定に使われ、`event.items[].key` は `null` になります。
- サーバーと同じ PC では、既定で `http://127.0.0.1:5499` を使えます。別の PC から使う準備と接続先の指定は [届く範囲](#届く範囲) にあります。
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

### AI ツール（MCP）

MCP は初期状態では無効です。次のコマンドで有効にします。

```sh
alpacawork setup --mcp on
```

有効にすると、MCP クライアントは HTTP の `/mcp` に接続するか、`alpacawork mcp` を標準入出力の中継として起動できます。

外部の MCP クライアントからは、`automation signal`、`task get`、`task request` を呼べます。受信 URL を読む `automation hook get` と、今すぐ1回実行する `automation run now` は MCP からは使えません。CLI でこれらを使うときは、alpacawork が起動した AI の会話の中を避け、自分の端末で実行します。

### 届く範囲

受信 URL・CLI・MCP は、いずれも alpacawork と同じ PC から呼べます。別の PC から呼ぶには、Tailscale Serve などで設定した非公開の HTTPS ホストへ届く必要があります。VPN（Tailscale）で alpacawork の PC につなぐ設定の例は [スマートフォンで使う](remote.md#スマートフォンで使う) にあります。サーバー全体のインターネット公開はサポート対象外です。

別の PC（CI のランナーなど）で CLI を使うには、Node.js 24.16 以降を用意して CLI を入れます。導入の詳しい手順は [はじめかた](getting-started.md) にあります。稼働中の alpacawork に接続するだけなら、その PC で `alpacawork setup` を行う必要はありません。通常の CLI 接続に alpacawork のログインや API キーはありません。VPN など、接続先のネットワークに入るための設定は済ませておきます。

```sh
npm install -g alpacawork
alpacawork --server https://work.example.ts.net automation get --automation A1
```

`--server` には `https://work.example.ts.net` のように、スキームとホスト、必要ならポートまでを指定します。受信 URL の `/hooks/…` やクエリは付けません。接続先は `ALPACAWORK_SERVER` でも指定でき、`--server` が優先されます。

GitHub Actions から使うには、ランナーが alpacawork の接続先に届く必要があります。GitHub が用意するランナーは、追加設定なしでは VPN 内などの非公開の接続先に届きません。そのネットワークにつなぐか、alpacawork の接続先に届く場所に置いたセルフホストランナーから CLI または POST を使います。

GitHub のクラウド側 Webhook から非公開 URL へ直接は届きません。GitHub の Webhook 配信そのものを受ける場合は、別途中継で GitHub の署名を検証し、非公開ネットワーク内の受信 URL に転送する構成が取れます。alpacawork にその中継機能はありません。

### 受け取った呼び出しの読み方

渡した JSON は `event.items[].data` に入ります。`event` の項目と例は [トリガーと event の外部呼び出し（signal）](automation-triggers.md#外部呼び出しsignal) にあります。

## 自動化から外へ送る

受信 URL や `automation signal` の応答で分かるのは、呼び出しの受付状況です。実行結果は履歴に残ります。登録した HTTPS サービスへ結果を届けるには、`run` で `context.destinations.send` を呼び、送る内容を指定します。

送信先の登録手順は [作ってから有効にするまで](automations.md#作ってから有効にするまで)、送る操作は [destinations.send](automation-context.md#destinationssend) にあります。

### 宛先の条件

- 宛先は、サーバーから届く公開 IP の HTTPS ホストが必要です。
- ループバック、プライベートアドレス、Tailscale のアドレス帯などは拒否され、リダイレクトは追いません。

### 署名

新しい署名鍵を作る例です。

```sh
printf 'whsec_%s\n' "$(openssl rand -base64 32)"
```

署名鍵付きの送信先を登録する例です。

```sh
export RECEIVER_URL=https://receiver.example.com/hook
export WEBHOOK_SECRET=whsec_...

alpacawork automation destination set --under P2 --name notify \
  --url "$RECEIVER_URL" --signing-key "$WEBHOOK_SECRET"
```

応答は `{"destinations":[{"name":"notify","host":"receiver.example.com","ready":true,"usedBy":[]}]}` の形です。URL 全体や署名鍵は応答に出ません。

- `--signing-key` には、`whsec_` に続けて Base64 で表した24〜64バイトの共有鍵を登録できます。
- 画面に署名鍵の入力欄はありません。鍵を付けずに送信先を保存し直すと、既存の鍵は外れます。
- 署名鍵がある送信先への実送信では `webhook-id`、`webhook-timestamp`、`webhook-signature` が付きます。テストでの実送信にも付きます。
- `destinations.get` に署名は付きません。`--header` で `webhook-` から始まるヘッダーを上書きすることはできません。

### 受け側で署名を確かめる

受信側には、送信先に登録した `whsec_` 付きの共有鍵を設定します。HMAC-SHA256 の鍵には、`whsec_` を取り除いた部分を Base64 から復号したバイト列を使います。`webhook-timestamp` は Unix 時刻の秒です。`webhook-id`、`webhook-timestamp`、受け取ったままの本文をピリオドでつないで署名を計算し、`webhook-signature` と照合します。

alpacawork が送る署名は `v1,<Base64の署名>` の1つです。[Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md#verifying-signatures) では、鍵の切り替えなどで1つのヘッダーに複数の署名が空白区切りで入ることがあります。受信側は、信頼する鍵でいずれかの署名を検証できれば受け付けます。

許容する時刻差は受信側で決めます。仕様は許容幅の確認を求めており、公式 JavaScript 実装は現在時刻の前後5分を許容します。下の例も前後5分です。本文を JSON として読む前に検証し、同じ配信を二重に処理しないよう、検証後に `webhook-id` を記録します。自動のやり直しは同じ `webhook-id` を使います。

`rawBody` は受信した本文の `Buffer`、`headers` は Node.js の `req.headers`、`secret` はあらかじめ設定した共有鍵です。

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function verifyWebhook(rawBody, headers, secret) {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  const signatures = headers['webhook-signature'];
  if (typeof id !== 'string' || !/^[^\s.]+$/.test(id) ||
      typeof timestamp !== 'string' || !/^\d+$/.test(timestamp) ||
      typeof signatures !== 'string' || !secret?.startsWith('whsec_')) return false;

  const seconds = Number(timestamp);
  if (!Number.isSafeInteger(seconds) ||
      Math.abs(Math.floor(Date.now() / 1000) - seconds) > 300) return false;

  const key = Buffer.from(secret.slice(6), 'base64');
  if (key.length < 24 || key.length > 64) return false;
  const expected = createHmac('sha256', key)
    .update(`${id}.${timestamp}.`, 'utf8').update(rawBody).digest();
  return signatures.trim().split(/\s+/).some(signature => {
    const match = /^v1,([A-Za-z0-9+/]{43}=?)$/.exec(signature);
    if (!match) return false;
    const actual = Buffer.from(match[1], 'base64');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
}
```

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

### 届けた呼び出しの回を探す

受信 URL と `automation signal` の応答には、実行番号がありません。`receipt.status` が `accepted` なら、`automation run list --automation A1` で `event.ref` が `receipt.id` と一致する行を探し、その `number` を使います。`coalesced` の `receipt.id` は、まとめ先の `event.ref` とは異なります。この場合は、送った `--key` または `Idempotency-Key` と、`automation run get` の `event.items[].key` を照合します。`items` は最新20件までなので、履歴から毎回照合できる保証はありません。

呼び出しごとの結果を CI 側で受け取るには、本文に照合用の ID を入れ、自動化で処理した項目の ID と結果を `destinations.send` で返す方法があります。

### 回の状態の読み方

`run list` の `runs[]` と `run get` の `run` では、`state` と `finishedAt` で進み具合を確認できます。`waiting` は待機中、`running` は実行中です。終わると `finishedAt` に時刻が入り、`state` は `done`（成功）、`skipped`（スキップ）、`failed`（失敗）、`stopped`（中止）のいずれかになります。`run` が返した要約は `runs[].summary` または `run.summary` に入ります。保存された詳しい報告は `run get` の `run.report`、失敗の詳細は `error` や `reason` で確認できます。

## 受信 URL を作り直す・消す

届く範囲にいる人なら、受信 URL を知っているだけで呼べます。URL が漏れたときや不要になったときは、再発行するか削除します。

| コマンド | 引数 | 成功時の JSON |
| --- | --- | --- |
| `alpacawork automation hook get` | `--automation A1` | `{url}` |
| `alpacawork automation hook rotate` | `--automation A1 --expected-hash HASH` | `{automation}` |
| `alpacawork automation hook delete` | `--automation A1 --expected-hash HASH` | `{automation}` |

- 再発行・削除の `--expected-hash` には、`automation get` でその時点の `automation.hash` を取り直して渡します。
- 再発行・削除の後は古い URL が無効になります。
- 画面では「受信 URL と呼び出し方法」から再発行できます。URL だけを削除する操作は CLI の `hook delete` です。
- 受信 URL の作成は、自分で行うかコーディネーターに頼めます。URL の読み取り・再発行・削除は、CLI で行う場合は自分の端末で実行します。
