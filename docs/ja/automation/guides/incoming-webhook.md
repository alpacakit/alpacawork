# 受信 Webhook（HTTP 受信 URL）

HTTP の受信 URL（受信 Webhook）で外部呼び出し（`signal`）の自動化を実行する手順と仕様です。CI からの全体手順や CLI・MCP・リモート接続の設定は [外部からの実行](external-calls.md) を参照してください。

## 受信 URL の作成と送信

画面では、`signal` 自動化の「概要」タブで「CLI の呼び出し方法」を開き、「受信 URL を作成」を押します。作成後は「受信 URL と呼び出し方法」から「表示」「隠す」「受信 URL をコピー」「再発行」ができます。

POST で呼び出すには、有効な版のトリガーが `signal` である必要があります。受信 URL を初めて作成するときは、保存した最新の版も `signal` にします。

CLI で受信 URL を作成して取得する例です（alpacawork に接続できる自分の端末で 1 回実行します）。

```sh
hash=$(alpacawork automation get --automation A1 | jq -er '.automation.hash')
alpacawork automation hook new --automation A1 --expected-hash "$hash"
alpacawork automation hook get --automation A1 | jq -er '.url'
```

- 自動化を有効にする前にも受信 URL を作成できます。初回作成で `automation.hash` が変わるため、続けて有効化する場合は `automation get` で取り直します。すでに URL がある自動化に `hook new` を重ねても既存 URL は変わりません。
- `hook get` は `/hooks/...` を含む URL を返します。サーバーに `--public-host` が設定されていればその HTTPS アドレス、未設定なら接続したローカルの HTTP アドレスが先頭に付きます。先頭のオリジンだけを設定済みの HTTPS アドレスに差し替えて使うこともできます（[リモート接続手順](external-calls.md#ネットワーク要件とリモート接続手順)）。

CI などから `curl` で送信する例です。`ALPACAWORK_WEBHOOK_URL` に受信 URL、`DELIVERY_ID` に出来事ごとの照合用 ID を渡します（再送時も同じ `DELIVERY_ID` を使います）。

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

`curl --fail-with-body` だけでは、`204`（自動化が無効）や `receipt.status: "skipped"` の `200`・`202` でも終了コード `0` になるため、上の例のようにステータスコードと `receipt.status` の両方を確認します。

## 受付結果

新しい呼び出しを受け付けると、HTTP `202` と次の形式の JSON が返ります。

```json
{
  "automation": { "id": "A1", "project": "P1" },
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
| `accepted` | 新しい呼び出しを受け付けた | [実行履歴の取得](external-calls.md#実行履歴の取得) で追跡する |
| `coalesced` | すでに待機中の回に今回の呼び出しをまとめた | [実行履歴の取得](external-calls.md#実行履歴の取得) で追跡する |
| `skipped` | 受付の時点でスキップされた | `receipt.reasonKind` で理由を確認する |

- `skipped` のときの `receipt.reasonKind` は、`daily_limit`（1 日の上限到達）または `automation_expired`（`limits.until` 超過）です。`accepted`・`coalesced` では `null` です。
- 受付後にスキップされた場合は実行履歴で理由を確認します。

## リクエスト仕様

- メソッドは `POST`、`Content-Type: application/json`、UTF-8 の JSON 本文が必要です（空の本文は不可）。
- 送信された生本文と、解析後に JSON にしたときのサイズは、それぞれ 64 KiB（65,536 バイト）までです。オブジェクト・配列の入れ子は最上位を 1 として 8 段までです。
- 受信 URL のトークンで識別するため、API キーや署名ヘッダーは不要です。Standard Webhooks や送信元サービスの署名は検証しません。

## 重複防止と上限

- **重複防止ヘッダー**: `Idempotency-Key` を優先し、なければ `webhook-id` を使います。前後の空白を除いて 1〜512 文字の値を 1 つ渡します。両方省略すると受信ごとに新しいキーが付き、`event.items[].key` は `null` になります。
- **受付記録の照合と保持**: 対応する回の終了から 7 日を過ぎた受付記録は自動で削除されます。同じ自動化の受付記録に同じキーと同じ JSON が見つかると、CLI・受信 URL・MCP をまたいでも前の受付結果が返ります（受信 URL は `200`、`duplicate: true`）。
- **JSON の同一判定**: 解析した JSON の値で照合します。文字列外の空白やオブジェクトのキー順は区別せず、配列の要素順や文字列内の空白は区別します。同じキーに異なる JSON を送ると `409`（`idempotency_conflict`）になります。
- **受付レート上限**: 受信 URL と `automation signal` で共有され、自動化ごとに 1 分 12 件、サーバー全体で 1 分 60 件までです（再送も含みます）。
- **受付記録の容量上限**: 自動化ごとに 2,048 件、サーバー全体で 32,768 件までです。達すると新しい呼び出しは `409`（`busy`）になります。
- **判定の順序**: 無効時の `204`、レート上限の `429`、形式・タイムアウト等の `400`・`403`・`404`・`408`・`413`、メンテナンス中の `503` は重複照合より先に返ることがあります。容量上限の `409`（`busy`）は新しい呼び出しと分かった後に返ります。

## HTTP ステータスコード

| HTTP | 意味 | 呼び出し側の対応 |
| --- | --- | --- |
| `202` | 新しい呼び出しを受け付け、JSON を返した | `receipt.status` を確認し、[実行履歴の取得](external-calls.md#実行履歴の取得) で追跡する |
| `200` | 同じキーと同じ本文を受け付け済み（`duplicate: true`） | 前の受付結果を受け取り、再送を止める |
| `204` | 有効な受信 URL だが自動化が無効（空の本文） | 自動化を有効にしてから送信する |
| `400` | ヘッダー、JSON、UTF-8、入れ子の不正 | ヘッダーと本文を修正する |
| `403` | サーバーが Host または Origin を拒否 | 接続先ホスト設定と Origin を確認する |
| `404` | URL・トークンが無効、`POST` 以外、または対象版のトリガーが `signal` 以外 | URL・メソッド・自動化のトリガーを確認する |
| `408` | 本文が 5 秒以内に届き切らず切断（空の本文） | 同じキーと同じ本文で再送する |
| `409` | 同じキーに別本文（`idempotency_conflict`）、または受付記録が容量上限（`busy`） | `error.code` を確認し、前者はキーと本文を確認、後者は空きができてから再送する |
| `413` | 本文または解析後の JSON が 64 KiB 超え | 送信データを減らす |
| `429` | 1 分の受付上限に到達（`Retry-After: 60`、空の本文） | 60 秒待ってから同じキーと同じ本文で再送する |
| `503` | メンテナンス中や一時障害 | 時間をおいて同じキーと同じ本文で再送する |

応答が返らず受付を確認できない場合は、時間をおいて同じ受信 URL に同じ `Idempotency-Key` と同じ JSON を再送します。受付記録が残っていれば `200`・`duplicate: true` が返り、二重に実行されません（キー未指定や 7 日経過後は重複を防げません）。

同じキーで異なる本文を送ったときの `409` の本文例です（`error.retry` の意味は [CLI コマンド](../reference/cli.md#エラー出力と-errorretry) にあります）。

```json
{"error":{"code":"idempotency_conflict","message":"Signal key belongs to different data","retry":"reread"}}
```

## 受信 URL の再発行と削除

URL が漏れた場合や不要になった場合は再発行または削除します。再発行・削除の後は古い URL が無効になります。

```sh
hash=$(alpacawork automation get --automation A1 | jq -er '.automation.hash')
alpacawork automation hook rotate --automation A1 --expected-hash "$hash"
```

削除するときは `hook delete` を使います（画面では「受信 URL と呼び出し方法」から「再発行」のみ行えます）。

```sh
hash=$(alpacawork automation get --automation A1 | jq -er '.automation.hash')
alpacawork automation hook delete --automation A1 --expected-hash "$hash"
```

- 再発行には、保存した最新の版のトリガーが `signal` である必要があります。
- 受信 URL の読み取り・再発行・削除を CLI で行う場合は自分の端末から実行します。
