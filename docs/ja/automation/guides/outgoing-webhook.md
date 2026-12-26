# 送信 Webhook（外部への送信）

自動化から登録済みの外部 HTTPS サービスへ通知やデータを送信する手順と仕様です。`run` の中で `aw.destinations.send` を呼びます（操作の仕様は [destinations.send](../reference/context.md#destinationssend)）。

## 送信先の登録

送信先には、alpacawork サーバーから接続できる公開 IP の HTTPS ホストが必要です。ループバック・プライベート IP・Tailscale のアドレス帯は拒否され、リダイレクトは追いません。

送信先は `config.uses.destinations` に宣言した名前でプロジェクトへ登録します。次の順で進めます。

1. 送信先名を `config.uses.destinations` に宣言した自動化を下書きで登録する（[CLI での作成と更新](cli-workflow.md)・例は [送信コードの例](#送信コードの例)）。
2. 送信先を登録する。受け取る側が送り主を確かめたいときは署名鍵を付けます。署名鍵を付けない場合は画面でも CLI でも登録でき、署名鍵を付ける場合は CLI で登録します。
3. プレビューとテストを実行する。

### 画面から登録する（署名鍵なし）

1. 送信先を使う自動化の「概要」タブを開きます。
2. 「送信先」の欄で「設定」または「変更」を押します。
3. 「送信先 URL」と、必要なら「認証ヘッダー」（例 `Authorization: Bearer ...`）を入力し、「保存」を押します。

URL と認証ヘッダーは保存後に表示されません。署名鍵が付いた送信先を画面から保存し直すと、既存の署名鍵は外れます。

### CLI から登録する（署名鍵あり・なし）

署名鍵を付ける場合は、先に共有鍵を生成します。

```sh
printf 'whsec_%s\n' "$(openssl rand -base64 32)"
```

自分の端末から `destination set` で登録します。不要な `--header` や `--signing-key` は省きます。

```sh
export RECEIVER_URL=https://receiver.example.com/hook
export WEBHOOK_SECRET=whsec_ここに生成した鍵を入れる

alpacawork automation destination set --under P1 --name notify \
  --url "$RECEIVER_URL" \
  --header "Authorization: Bearer ..." \
  --signing-key "$WEBHOOK_SECRET"
```

コマンド引数に直接書きたくない場合は、`--url-file` や `--header-file` でファイルまたは標準入力（`-`）から渡せます（仕様は [送信先と受信 URL](../reference/cli.md#送信先と受信-url)）。

```sh
printf '%s' "Authorization: Bearer ..." | \
  alpacawork automation destination set --under P1 --name notify \
    --url-file /abs/path/to/receiver-url.txt \
    --header-file - \
    --signing-key "$WEBHOOK_SECRET"
```

成功すると `{"destinations":[{"name":"notify","host":"receiver.example.com","ready":true,"usedBy":[]}]}` の形式で返ります。

- `--signing-key` は `whsec_` に続けて Base64 で表した 24〜64 バイトの共有鍵を受け付けます。鍵なしで保存し直すと既存の署名鍵は外れます。
- 署名鍵がある送信先への `destinations.send` では、`webhook-id`・`webhook-timestamp`・`webhook-signature` ヘッダーが自動で付きます。`destinations.get` には署名は付かず、`--header` で `webhook-` 始まりのヘッダーは上書きできません。

### 登録時の接続確認で失敗するとき

登録時にサーバーから名前解決・TCP 接続・TLS 証明書の検証を行います（HTTP リクエストは送りません）。失敗すると `error.code` は `invalid_input` になり、`error.reason.kind` に原因が入ります。

| `error.reason.kind` | 主な原因と確認点 |
| --- | --- |
| `http_destination_invalid` | `https://` でない、認証情報や `#...` を含む、または URL 形式・ホスト名が不正 |
| `http_destination_blocked` | ループバック・プライベート IP・Tailscale などの非公開アドレスに解決された |
| `http_destination_unreachable` | 名前解決できない、タイムアウト、またはポートへ接続できない |
| `http_destination_certificate` | TLS 証明書の期限切れ・ホスト名不一致・自己署名など |

署名鍵の形式不正も `invalid_input` になります。`whsec_` の後ろが Base64 デコード時に 24〜64 バイトかを確認します。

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

- `destinations.send` は `body` を JSON の UTF-8 本文として送り、`Content-Type: application/json`・`Content-Length`・登録済みの認証ヘッダーを付けます。`body` 省略時は空本文（`Content-Length: 0`）になります。
- 1 回の HTTP 送受信の制限時間は 10 秒です。
- `destinations.send` と `destinations.get` は、`429`・`500` 以上、名前解決失敗・接続拒否で初回を含め最大 3 回、全体で 60 秒まで試行します。再送間隔は 250 ミリ秒・500 ミリ秒で、有効な `Retry-After` があれば従います。
- 届いたか確定できず `unknown_result`（[操作のエラー](../reference/context.md#操作のエラーalpacaworkerror)）になった場合、自動再送しません。署名付き配信では再送時も同じ `webhook-id` を維持し、`webhook-timestamp` と `webhook-signature` は試行ごとに計算し直します。受信側では `webhook-id` で重複を判定します。

## 受信側での署名検証

受信側には `whsec_` 付きの共有鍵を設定します。`whsec_` を除いた部分を Base64 デコードした鍵で、`${webhook-id}.${webhook-timestamp}.${rawBody}` の HMAC-SHA256 を計算し、`webhook-signature` と照合します。

alpacawork が送る署名は `v1,<Base64の署名>` の 1 つですが、[Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md#verifying-signatures) では空白区切りの複数署名が入ることがあるため、いずれかが一致すれば受け付けます。本文を JSON 解析する前に検証し、検証後に `webhook-id` を記録して二重処理を防ぎます。

現在時刻の前後 5 分（300 秒）を許容する検証関数と受信サーバーの例です。`receiver.mjs` として保存し、インターネット公開の HTTPS リバースプロキシの背後に置いて `WEBHOOK_SECRET='whsec_…' node receiver.mjs` で起動します。この例には処理本体と処理済み `webhook-id` の重複判定が入っていないため、本番では自前の処理と保存先での重複判定を足します。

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

返した `204` は `destinations.send` の戻り値の `status` に入ります。
