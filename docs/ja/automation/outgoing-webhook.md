# 送信 Webhook（外部への送信）

受信 URL や `automation signal` の応答で分かるのは呼び出しの受付状況であり、実行結果は履歴に残ります。登録した HTTPS サービスへ通知やデータを送信するには、`run` で `context.destinations.send` を呼び出します。送信する本文は `run` の中で自分で決めます。

署名鍵を付けない送信先は、画面からも登録できます（[作成から有効化までの手順](README.md#作成から有効化までの手順)）。署名鍵を付ける場合は、[署名鍵の生成と登録](#署名鍵の生成と登録) のコマンドで登録します。送信操作の仕様は [destinations.send](context.md#destinationssend) にあります。

## 送信先の条件

- 送信先は、サーバーから接続できる公開 IP の HTTPS ホストが必要です。
- ループバック、プライベートアドレス、Tailscale のアドレス帯などは拒否され、リダイレクトは追いません。

## 署名鍵の生成と登録

新しい署名鍵を生成する例です。

```sh
printf 'whsec_%s\n' "$(openssl rand -base64 32)"
```

署名鍵付きの送信先を登録する例です。

```sh
export RECEIVER_URL=https://receiver.example.com/hook
export WEBHOOK_SECRET=whsec_...

alpacawork automation destination set --under P1 --name notify \
  --url "$RECEIVER_URL" --signing-key "$WEBHOOK_SECRET"
```

応答は `{"destinations":[{"name":"notify","host":"receiver.example.com","ready":true,"usedBy":[]}]}` の形式です。URL 全体や署名鍵は応答に含まれません。

- `--signing-key` には、`whsec_` に続けて Base64 で表した24〜64バイトの共有鍵を登録できます。
- 画面に署名鍵の入力欄はありません。鍵を付けずに送信先を保存し直すと、既存の鍵は外れます。
- 署名鍵がある送信先への実送信では `webhook-id`、`webhook-timestamp`、`webhook-signature` が付きます。テストでの実送信にも付きます。
- `destinations.get` に署名は付きません。`--header` で `webhook-` から始まるヘッダーを上書きすることはできません。

## 送信コードの例

`notify` を送信先に登録しておきます。この例は、[受信 URL の作成と送信](incoming-webhook.md#受信-url-の作成と送信) の例で送信した失敗通知を受け取り、照合用の `id` と処理結果をまとめて返します。`config` と `run` の書き方は [プログラムの構造](README.md#プログラムの構造) にあります。

```ts
import type { Config, RunHandler } from 'alpacawork';
export const config = {
  on: { event: 'signal' },
  limits: { perDay: 10 },
  uses: { destinations: ['notify'] },
} satisfies Config;
/** Forward CI failure reports with their correlation IDs. */
export const run: RunHandler<typeof config> = async (event, context) => {
  const results = event.items.flatMap(({ data }) => {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
    if (typeof data.id !== 'string' || data.status !== 'failed') return [];
    return [{ id: data.id, result: 'failure_received' }];
  });
  if (results.length === 0) return { summary: 'No failure reports to forward.' };
  const body = { results };
  const response = await context.destinations.send({ to: 'notify', body });
  if (response.preview) return { summary: 'Prepared the failure reports.' };
  if (response.status < 200 || response.status >= 300) throw new Error(`Notify returned ${response.status}`);
  return { summary: `Forwarded ${results.length} failure reports.` };
};
```

## 配信仕様と再送

`body` は `JSON.stringify` した UTF-8 の本文として送信され、`Content-Type: application/json`、バイト数を示す `Content-Length`、登録していれば送信先の認証ヘッダーが付きます。HTTP の送受信は1回10秒までです。

`429`・`500` 以上の応答や、名前解決の失敗・接続拒否などでは、初回を含め最大3回、全体で60秒まで試行します。再送までの待ち時間は通常1回目が250ミリ秒、2回目が500ミリ秒で、有効な `Retry-After` があればその指定に従います。

届いたか確認できず `unknown_result`（[操作のエラー](context.md#操作のエラー)）になった場合、alpacawork は自動で再送しません。受信側で処理した後に `5xx` が返るなどして同じ配信が再び届くことがあるため、署名付きの配信は同じ `webhook-id` で重複を判定できます。

## 受信側での署名検証

受信側には、送信先に登録した `whsec_` 付きの共有鍵を設定します。HMAC-SHA256 の鍵には、`whsec_` を取り除いた部分を Base64 でデコードしたバイト列を使います。`webhook-timestamp` は Unix 時刻の秒です。`webhook-id`、`webhook-timestamp`、受け取ったままの本文をピリオドでつないで署名を計算し、`webhook-signature` と照合します。

alpacawork が送信する署名は `v1,<Base64の署名>` の1つです。[Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md#verifying-signatures) では、鍵の切り替えなどで1つのヘッダーに複数の署名が空白区切りで入ることがあります。受信側は、信頼する鍵でいずれかの署名を検証できれば受け付けます。

許容する時刻差は受信側で決めます。仕様は時刻差の確認を求めており、公式 JavaScript 実装は現在時刻の前後5分までにしています。次の例も前後5分です。検証は、本文を JSON として解析する前に行います。同じ配信を二重に処理しないよう、検証後に `webhook-id` を記録します。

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

受信サーバーの例です。`verifyWebhook` と同じファイルに置き、`WEBHOOK_SECRET` に共有鍵を設定します。インターネットに公開した HTTPS の入口（リバースプロキシなど）から、ローカルで動くこのサーバーに転送します。

```js
import { createServer } from 'node:http';

const server = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks);
    if (!verifyWebhook(rawBody, req.headers, process.env.WEBHOOK_SECRET))
      return res.writeHead(401).end();
    // webhook-id で処理済みか確かめ、処理が成功した配信だけを記録する。
    JSON.parse(rawBody.toString('utf8'));
    res.writeHead(204).end();
  } catch {
    res.writeHead(400).end();
  }
}).listen(Number(process.env.PORT ?? 8080), '127.0.0.1');
```

この例が返す `204` は、`destinations.send` の戻り値の `status` に入ります。
