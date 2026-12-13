# 外から呼ぶ・外へ送る

CI やスクリプト、ほかのサービスから自動化を動かす方法と、自動化の結果を外へ送る方法の一覧です。コマンド例の `A1`・`P1` は、自分の alpacawork にある自動化とプロジェクトの ID に置き換えて使います。プロジェクト ID は `alpacawork task list --kind project` で調べます（[コマンドで作る](automations.md#コマンドで作る)）。

## 方法の一覧

| したいこと | 方法 |
| --- | --- |
| HTTP（受信 Webhook）で自動化を動かす | [HTTP の受信 URL](#http-の受信-url) |
| コマンドで自動化を動かす | [コマンド](#コマンド)（`automation signal`） |
| AI ツール（MCP）から呼ぶ | [AI ツール（MCP）](#ai-ツールmcp) |
| 外部プロジェクトから SDK を `import` して呼ぶ | なし。Node.js からは [コマンド](#コマンド) を起動するか、[受信 URL](#http-の受信-url) へ送る |
| REST API で呼ぶ | 外部向けの互換性を約束した公開 API はなし |
| 自分のリポジトリで自動化を書いて入れる | [コマンドで作る](automations.md#コマンドで作る) |
| 自動化から外へ送る（送信 Webhook） | [自動化から外へ送る](#自動化から外へ送る) |
| 動いた結果を外から読む | [動いた結果を外から読む](#動いた結果を外から読む) |

- 外から動かす方法と結果を読む方法は、alpacawork と同じ PC か、[届く範囲](#届く範囲)にある別の PC から使えます。
- 自動化の `main.ts` に書く `import type … from 'alpacawork'` は、`automation types` が書き出す型定義を読む行で、外から呼ぶライブラリではありません。
- 画面と CLI が使う HTTP API はありますが、外部プログラム向けの公開 API としての互換性は約束していません。外部から HTTP で自動化を呼ぶには [受信 URL](#http-の受信-url)、タスクの取得・依頼には CLI か [MCP](#ai-ツールmcp) を使います。

## 外から自動化を動かす

外から `signal` を送って動かせるのは、トリガーが外部呼び出し（`signal`）の自動化です。CLI・HTTP の受信 URL・MCP から送れます。

CI から自動化を動かすまでの手順です。

1. トリガーが外部呼び出し（`signal`）の自動化を作り、有効にします（[作ってから有効にするまで](automations.md#作ってから有効にするまで)）。
2. HTTP で呼ぶ場合は、[HTTP の受信 URL](#http-の受信-url) を作って控えます。CLI で呼ぶ場合は受信 URL は不要です。
3. alpacawork の接続先に届くランナーを使います。CLI で呼ぶ場合は、そのランナーに CLI を入れて接続先を指定します（[届く範囲](#届く範囲)）。
4. `curl` なら [受信 URL](#http-の受信-url) へ POST し、CLI なら [コマンド](#コマンド)（`automation signal`）を実行します。
   - 接続先に届く環境では、受信 URL を知っていれば呼び出せるため、CI には受信 URL 全体をシークレットとして渡します。
   - `Idempotency-Key` や `--key` には、出来事ごとに異なり、同じ出来事を送り直すときは変わらない値を使います。
   - CI の1実行につき1件送るなら、実行 ID を使えます。
   - GitHub Actions では、失敗したジョブを再実行しても `github.run_id` は同じで、`github.run_attempt` が増えます。再実行を新しい呼び出しとして送りたい場合は、重複防止キーに `${{ github.run_id }}-${{ github.run_attempt }}` を使います。
5. 受付結果の JSON が返ったら、`receipt.status` が `accepted`・`coalesced`・`skipped` のどれかを確認します。HTTP `204` の場合は、自動化が無効で受付結果は返りません。受け付けた後の実行結果の確認と照合は [動いた結果を外から読む](#動いた結果を外から読む) にあります。

1日の上限や前の回からの間隔など、`limits` の設定によって外部呼び出しもスキップまたは待機になります（[config の項目](automations.md#config-の項目)）。このページの「回」は、自動化の1回分の実行履歴で、待機中やスキップも含みます。

### HTTP の受信 URL

画面では、外部呼び出し（`signal`）の自動化の「概要」タブで「CLI の呼び出し方法」を開き、「受信 URL を作成」を押します。作成後は「受信 URL と呼び出し方法」から表示・コピー・再発行できます。

POST で呼ぶには、有効な版のトリガーが外部呼び出し（`signal`）である必要があります。「有効な版」は現在の実行に使う版、「保存した最新の版」は次に有効にするときに使う版です。保存し直しても、有効にし直すまでは前の版で動きます。受信 URL を初めて作るときは、保存した最新の版も `signal` にします。すでに URL があれば、`hook get` で取得して使えます。

受信 URL を作る例です。alpacawork に届く自分の端末で1回だけ実行します。

```sh
hash=$(alpacawork automation get --automation A1 | jq -er '.automation.hash')
alpacawork automation hook new --automation A1 --expected-hash "$hash"
alpacawork automation hook get --automation A1 | jq -er '.url'
```

`automation.hash` は自動化の現在の状態を表す値で、コードの変更を保存したり、名前・有効状態・受信 URL を変更したりすると変わります。自動化を有効にする前にも受信 URL を作れます。同じ自動化に `hook new` を重ねても、既存の URL は変わりません。受信 URL を先に作った場合は、初回作成で `automation.hash` が変わるため、有効にする直前に取り直します。

`hook get` は、サーバーに `--public-host` が設定されていればその HTTPS アドレスを、設定されていなければ CLI が接続したローカルの HTTP アドレスを使います。別の PC や CI から呼ぶための設定は [届く範囲](#届く範囲) の手順にあります。

URL を取り直す代わりに、先頭の `http://127.0.0.1:5499` などを設定済みの HTTPS アドレスに置き換えることもできます。`/hooks/…` の部分はそのまま使います。

CI などから送る例です。`ALPACAWORK_WEBHOOK_URL` に受信 URL、`DELIVERY_ID` に出来事ごとの照合用 ID を渡します。同じ出来事を送り直すときは、同じ `DELIVERY_ID` を使います。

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

この例は、ステータスと `receipt.status` を確かめ、受け付けられた場合だけ成功で終わります。`curl` の `--fail-with-body` だけでは足りません。`204`（自動化が無効）と、`receipt.status` が `skipped` の `200`・`202` は、`--fail-with-body` を付けても終了コードは `0` です。

#### 受付結果

新しい呼び出しには `202` と次の形の受付結果が返ります。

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

| `receipt.status` | 何が起きたか | 呼ぶ側がすること |
| --- | --- | --- |
| `accepted` | 新しい呼び出しを受け付けた | [動いた結果を外から読む](#動いた結果を外から読む) の手順で追う |
| `coalesced` | すでに待機中の回に今回の呼び出しを追加した | [動いた結果を外から読む](#動いた結果を外から読む) の手順で追う |
| `skipped` | 受付の時点でスキップされた | `receipt.reasonKind` で理由を確認する |

- `receipt.status` が `skipped` のとき、`receipt.reasonKind` は、1日の上限に達した場合の `daily_limit` か、最後に動く日を過ぎた場合の `automation_expired` です。`accepted` と `coalesced` では `null` です。
- 受付後にその回がスキップされた場合は、実行履歴で理由を確認します。

#### リクエストの条件

- `POST` に `Content-Type: application/json` を付け、UTF-8 の JSON を本文に渡します。空の本文は受け付けられません。
- 本文と、解析した値を JSON にしたときのサイズは、それぞれ 64 KiB（65,536 バイト）までです。オブジェクト・配列の入れ子は最上位を1として8段までです。
- 受信 URL のトークンが認証に使われ、API キーや署名ヘッダーは不要です。Standard Webhooks や送信元サービスの署名は検証しません。

#### 重複防止と上限

- 重複防止には `Idempotency-Key` を使います。無い場合は `webhook-id` を使います。採用するヘッダーは前後の空白を除いて1〜512文字の値を1つ渡します。
- 両方省くと受信ごとに新しいキーが付き、`event.items[].key` は `null` になります。
- 受付記録は、同じ呼び出しかを照合するための記録です。キーと本文のハッシュ、受付 ID・時刻・状態・理由、対応する実行番号を残します。対応する回の終了から7日を過ぎたものは自動で削除します。
- 同じ自動化の受付記録を照合し、同じキーと同じ JSON が見つかると、CLI・受信 URL・MCP をまたいでも前の受付結果が返ります。受信 URL では `200` が返り、`receipt.id` は前回と同じで、`duplicate` は `true` になります。
- 重複の照合には、解析した JSON の値を使います。文字列の外の空白やオブジェクトのキーの順序が違っても同じと見なし、配列の要素の順序や文字列の中の空白は区別します。
- 同じ自動化の受付記録を照合し、同じキーに対応する JSON が今回と異なる場合、受信 URL は `409`（`idempotency_conflict`）を返します。
- 受信 URL では、自動化が無効な場合の `204`、1分の受付上限に達した場合の `429`、リクエストの検査や本文の受信時間切れによる `400`・`403`・`404`・`408`・`413`、メンテナンス中の `503` が、照合より先に返ることがあります。受付記録の上限による `409`（`busy`）は、新しい呼び出しと分かった後に返ります。
- 受信 URL と `automation signal` は受付上限を共有します。自動化ごとに1分12件、同じ alpacawork サーバーで受け付ける全自動化の合計で、1分60件までです。再送もこの件数に入ります。

#### 返る HTTP ステータス

| HTTP | 意味 | 呼ぶ側がすること |
| --- | --- | --- |
| `202` | 新しい呼び出しを受け付け、JSON を返す | `receipt.status` を確認し、[動いた結果を外から読む](#動いた結果を外から読む) の手順で追う |
| `200` | 同じキーと同じ本文を受け付け済み（`duplicate: true`） | 前の受付結果を受け取り、再送を止める |
| `204` | 有効な受信 URL で自動化が無効（空の本文） | 自動化を有効にしてから送る |
| `400` | ヘッダー、JSON、UTF-8、入れ子の不正 | ヘッダーと本文の形を直す |
| `403` | サーバーが Host または Origin を拒否 | 接続先のホスト設定と送信時の Origin を確かめる |
| `404` | URL・トークンが無効、または `POST` 以外 | URL とメソッドを確かめる |
| `404` | 参照する版（有効な版、なければ保存した最新の版）のトリガーが `signal` 以外 | 自動化のトリガーを確かめる |
| `408` | 本文が5秒以内に届き切らず切断（空の本文） | 同じキーと同じ本文で送り直す |
| `409` | 同じキーに異なる本文、または受付記録が上限を超えた | `error.code` を見て、`idempotency_conflict` はキーと本文を確認し、`busy` は受付記録が空いてから再送する |
| `413` | 本文または解析後の JSON が 64 KiB（65,536 バイト）を超えた | 送るデータを減らす |
| `429` | 1分の受付上限に達した（`Retry-After: 60`、空の本文） | 60秒待ってから同じキーと同じ本文で再送する |
| `503` | メンテナンス中など一時的に処理できない | 時間をおいて同じキーと同じ本文で再送する |

- 受付記録は自動化ごとに2,048件、同じ alpacawork サーバー全体で32,768件までです。どちらかの上限に達すると、新しい呼び出しには `409` と `error.code: busy` が返ります。[重複防止と上限](#重複防止と上限) のとおり、対応する回の終了から7日を過ぎた記録は自動で削除されます。受け付けられなかった呼び出しは、空きができてから同じキーと同じ本文で再送します。1分の受付上限とは別なので、60秒待っても空くとは限りません。
- 表は alpacawork が受信 URL を処理するときの主な応答です。受信処理で予期しない障害が起きた場合は `503` が返ります。ヘッダーが大きすぎる場合の `431` や、接続経路の中継サーバーが返す `500` など、表にない応答を受け取ることもあります。
- 応答が返らず受付を確認できないときは、時間をおいて、同じ受信 URL に同じ `Idempotency-Key` と同じ JSON を送ります。前の受付記録が残っていて照合できれば、`200` と `duplicate: true` が返り、新しい呼び出しは追加されません。最初の送信でキーを指定しなかった場合や、受付記録が削除された後は、再送による重複を防げません。

同じキーで異なる本文を送ったときに返る `409` の本文の例です。

```json
{"error":{"code":"idempotency_conflict","message":"Signal key belongs to different data","retry":"reread"}}
```

`error.retry` の値の意味は [コマンド](#コマンド) にあります。

### コマンド

`automation signal` で、有効な外部呼び出し（`signal`）の自動化へ呼び出しを届けます。CI や外部のスクリプトからも、`automation signal` で送れます。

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

- 成功時は標準出力へ JSON を返します。形は上の [受付結果](#受付結果) の例と同じです。
- CLI がエラーで終わると、終了コードは `0` 以外になり、標準エラーに JSON が出ます。`error.code` と `error.retry` を確認します。`error.retry` は、入力を直すか中止する `fix`、最新の値を読み直してから判断する `reread`、時間をおいて同じ内容で再送できる `later`、書き込み済みか確かめる `check` のいずれかです。書き込み結果が不明で `error.detail.operation.checkCommand` があれば、再送する前にそのコマンドを実行します。
- 終了コードが `0` でも、`receipt.status` が `skipped` なら処理はスキップされています。
- `--key` を省くと、`--op-id` が重複判定に使われ、`event.items[].key` は `null` になります。`--op-id` は CLI の書き込みを識別する操作 ID で、自分で指定でき、省くと CLI が UUID を付けます。
- サーバーと同じ PC では、既定で `http://127.0.0.1:5499` を使えます。別の PC から使う準備と接続先の指定は [届く範囲](#届く範囲) にあります。
- 人・コーディネーター・同じプロジェクトのタスクの AI が `signal` を送れます。ただし、自動化が作ったタスクの AI は送れません。

外部の Node.js スクリプトから呼ぶ場合は、CLI を子プロセスとして起動し、標準出力を JSON として読めます。接続先は `ALPACAWORK_SERVER` で渡します。CLI がエラーで終わると `execFileSync` は例外を投げ、標準エラーの JSON は例外の `stderr` に入ります。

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

外部の MCP クライアントからは、`automation signal`、`task get`、`task request` を呼べます。受信 URL を読む `automation hook get` と、今すぐ1回実行する `automation run now` は MCP からは使えません。この2つは、AI の実行や会話に紐づかない端末で、CLI から実行します。

### 届く範囲

受信 URL・CLI・MCP は、いずれも alpacawork と同じ PC から呼べます。別の PC から呼ぶには、Tailscale Serve（Tailscale の VPN 内でサービスを HTTPS で利用できるようにする機能）などで設定した非公開の HTTPS ホストへ届く必要があります。サーバー全体のインターネット公開はサポート対象外です。

別の PC や CI から呼ぶまでの手順です。Tailscale を使う例です。

1. alpacawork を動かす PC と、呼ぶ側の PC（CI のランナーなど）を、同じ Tailscale のネットワーク（tailnet）に参加させます。手元の端末なら、Tailscale を入れて同じアカウントでログインします。GitHub が用意するランナーの場合は、この節の GitHub Actions の段落にある方法を使います。
2. alpacawork を動かす PC で `alpacawork workspace url` を実行します。`publicUrl` に HTTPS の URL が出ていて、呼ぶ側からその URL を開ける場合は、手順5へ進みます。[スマートフォンで使う](remote.md#スマートフォンで使う) の手順を済ませていれば、すでに設定されていることがあります。
3. `tailscale serve status` で alpacawork 用の HTTPS の入口を確認します。あればその URL を手順4で使います。なければ、`alpacawork workspace url` の `localUrl` に出るポートを使い、`tailscale serve --bg --https=443 http://127.0.0.1:<ポート>` で入口を作ります。Linux では `sudo` が要ることがあります。HTTPS を有効にする案内の URL が出たら、開いて設定します。
4. 出た HTTPS URL から `https://` と末尾の `/` を除いた小文字の名前（例 `work.example.ts.net`、ポートがあればポートも）を、`alpacawork setup --yes --public-host <名前>`（[コマンド](reference.md#コマンド)）に渡します。
5. HTTP で呼ぶ場合は、alpacawork を動かす PC の、AI の実行や会話に紐づかない端末で `alpacawork automation hook get --automation A1` を実行し、返った受信 URL を呼ぶ側に渡します。CLI で呼ぶ場合は、呼ぶ側で `--server` に手順2で確認した `publicUrl` または手順4で設定した `https://<名前>` を指定します。

別の PC（CI のランナーなど）で CLI を使うには、Node.js 24.16 以降を用意して CLI を入れます。導入の詳しい手順は [はじめかた](getting-started.md) にあります。稼働中の alpacawork に接続するだけなら、その PC で `alpacawork setup` は不要です。通常の CLI 接続に alpacawork のログインや API キーはありません。

```sh
npm install -g alpacawork
alpacawork --server https://work.example.ts.net automation get --automation A1
```

`--server` には `https://work.example.ts.net` のように、スキームとホスト、必要ならポートまでを指定します。受信 URL の `/hooks/…` やクエリは付けません。接続先は `ALPACAWORK_SERVER` でも指定でき、`--server` が優先されます。

GitHub Actions から使うには、ランナーが alpacawork の接続先に届く必要があります。GitHub が用意するランナーは、追加設定なしでは VPN 内などの非公開の接続先に届きません（[GitHub の説明](https://docs.github.com/en/actions/concepts/runners/private-networking)）。[Tailscale 公式の GitHub Action](https://tailscale.com/docs/integrations/github/github-action)（`tailscale/github-action`）を使うと、tailnet に参加させられます。このように接続先のネットワークにつなぐか、alpacawork の接続先に届く場所に置いたセルフホストランナーから CLI または POST を使います。

GitHub のクラウド側 Webhook から非公開 URL へ直接は届きません。GitHub の Webhook 配信そのものを受ける場合は、別途中継で GitHub の署名を検証し、非公開ネットワーク内の受信 URL に転送する構成が取れます。alpacawork にその中継機能はありません。

### 受け取った呼び出しの読み方

渡した JSON は `event.items[].data` に入ります。`event` の項目と例は [トリガーと event の外部呼び出し（signal）](automation-triggers.md#外部呼び出しsignal) にあります。

## 自動化から外へ送る

受信 URL や `automation signal` の応答で分かるのは、呼び出しの受付状況です。実行結果は履歴に残ります。登録した HTTPS サービスへ通知やデータを届けるには、`run` で `context.destinations.send` を呼びます。送る本文は、`run` の中で自分で決めます。

署名鍵を付けない送信先は、画面でも登録できます（[作ってから有効にするまで](automations.md#作ってから有効にするまで)）。署名鍵を付けるときは、下の [署名](#署名) のコマンドで登録します。送る操作は [destinations.send](automation-context.md#destinationssend) にあります。

### 送信先の条件

- 送信先は、サーバーから届く公開 IP の HTTPS ホストが必要です。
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

alpacawork automation destination set --under P1 --name notify \
  --url "$RECEIVER_URL" --signing-key "$WEBHOOK_SECRET"
```

応答は `{"destinations":[{"name":"notify","host":"receiver.example.com","ready":true,"usedBy":[]}]}` の形です。URL 全体や署名鍵は応答に出ません。

- `--signing-key` には、`whsec_` に続けて Base64 で表した24〜64バイトの共有鍵を登録できます。
- 画面に署名鍵の入力欄はありません。鍵を付けずに送信先を保存し直すと、既存の鍵は外れます。
- 署名鍵がある送信先への実送信では `webhook-id`、`webhook-timestamp`、`webhook-signature` が付きます。テストでの実送信にも付きます。
- `destinations.get` に署名は付きません。`--header` で `webhook-` から始まるヘッダーを上書きすることはできません。

### 送る例

`notify` を送信先に登録しておきます。この例は、[HTTP の受信 URL](#http-の受信-url) の例で送った失敗通知を受け取り、照合用の `id` と処理結果をまとめて返します。`config` と `run` の書き方は [プログラムの形](automations.md#プログラムの形) にあります。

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

### 受信側に届く内容

`body` は `JSON.stringify` した UTF-8 の本文として届き、`Content-Type: application/json`、バイト数を示す `Content-Length`、登録していれば送信先の認証ヘッダーが付きます。HTTP の送受信は1回10秒までです。

`429`・`500` 以上の応答や、名前解決の失敗・接続拒否などでは、初回を含め最大3回、全体で60秒まで試します。再送までの待ち時間は通常1回目が250ミリ秒、2回目が500ミリ秒で、有効な `Retry-After` があればその指定に従います。

届いたか確認できず `unknown_result`（[操作のエラー](automation-context.md#操作のエラー)）になった場合は再送しません。受信側で処理した後に `5xx` が返るなどして同じ配信が再び届くことがあるため、署名付きの配信は同じ `webhook-id` で重複を判定できます。

### 受信側で署名を確かめる

受信側には、送信先に登録した `whsec_` 付きの共有鍵を設定します。HMAC-SHA256 の鍵には、`whsec_` を取り除いた部分を Base64 でデコードしたバイト列を使います。`webhook-timestamp` は Unix 時刻の秒です。`webhook-id`、`webhook-timestamp`、受け取ったままの本文をピリオドでつないで署名を計算し、`webhook-signature` と照合します。

alpacawork が送る署名は `v1,<Base64の署名>` の1つです。[Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md#verifying-signatures) では、鍵の切り替えなどで1つのヘッダーに複数の署名が空白区切りで入ることがあります。受信側は、信頼する鍵でいずれかの署名を検証できれば受け付けます。

許容する時刻差は受信側で決めます。仕様は時刻差の確認を求めており、公式 JavaScript 実装は現在時刻の前後5分までにしています。下の例も前後5分です。検証は、本文を JSON として読む前に行います。同じ配信を二重に処理しないよう、検証後に `webhook-id` を記録します。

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

受信サーバーの例です。先ほどの `verifyWebhook` と同じファイルに置き、`WEBHOOK_SECRET` に共有鍵を設定します。インターネットに公開した HTTPS の入口（リバースプロキシなど）から、ローカルで動くこのサーバーに転送します。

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

受信 URL と `automation signal` の応答には、実行番号（`number`）がありません。

- `receipt.status` が `accepted` なら、`automation run list --automation A1` で `event.ref`（[どの event にもある項目](automation-triggers.md#どの-event-にもある項目)）が `receipt.id` と一致する行を探し、見つかればその `number` を使います。受付後にスキップされて既存の履歴にまとまると、一致する行が残らないことがあります。
- `coalesced` の `receipt.id` は、まとめ先の `event.ref` とは異なります。送った `--key` または `Idempotency-Key` と、`automation run get` の `event.items[].key` を照合します。`items` は最新20件までなので、履歴から毎回照合できる保証はありません。

呼び出しごとの結果は、公開 IP で HTTPS を受け付ける自分のサービスへ `destinations.send` で送れます。CI で照合できるように、呼び出しの本文と送る結果の両方に同じ照合用 ID を入れます（[送る例](#送る例)）。

### 回の状態の読み方

`run list` の `runs[]` と `run get` の `run` では、`state` と `finishedAt` で進み具合を確認できます。終わると `finishedAt` に時刻が入ります。

| `state` | 意味 |
| --- | --- |
| `waiting` | 待機中 |
| `running` | 実行中 |
| `done` | 完了 |
| `skipped` | スキップ |
| `failed` | 失敗 |
| `stopped` | 中止 |

`run` が返したまとめは `runs[].summary` または `run.summary` に入ります。保存された詳しい報告は `run get` の `run.report`、失敗の詳細は `error` や `reason` で確認できます。

## 受信 URL を作り直す・消す

届く範囲にいる人なら、受信 URL を知っているだけで呼べます。URL が漏れたときや不要になったときは、再発行するか削除します。

| コマンド | 引数 | 成功時の JSON |
| --- | --- | --- |
| `alpacawork automation hook get` | `--automation A1` | `{url}` |
| `alpacawork automation hook rotate` | `--automation A1 --expected-hash HASH` | `{automation}` |
| `alpacawork automation hook delete` | `--automation A1 --expected-hash HASH` | `{automation}` |

- 再発行・削除の `--expected-hash` には、`automation get` でその時点の `automation.hash` を取り直して渡します。
- 再発行には、保存した最新の版のトリガーが `signal` であることが必要です。
- 再発行・削除の後は古い URL が無効になります。
- 画面では「受信 URL と呼び出し方法」から再発行できます。URL だけを削除する操作は CLI の `hook delete` です。
- 受信 URL の作成は、自分で行うかコーディネーターに頼めます。URL の読み取り・再発行・削除は、CLI で行う場合は自分の端末で実行します。
