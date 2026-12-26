# 受信 Webhook（HTTP 受信 URL）

HTTP の受信 URL（受信 Webhook）で外部呼び出し（`signal`）の自動化を実行する手順と仕様です。CI からの全体手順や結果の追跡は [外部からの実行](external-calls.md)、別の PC からの接続は [リモート接続の設定](remote-connection.md) にあります。

## 受信 URL の作成と送信

### 1. 受信 URL を作る

`signal` の自動化で受信 URL を作成します（有効にする前でも作成できます）。まだ `signal` の自動化が無いときは、[外部呼び出し（`signal`）のとき](cli-workflow.md#外部呼び出しsignalのとき) の `main.ts` を登録します。

- 画面から作るとき: その自動化の詳細画面の「概要」タブで「CLI の呼び出し方法」を開き、「受信 URL を作成」を押します。作成後は「受信 URL と呼び出し方法」からコピーや再発行ができます。
- CLI から作るとき: 次のコマンドで受信 URL を作り（`hook new`、最初の 1 回だけ）、URL を表示します（`hook get`）。自分の端末で実行し、`A3` は対象の自動化 ID に置き換えます。このページの CLI 例には `jq` が要ります。
- 受信 URL を知る人は誰でも実行できるため、秘密として扱います。

```sh
AUTOMATION_ID=A3
HASH=$(alpacawork automation get --automation "$AUTOMATION_ID" | jq -er '.automation.hash')
alpacawork automation hook new --automation "$AUTOMATION_ID" --expected-hash "$HASH"
alpacawork automation hook get --automation "$AUTOMATION_ID" | jq -er '.url'
```

- 初めて作成するときは、保存した最新の版のトリガーが `signal` である必要があります。初回作成で `automation.hash` が変わるため、続けて有効化するときは `automation get` で取り直します。
- `hook get` は `--public-host` が設定済みならその HTTPS URL、未設定なら接続先のホストを付けた URL を返します。先頭のオリジンだけを設定済みの HTTPS アドレスに差し替えて使うこともできます。

### 2. 自動化を有効にする

受信 URL を作ったら、自動化を有効にします（[有効にする](../tutorial.md#4-有効にする) または [CLI での作成と更新](cli-workflow.md#5-内容を確認して有効にする)）。無効のまま送ると `204` が返ります。

### 3. HTTP POST で送る

有効な版のトリガーが `signal` の自動化へ `curl` で送る例です（`jq` が要ります）。次のコードを `send.sh` として保存し、`ALPACAWORK_WEBHOOK_URL='…' DELIVERY_ID=build-42 sh send.sh` で実行します。`ALPACAWORK_WEBHOOK_URL` に受信 URL、`DELIVERY_ID` に出来事ごとの照合用 ID を渡し、再送時も同じ `DELIVERY_ID` を使います。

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

`curl --fail-with-body` だけでは `204`（自動化が無効）や `receipt.status: "skipped"` でも終了コード `0` になるため、ステータスコードと `receipt.status` の両方を確認します。成功時は受付結果の JSON が出力されるため、`receipt.runNumber` で実行回を追跡できます（[受付結果と対応する回の追跡](external-calls.md#受付結果と対応する回の追跡)）。

## リクエスト仕様

- `POST`、`Content-Type: application/json`、UTF-8 の JSON 本文が必要です。空の本文は不可です。
- 生本文と解析後の JSON は、それぞれ 64 KiB（65,536 バイト）までです。配列・オブジェクトの入れ子は最上位を 1 として 8 段までです。
- 受信 URL のトークンで識別するため、API キーや署名ヘッダーは不要です。送信元サービスの署名は検証しません。

## 重複防止ヘッダー

`Idempotency-Key` を優先し、なければ `webhook-id` を使います。前後の空白を除いて 1〜512 文字の値を 1 つ渡します。両方省くと受信ごとに新しいキーが付き、`event.items[].key` は `null` になります。

保持期間・JSON の同一判定・レート上限と容量上限は全経路で共通です（[重複防止と受付記録の保持](external-calls.md#重複防止と受付記録の保持)）。

## HTTP ステータスコード

| HTTP | 意味 | 呼び出し側の対応 |
| --- | --- | --- |
| `202` | 新しい呼び出しを受け付けた | `receipt.status` を確認する（`skipped` のときは実行されていない）。追跡は [受付結果と対応する回の追跡](external-calls.md#受付結果と対応する回の追跡) |
| `200` | 同じキーと同じ本文を受け付け済み（`duplicate: true`） | 前の受付結果を受け取り、再送を止める |
| `204` | 有効な受信 URL だが自動化が無効（空の本文） | 自動化を有効にしてから送信する |
| `400` | ヘッダー、JSON、UTF-8、入れ子の不正 | ヘッダーと本文を修正する |
| `403` | サーバーが Host または Origin を拒否 | 接続先ホスト設定と Origin を確認する |
| `404` | URL・トークンが無効、`POST` 以外、または対象版のトリガーが `signal` 以外 | URL・メソッド・自動化のトリガーを確認する |
| `408` | 本文が 5 秒以内に届き切らず切断（空の本文） | 同じキーと同じ本文で再送する |
| `409` | 同じキーに別本文（`idempotency_conflict`）、または受付記録が容量上限（`busy`） | `error.code` を確認する。前者は同じ出来事の送り直しなら元の本文で送り、別の出来事なら新しいキーを使う。後者は空きができてから再送する |
| `413` | 本文または解析後の JSON が 64 KiB 超え | 送信データを減らす |
| `429` | 1 分の受付上限に達した（`Retry-After: 60`、空の本文） | 60 秒待ってから同じキーと同じ本文で再送する |
| `503` | メンテナンス中や一時障害 | 時間をおいて同じキーと同じ本文で再送する |

応答が返らず受付を確認できないときは、時間をおいて同じ受信 URL に同じ `Idempotency-Key` と同じ JSON を再送します。同じキーに別の本文を送ったときの `409` 応答例です（`error.retry` は [CLI コマンド](../reference/cli.md#エラー出力と-errorretry)）。

```json
{"error":{"code":"idempotency_conflict","message":"Signal key belongs to different data","retry":"reread"}}
```

## 受信 URL の再発行と削除

URL が漏れたときや不要になったときは、自分の端末から再発行または削除します。古い URL は直ちに無効になります。

```sh
AUTOMATION_ID=A3
HASH=$(alpacawork automation get --automation "$AUTOMATION_ID" | jq -er '.automation.hash')
alpacawork automation hook rotate --automation "$AUTOMATION_ID" --expected-hash "$HASH"
```

削除するときは `hook delete` を使います。失効するのは受信 URL だけで、自動化の稼働版は維持されます。

```sh
AUTOMATION_ID=A3
HASH=$(alpacawork automation get --automation "$AUTOMATION_ID" | jq -er '.automation.hash')
alpacawork automation hook delete --automation "$AUTOMATION_ID" --expected-hash "$HASH"
```

- 画面からは「受信 URL と呼び出し方法」の「再発行」のみ行えます。
- 受信 URL 未作成の自動化に `hook rotate`・`hook delete` を実行すると `not_found` になります。再発行には最新版のトリガーが `signal` である必要があります。
