# 受信 Webhook（HTTP 受信 URL）

HTTP の受信 URL（受信 Webhook）で外部呼び出し（`signal`）の自動化を実行する手順と仕様です。CI からの全体手順や受付結果の追跡は [外部からの実行](external-calls.md)、別の PC からの接続設定は [リモート接続の設定](remote-connection.md) にあります。

## 受信 URL の作成と送信

画面では、`signal` 自動化の「内容」タブで「CLI の呼び出し方法」を開き、「受信 URL を作成」を押します。作成後は「受信 URL と呼び出し方法」から「表示」「隠す」「受信 URL をコピー」「再発行」ができます。

POST で呼び出すには、有効な版のトリガーが `signal` である必要があります。受信 URL を初めて作成するときは、保存した最新の版も `signal` にします。

CLI で受信 URL を作成して取得する例です（alpacawork に接続できる自分の端末で 1 回実行します。`A3` は対象の自動化 ID に置き換えます）。

```sh
AUTOMATION_ID=A3
HASH=$(alpacawork automation get --automation "$AUTOMATION_ID" | jq -er '.automation.hash')
alpacawork automation hook new --automation "$AUTOMATION_ID" --expected-hash "$HASH"
alpacawork automation hook get --automation "$AUTOMATION_ID" | jq -er '.url'
```

- 自動化を有効にする前にも受信 URL を作成できます。初回作成で `automation.hash` が変わるため、続けて有効化する場合は `automation get` で取り直します。すでに URL がある自動化に `hook new` を重ねても既存 URL は変わりません。
- `hook get` は `/hooks/...` を含む URL を返します。サーバーに `--public-host` が設定されていればその HTTPS アドレス、未設定ならリクエストを受け取ったホストのアドレス（ローカルの端末から実行した場合はローカルの HTTP アドレス）が先頭に付きます。先頭のオリジンだけを設定済みの HTTPS アドレスに差し替えて使うこともできます（[リモート接続の設定](remote-connection.md)）。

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
  200|202)
    if jq -e '.receipt.status | . == "accepted" or . == "coalesced"' "$reply" >/dev/null; then
      cat "$reply"
      exit 0
    fi
    ;;
esac
printf 'Webhook HTTP %s\n' "$code" >&2
cat "$reply" >&2
exit 1
```

`curl --fail-with-body` だけでは、`204`（自動化が無効）や `receipt.status: "skipped"` の `200`・`202` でも終了コード `0` になるため、この例のようにステータスコードと `receipt.status` の両方を確認します。成功時は受付結果の JSON（`receipt.id`・`receipt.runNumber` を含む）が標準出力に出るため、そのまま `receipt.runNumber` で実行回を追跡できます（応答の形式と追跡手順は [受付結果と対応する回の追跡](external-calls.md#受付結果と対応する回の追跡) にあります）。

## リクエスト仕様

- メソッドは `POST`、`Content-Type: application/json`、UTF-8 の JSON 本文が必要です（空の本文は不可）。
- 送信された生本文と、解析後に JSON にしたときのサイズは、それぞれ 64 KiB（65,536 バイト）までです。オブジェクト・配列の入れ子は最上位を 1 として 8 段までです。
- 受信 URL のトークンで識別するため、API キーや署名ヘッダーは不要です。Standard Webhooks や送信元サービスの署名は検証しません。

## 重複防止ヘッダー

受付記録の保持期間・JSON の同一判定・レート上限と容量上限は全経路で共通です（[重複防止と受付記録の保持](external-calls.md#重複防止と受付記録の保持)）。重複一致・別本文・上限超過時の HTTP 応答は [HTTP ステータスコード](#http-ステータスコード) にあります。

- 重複防止ヘッダー: `Idempotency-Key` を優先し、なければ `webhook-id` を使います。前後の空白を除いて 1〜512 文字の値を 1 つ渡します。両方省略すると受信ごとに新しいキーが付き、`event.items[].key` は `null` になります。

## HTTP ステータスコード

| HTTP | 意味 | 呼び出し側の対応 |
| --- | --- | --- |
| `202` | 新しい呼び出しを受け付け、JSON を返した | `receipt.status` を確認し、[受付結果と対応する回の追跡](external-calls.md#受付結果と対応する回の追跡) に従って追跡する |
| `200` | 同じキーと同じ本文を受け付け済み（`duplicate: true`） | 前の受付結果を受け取り、再送を止める |
| `204` | 有効な受信 URL だが自動化が無効（空の本文） | 自動化を有効にしてから送信する |
| `400` | ヘッダー、JSON、UTF-8、入れ子の不正 | ヘッダーと本文を修正する |
| `403` | サーバーが Host または Origin を拒否 | 接続先ホスト設定と Origin を確認する |
| `404` | URL・トークンが無効、`POST` 以外、または対象版のトリガーが `signal` 以外 | URL・メソッド・自動化のトリガーを確認する |
| `408` | 本文が 5 秒以内に届き切らず切断（空の本文） | 同じキーと同じ本文で再送する |
| `409` | 同じキーに別本文（`idempotency_conflict`）、または受付記録が容量上限（`busy`） | `error.code` を確認し、前者はキーと本文を確認、後者は空きができてから再送する |
| `413` | 本文または解析後の JSON が 64 KiB 超え | 送信データを減らす |
| `429` | 1 分の受付上限に達した（`Retry-After: 60`、空の本文） | 60 秒待ってから同じキーと同じ本文で再送する |
| `503` | メンテナンス中や一時障害 | 時間をおいて同じキーと同じ本文で再送する |

応答が返らず受付を確認できない場合は、時間をおいて同じ受信 URL に同じ `Idempotency-Key` と同じ JSON を再送します。保持条件と重複判定の詳細は [重複防止と受付記録の保持](external-calls.md#重複防止と受付記録の保持) にあります。

同じキーで異なる本文を送ったときの `409` の本文例です（`error.retry` の意味は [CLI コマンド](../reference/cli.md#エラー出力と-errorretry) にあります）。

```json
{"error":{"code":"idempotency_conflict","message":"Signal key belongs to different data","retry":"reread"}}
```

## 受信 URL の再発行と削除

URL が漏れた場合や不要になった場合は再発行または削除します。再発行・削除の後は古い URL が無効になります。

```sh
AUTOMATION_ID=A3
HASH=$(alpacawork automation get --automation "$AUTOMATION_ID" | jq -er '.automation.hash')
alpacawork automation hook rotate --automation "$AUTOMATION_ID" --expected-hash "$HASH"
```

削除するときは `hook delete` を使います（画面では「受信 URL と呼び出し方法」から「再発行」のみ行えます）。`hook delete` で失効するのは受信 URL だけで、自動化の稼働版は維持されます（自動化自体を止めるには画面の「無効にする」または `alpacawork automation disable` を使います）。

```sh
HASH=$(alpacawork automation get --automation "$AUTOMATION_ID" | jq -er '.automation.hash')
alpacawork automation hook delete --automation "$AUTOMATION_ID" --expected-hash "$HASH"
```

- 受信 URL がまだ作成されていない自動化に `hook rotate`・`hook delete` を実行すると `not_found` になります。
- 再発行には、保存した最新の版のトリガーが `signal` である必要があります。
- 受信 URL の読み取り・再発行・削除を CLI で行う場合は自分の端末から実行します。
