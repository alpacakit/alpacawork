# 送信 Webhook（外部への送信）

自動化から登録済みの外部 HTTPS サービスへ通知やデータを送信する手順と仕様です。`run` の中で `aw.destinations.send` を呼び出し、送信する本文はコード側で組み立てます（操作の仕様は [destinations.send](../reference/context.md#destinationssend)）。

署名鍵を付けない送信先は画面の「概要」タブの「設定」から登録できます（[チュートリアル](../tutorial.md#slack-などの送信先を使う)）。署名鍵を付ける場合は下の CLI コマンドで登録します。

## 送信先の条件

- 送信先は、alpacawork サーバーから接続できる**公開 IP の HTTPS ホスト**が必要です。
- ループバック、プライベートアドレス、Tailscale のアドレス帯などは拒否されます。リダイレクトは追いません。

## 署名鍵の生成と登録

新しい署名鍵を生成します。

```sh
printf 'whsec_%s\n' "$(openssl rand -base64 32)"
```

署名鍵付きの送信先をプロジェクトに登録します。

```sh
export RECEIVER_URL=https://receiver.example.com/hook
export WEBHOOK_SECRET=whsec_...

alpacawork automation destination set --under P1 --name notify \
  --url "$RECEIVER_URL" --signing-key "$WEBHOOK_SECRET"
```

成功すると `{"destinations":[{"name":"notify","host":"receiver.example.com","ready":true,"usedBy":[]}]}` の形式で返ります（URL 全体と署名鍵は応答に含まれません）。

- `--signing-key` は、`whsec_` に続けて Base64 で表した 24〜64 バイトの共有鍵を受け付けます。
- 画面には署名鍵の入力欄がありません。鍵を付けずに送信先を保存し直すと、既存の署名鍵は外れます。
- 署名鍵がある送信先への `destinations.send`（テストでの実送信を含む）では、`webhook-id`・`webhook-timestamp`・`webhook-signature` ヘッダーが自動で付きます。
- `destinations.get` には署名は付きません。`--header` で `webhook-` から始まるヘッダーを上書きすることはできません。

## 送信コードの例

登録済みの送信先 `notify` へ、`signal` で受け取った失敗通知を照合用 `id` 付きで転送する例です。

```ts
import type { Config, RunHandler } from 'alpacawork';

export const config = {
  on: { event: 'signal' },
  limits: { perDay: 10 },
  uses: { destinations: ['notify'] },
} satisfies Config;

/** Forward CI failure reports with their correlation IDs. */
export const run: RunHandler<typeof config> = async (event, aw) => {
  const results = event.items.flatMap(({ data }) => {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
    if (typeof data.id !== 'string' || data.status !== 'failed') return [];
    return [{ id: data.id, result: 'failure_received' }];
  });
  if (results.length === 0) return { summary: 'No failure reports to forward.' };
  const response = await aw.destinations.send({ to: 'notify', body: { results } });
  if (response.preview) return { summary: 'Prepared the failure reports.' };
  if (response.status < 200 || response.status >= 300) throw new Error(`Notify returned ${response.status}`);
  return { summary: `Forwarded ${results.length} failure reports.` };
};
```

## 配信仕様と再送

- `body` は `JSON.stringify` した UTF-8 本文として送信され、`Content-Type: application/json`、`Content-Length`、登録済みの認証ヘッダーが付きます。
- 1 回の HTTP 送受信の制限時間は 10 秒です。
- `429`・`500` 以上の応答、名前解決失敗・接続拒否などの再送可能な失敗では、初回を含め最大 3 回、全体で 60 秒まで試行します。再送間隔は通常 1 回目 250 ミリ秒、2 回目 500 ミリ秒で、有効な `Retry-After` があればその値に従います。
- 届いたか確認できず `unknown_result`（[操作のエラー](../reference/context.md#操作のエラーalpacaworkerror)）になった場合、alpacawork は自動再送しません。受信側で処理後に `5xx` が返るなどして同じ配信が再送されることもあるため、署名付き配信では `webhook-id` で重複を判定します。

## 受信側での署名検証

受信側には送信先に登録した `whsec_` 付きの共有鍵を設定します。HMAC-SHA256 の鍵には、`whsec_` を除いた部分を Base64 デコードしたバイト列を使います。`webhook-id`、`webhook-timestamp`（Unix 秒）、受け取ったままの生本文を `.` でつないで署名を計算し、`webhook-signature` と照合します。

alpacawork が送る署名は `v1,<Base64の署名>` の 1 つですが、[Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md#verifying-signatures) では鍵の切り替えなどで空白区切りの複数署名が入ることがあるため、いずれかが一致すれば受け付けます。本文を JSON 解析する前に検証し、検証後に `webhook-id` を記録して二重処理を防ぎます。

下の例は現在時刻の前後 5 分（300 秒）を許容する検証関数と受信サーバーです。

```js
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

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

createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks);
    if (!verifyWebhook(rawBody, req.headers, process.env.WEBHOOK_SECRET))
      return res.writeHead(401).end();
    // webhook-id で処理済みか確かめ、処理が成功した配信だけを記録する
    JSON.parse(rawBody.toString('utf8'));
    res.writeHead(204).end();
  } catch {
    res.writeHead(400).end();
  }
}).listen(Number(process.env.PORT ?? 8080), '127.0.0.1');
```

このサーバーをインターネットに公開した HTTPS の入口（リバースプロキシなど）の背後に置き、`WEBHOOK_SECRET` に共有鍵を設定して起動します。返した `204` は `destinations.send` の戻り値の `status` に入ります。
