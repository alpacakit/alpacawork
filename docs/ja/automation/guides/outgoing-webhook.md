# 送信 Webhook（外部への送信）

自動化から登録済みの外部 HTTPS サービスへ通知やデータを送信する手順と仕様です。`run` の中で `aw.destinations.send` を呼び出し、送信する本文はコード側で組み立てます（操作の仕様は [destinations.send](../reference/context.md#destinationssend) にあります）。

## 送信先の条件

- 送信先は、alpacawork サーバーから接続できる公開 IP の HTTPS ホストが必要です。
- ループバック、プライベートアドレス、Tailscale のアドレス帯などは拒否されます。リダイレクトは追いません。

## 送信先の登録

送信先は、`config.uses.destinations` に宣言した名前でプロジェクトに登録します。署名鍵を付けない場合は画面でも CLI でも登録できます。署名鍵を付ける場合は CLI で登録します。

### 画面から登録する（署名鍵なし）

1. 送信先を使う自動化の「内容」タブを開きます。
2. 「送信先」の欄で「設定」（変更するときは「変更」）を押します。
3. 「送信先 URL」と、必要なら「認証ヘッダー」（例 `Authorization: Bearer ...` や `X-API-Key: abc123`）を入力し、「保存」を押します。

URL と認証ヘッダーは保存後に画面には表示されません。画面には署名鍵の入力欄がないため、署名鍵が付いている送信先を画面から保存し直すと既存の署名鍵は外れます。

### CLI から登録する（署名鍵あり・なし）

署名鍵を付ける場合は、先に共有鍵を生成します。

```sh
printf 'whsec_%s\n' "$(openssl rand -base64 32)"
```

自分の端末から `destination set` で登録します（認証ヘッダーが不要な場合は `--header` を、署名鍵が不要な場合は `--signing-key` を省きます）。URL や認証ヘッダーをコマンド引数へ直接書かずに渡したい場合は、代替オプション `--url-file`・`--header-file` を使えます。

```sh
export RECEIVER_URL=https://receiver.example.com/hook
export WEBHOOK_SECRET=whsec_ここに生成した鍵を入れる

alpacawork automation destination set --under P1 --name notify \
  --url "$RECEIVER_URL" \
  --header "Authorization: Bearer ..." \
  --signing-key "$WEBHOOK_SECRET"
```

ファイルや標準入力から渡す例です。

```sh
printf '%s' "Authorization: Bearer ..." | \
  alpacawork automation destination set --under P1 --name notify \
    --url-file /abs/path/to/receiver-url.txt \
    --header-file - \
    --signing-key "$WEBHOOK_SECRET"
```

| オプション | 役割と指定条件 |
| --- | --- |
| `--url-file <path>` | `--url` の代わりに UTF-8 の通常ファイル（絶対パス）または `-`（標準入力）から URL を読む。`--url` とは併用不可 |
| `--header-file <path>` | `--header` の代わりに UTF-8 の通常ファイル（絶対パス）または `-`（標準入力）から認証ヘッダーを読む。`--header` とは併用不可 |

- 標準入力（`-`）は 1 回のコマンドで 1 項目にだけ使えます（`--url-file -` と `--header-file -` の併用は不可）。

成功すると `{"destinations":[{"name":"notify","host":"receiver.example.com","ready":true,"usedBy":[]}]}` の形式で返ります（URL 全体・認証ヘッダー・署名鍵は応答に含まれません）。

- `--signing-key` は、`whsec_` に続けて Base64 で表した 24〜64 バイトの共有鍵を受け付けます。
- 鍵を付けずに `destination set` で保存し直すと、既存の署名鍵は外れます。
- 署名鍵がある送信先への `destinations.send`（テストでの実送信を含む）では、`webhook-id`・`webhook-timestamp`・`webhook-signature` ヘッダーが自動で付きます。
- `destinations.get` には署名は付きません。`--header` で `webhook-` から始まるヘッダーを上書きすることはできません。

### 登録時の接続確認で失敗するとき

登録時にサーバーから送信先への接続確認が行われます。確認するのは名前解決・TCP 接続・TLS 証明書の検証のみで、指定パスへの HTTP リクエストは送りません。URL の形式検証や接続確認で失敗すると、`error.code` は `invalid_input` になり、具体的な原因が `error.reason.kind` に入ります。

| `error.reason.kind` | 主な原因と確認点 |
| --- | --- |
| `http_destination_invalid` | `https://` でない、URL に認証情報（`user:pass@`）やフラグメント（`#...`）が含まれる、または URL 形式・ホスト名が不正。正しい HTTPS URL を指定する |
| `http_destination_blocked` | ループバック・プライベート IP・Tailscale などの非公開アドレスに解決された。公開 IP の HTTPS ホストを指定する |
| `http_destination_unreachable` | 名前解決できない、タイムアウト、またはポートへ接続できない。alpacawork サーバーから対象ホストへ接続できるか確認する |
| `http_destination_certificate` | TLS 証明書の期限切れ・ホスト名不一致・自己署名など、証明書の検証に失敗した。有効な証明書を設定する |

署名鍵の形式が合わない場合も `error.code` は `invalid_input` になります。`whsec_` で始まり、残りが Base64 デコード時に 24〜64 バイトになるかを確認します。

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

- `destinations.send` では、`body` を指定すると `JSON.stringify` した UTF-8 本文として送信され、`Content-Type: application/json`・`Content-Length`・登録済みの認証ヘッダーが付きます。`body` を省略した場合は空の本文で送信され、この場合も `Content-Type: application/json` と `Content-Length: 0` が付きます。
- 1 回の HTTP 送受信の制限時間は 10 秒です。
- `destinations.send` と `destinations.get` のどちらも、`429`・`500` 以上の応答、名前解決失敗・接続拒否などの再送可能な失敗では、初回を含め最大 3 回、全体で 60 秒まで試行します。再送間隔は通常 1 回目 250 ミリ秒、2 回目 500 ミリ秒で、有効な `Retry-After` があればその値に従います。
- `destinations.send` で届いたか確認できず `unknown_result`（[操作のエラー](../reference/context.md#操作のエラーalpacaworkerror)）になった場合、alpacawork は自動再送しません。受信側で処理後に `5xx` が返るなどして同じ配信が再送されることもあるため、署名付き配信では再送時も同じ `webhook-id` を維持し（`webhook-timestamp` と `webhook-signature` は各試行ごとに計算し直します）、受信側では `webhook-id` で重複を判定します。

## 受信側での署名検証

受信側には送信先に登録した `whsec_` 付きの共有鍵を設定します。HMAC-SHA256 の鍵には、`whsec_` を除いた部分を Base64 デコードしたバイト列を使います。`webhook-id`、`webhook-timestamp`（Unix 秒）、受け取ったままの生本文を `.` でつないで署名を計算し、`webhook-signature` と照合します。

alpacawork が送る署名は `v1,<Base64の署名>` の 1 つですが、[Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md#verifying-signatures) では鍵の切り替えなどで空白区切りの複数署名が入ることがあるため、いずれかが一致すれば受け付けます。本文を JSON 解析する前に検証し、検証後に `webhook-id` を記録して二重処理を防ぎます。

次の例は現在時刻の前後 5 分（300 秒）を許容する検証関数と受信サーバーです。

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
