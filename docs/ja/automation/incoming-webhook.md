# 受信 Webhook（HTTP 受信 URL）

HTTP の受信 URL（受信 Webhook）で外部呼び出し（`signal`）の自動化を実行するための設定手順と仕様です。CI からの全体手順や CLI・MCP からの実行方法は [外部からの実行](external-calls.md) を参照してください。

## 受信 URL の作成と送信

画面では、外部呼び出し（`signal`）の自動化の「概要」タブで「CLI の呼び出し方法」を開き、「受信 URL を作成」を押します。作成後は「受信 URL と呼び出し方法」から表示・コピー・再発行できます。

POST で呼び出すには、有効な版のトリガーが外部呼び出し（`signal`）である必要があります。「有効な版」は現在の実行に使う版、「保存した最新の版」は次に有効にするときに使う版です。保存し直しても、有効にし直すまでは前の版で動作します。受信 URL を初めて作成するときは、保存した最新の版も `signal` にします。すでに URL がある場合は、`hook get` で取得して使えます。

受信 URL を作成する例です。alpacawork に接続できる自分の端末で1回だけ実行します。

```sh
hash=$(alpacawork automation get --automation A1 | jq -er '.automation.hash')
alpacawork automation hook new --automation A1 --expected-hash "$hash"
alpacawork automation hook get --automation A1 | jq -er '.url'
```

`automation.hash` は自動化の現在の状態を表す値で、コードの変更を保存したり、名前・有効状態・受信 URL を変更したりすると変わります。自動化を有効にする前にも受信 URL を作成できます。同じ自動化に `hook new` を重ねても、既存の URL は変わりません。受信 URL を先に作成した場合は、初回作成で `automation.hash` が変わるため、有効にする直前に取り直します。

`hook get` は `/hooks/…` を含む受信 URL を返します。URL の先頭は、サーバーに `--public-host` が設定されていればその HTTPS アドレス、設定されていなければ CLI が接続したローカルの HTTP アドレスです。別の PC や CI から呼び出すための設定は [ネットワーク要件とリモート接続手順](external-calls.md#ネットワーク要件とリモート接続手順) にあります。

URL を取り直す代わりに、先頭の `http://127.0.0.1:5499` などを設定済みの HTTPS アドレスに置き換えることもできます。`/hooks/…` の部分はそのまま使います。

CI などから送信する例です。`ALPACAWORK_WEBHOOK_URL` に受信 URL、`DELIVERY_ID` に出来事ごとの照合用 ID を渡します。同じ出来事を再送するときは、同じ `DELIVERY_ID` を使います。

```sh
set -eu
: "${ALPACAWORK_WEBHOOK_URL:?}" "${DELIVERY_ID:?}"
reply=$(mktemp)
trap 'rm -f "$reply"' 0
data=$(jq -cn --arg id "$DELIVERY_ID" '{id: $id, status: "failed"}')
code=$(curl -sS --max-time 30 -o "$reply" -w '%{http_code}' \
  -H 'Content-Type: application/json' -H "Idempotency-Key: $DELIVERY_ID" \
  --data-binary "$data" "$ALPACAWORK_WEBHOOK_URL")
case "$code" in
  200|202) jq -e '.receipt.status | . == "accepted" or . == "coalesced"' "$reply" >/dev/null && exit 0 ;;
esac
printf 'Webhook HTTP %s\n' "$code" >&2
cat "$reply" >&2
exit 1
```

この例は、ステータスコードと `receipt.status` を確認し、受け付けられた場合のみ成功で終了します。`curl` の `--fail-with-body` だけでは不十分です。`204`（自動化が無効）と、`receipt.status` が `skipped` の `200`・`202` は、`--fail-with-body` を付けても終了コードは `0` です。

## 受付結果

新しい呼び出しには `202` と次の形式の受付結果が返ります。

```json
{
  "automation": {"id": "A1", "project": "P1"},
  "receipt": {
    "id": "8c54436e-cb7e-4b8f-9548-4bfb054f632e",
    "at": "2026-12-13T07:03:46.547Z",
    "status": "accepted",
    "reasonKind": null
  },
  "duplicate": false
}
```

| `receipt.status` | 意味 | 呼び出し側の対応 |
| --- | --- | --- |
| `accepted` | 新しい呼び出しを受け付けた | [実行履歴の取得](external-calls.md#実行履歴の取得) の手順で追跡する |
| `coalesced` | すでに待機中の回（1回分の実行履歴）に今回の呼び出しを追加した | [実行履歴の取得](external-calls.md#実行履歴の取得) の手順で追跡する |
| `skipped` | 受付の時点でスキップされた | `receipt.reasonKind` で理由を確認する |

- `receipt.status` が `skipped` のとき、`receipt.reasonKind` は1日の上限に達した場合の `daily_limit` か、最後に動く日を過ぎた場合の `automation_expired` です。`accepted` と `coalesced` では `null` です。
- 受付後にその回がスキップされた場合は、実行履歴で理由を確認します。

## リクエスト仕様

- `POST` に `Content-Type: application/json` を付け、UTF-8 の JSON を本文に渡します。空の本文は受け付けられません。
- 本文と、解析した値を JSON にしたときのサイズは、それぞれ 64 KiB（65,536 バイト）までです。オブジェクト・配列の入れ子は最上位を1として8段までです。
- 受信 URL のトークンが認証に使われ、API キーや署名ヘッダーは不要です。Standard Webhooks や送信元サービスの署名は検証しません。

## 重複防止と上限

- 重複防止には `Idempotency-Key` を使います。ない場合は `webhook-id` を使います。採用するヘッダーには、前後の空白を除いて1〜512文字の値を1つ渡します。
- 両方省略すると受信ごとに新しいキーが付き、`event.items[].key` は `null` になります。
- 受付記録は、同じ呼び出しかを照合するための記録です。対応する回の終了から7日を過ぎたものは自動で削除します。
- 同じ自動化の受付記録を照合し、同じキーと同じ JSON が見つかると、CLI・受信 URL・MCP をまたいでも前の受付結果が返ります。受信 URL では `200` が返り、`receipt.id` は前回と同じで、`duplicate` は `true` になります。
- 重複の照合には、解析した JSON の値を使います。文字列の外の空白やオブジェクトのキーの順序が違っても同じと見なし、配列の要素の順序や文字列の中の空白は区別します。
- 同じ自動化の受付記録を照合し、同じキーに対応する JSON が今回と異なる場合、受信 URL は `409`（`idempotency_conflict`）を返します。
- 受信 URL では、自動化が無効な場合の `204`、1分の受付上限に達した場合の `429`、リクエストの検査や本文の受信時間切れによる `400`・`403`・`404`・`408`・`413`、メンテナンス中の `503` が、照合より先に返ることがあります。受付記録の上限による `409`（`busy`）は、新しい呼び出しと分かった後に返ります。
- 受信 URL と `automation signal` は受付上限を共有します。自動化ごとに1分12件、同じ alpacawork サーバーで受け付ける全自動化の合計で1分60件までです。再送もこの件数に含まれます。

## HTTP ステータスコード

| HTTP | 意味 | 呼び出し側の対応 |
| --- | --- | --- |
| `202` | 新しい呼び出しを受け付け、JSON を返す | `receipt.status` を確認し、[実行履歴の取得](external-calls.md#実行履歴の取得) の手順で追跡する |
| `200` | 同じキーと同じ本文を受け付け済み（`duplicate: true`） | 前の受付結果を受け取り、再送を止める |
| `204` | 有効な受信 URL で自動化が無効（空の本文） | 自動化を有効にしてから送信する |
| `400` | ヘッダー、JSON、UTF-8、入れ子の不正 | ヘッダーと本文の形式を修正する |
| `403` | サーバーが Host または Origin を拒否 | 接続先のホスト設定と送信時の Origin を確認する |
| `404` | URL・トークンが無効、または `POST` 以外 | URL とメソッドを確認する |
| `404` | 参照する版（有効な版、なければ保存した最新の版）のトリガーが `signal` 以外 | 自動化のトリガーを確認する |
| `408` | 本文が5秒以内に届き切らず切断（空の本文） | 同じキーと同じ本文で再送する |
| `409` | 同じキーに異なる本文、または受付記録が上限を超えた | `error.code` を確認し、`idempotency_conflict` はキーと本文を確認、`busy` は受付記録が空いてから再送する |
| `413` | 本文または解析後の JSON が 64 KiB（65,536 バイト）を超えた | 送信データを減らす |
| `429` | 1分の受付上限に達した（`Retry-After: 60`、空の本文） | 60秒待ってから同じキーと同じ本文で再送する |
| `503` | メンテナンス中など一時的に処理できない | 時間をおいて同じキーと同じ本文で再送する |

- 受付記録は自動化ごとに2,048件、同じ alpacawork サーバー全体で32,768件までです。どちらかの上限に達すると、新しい呼び出しには `409` と `error.code: busy` が返ります。[重複防止と上限](#重複防止と上限) のとおり、対応する回の終了から7日を過ぎた記録は自動で削除されます。受け付けられなかった呼び出しは、空きができてから同じキーと同じ本文で再送します。1分の受付上限とは別のため、60秒待っても空くとは限りません。
- 表は alpacawork が受信 URL を処理するときの主な応答です。受信処理で予期しない障害が発生した場合も `503` が返ります。
- 応答が返らず受付を確認できないときは、時間をおいて、同じ受信 URL に同じ `Idempotency-Key` と同じ JSON を再送します。前の受付記録が残っていて照合できれば、`200` と `duplicate: true` が返り、新しい呼び出しは追加されません。最初の送信でキーを指定しなかった場合や、受付記録が削除された後は、再送による重複を防げません。

同じキーで異なる本文を送信したときに返る `409` の本文の例です。

```json
{"error":{"code":"idempotency_conflict","message":"Signal key belongs to different data","retry":"reread"}}
```

`error.retry` の値の意味は [CLI からの実行](external-calls.md#cli-からの実行) にあります。

## 受信 URL の再発行・削除

接続できる環境からは、受信 URL を知っているだけで呼び出せます。URL が漏れた場合や不要になった場合は、再発行または削除します。

| コマンド | 引数 | 成功時の JSON |
| --- | --- | --- |
| `alpacawork automation hook get` | `--automation A1` | `{url}` |
| `alpacawork automation hook rotate` | `--automation A1 --expected-hash HASH` | `{automation}` |
| `alpacawork automation hook delete` | `--automation A1 --expected-hash HASH` | `{automation}` |

- 再発行・削除の `--expected-hash` には、`automation get` でその時点の `automation.hash` を取り直して渡します。
- 再発行には、保存した最新の版のトリガーが `signal` である必要があります。
- 再発行・削除の後は古い URL が無効になります。
- 画面では「受信 URL と呼び出し方法」から再発行できます。URL のみを削除する操作は CLI の `hook delete` です。
- 受信 URL の作成は、自分で行うかコーディネーターに依頼できます。URL の読み取り・再発行・削除は、CLI で行う場合は自分の端末から実行します。
