# 外部からの実行

CI やスクリプト、ほかのサービスから自動化を実行し、結果を確認する手順と方法の選び方です。

## 連携方法の選び方

| やりたいこと | 使う方法 | 詳しいページ |
| --- | --- | --- |
| HTTP（`curl` やスクリプト）で特定の自動化を呼び出す | 受信 Webhook（HTTP 受信 URL） | [受信 Webhook（HTTP 受信 URL）](incoming-webhook.md) |
| 端末やシェルスクリプトから自動化を呼び出す・今すぐ実行する | CLI（`automation signal`・`automation run now`） | [CLI・MCP からの実行](cli-and-mcp.md) |
| AI ツール（MCP クライアント）から呼び出す | MCP（`alpacawork_read`・`alpacawork_write`） | [CLI・MCP からの実行](cli-and-mcp.md#mcp-からの実行) |
| Node.js プログラムから呼び出す・タスクや履歴を扱う | SDK（`AlpacaworkClient`・`sendHook`） | [SDK のはじめ方](../sdk/README.md) |
| 自動化から外部 HTTPS サービスへ送信する | 送信 Webhook（`destinations.send`） | [送信 Webhook（外部への送信）](outgoing-webhook.md) |

- 内部の HTTP API を直接呼ぶ方法は互換性を約束していません。Node.js からは [SDK](../sdk/README.md)、HTTP からは [受信 Webhook](incoming-webhook.md) を使ってください。
- 別の PC や CI から呼ぶには [リモート接続の設定](remote-connection.md) が必要です。
- 自動化の作成・有効化や、確認待ちタスクの受け入れ・差し戻しは画面または CLI で行います。

## CI からの実行手順

外部から `signal` で実行できるのは、トリガーが外部呼び出し（`signal`）の自動化です。

1. `signal` の自動化を作り、有効にします（[チュートリアル](../tutorial.md)・[CLI での作成と更新](cli-workflow.md)。`signal` の最小の `main.ts` は [外部呼び出し（`signal`）のとき](cli-workflow.md#外部呼び出しsignalのとき) にあります）。
2. HTTP（`curl`）または SDK の `sendHook` で呼ぶ場合は、受信 URL を作成して控えます（[受信 URL の作成と送信](incoming-webhook.md#受信-url-の作成と送信)）。CLI や `AlpacaworkClient` では受信 URL は不要です。
3. 同じ PC や、すでに alpacawork へ接続できるランナーでは設定不要です。別の PC や CI から呼ぶ場合は、接続できるランナーを用意します（[リモート接続の設定](remote-connection.md)）。
4. 受信 URL への POST、SDK（`sendHook`・`aw.automations.signal`）、CLI（`automation signal`）、または MCP（`alpacawork_write`）で呼び出します。
   - 受信 URL へ送る場合は、受信 URL を CI のシークレットとして渡します。
   - 重複防止キー（`Idempotency-Key`・`--key`・`key`）には、出来事ごとに一意で再送時に変わらない値を渡します。
   - GitHub Actions でジョブの再実行を別呼び出しにしたいときは `${{ github.run_id }}-${{ github.run_attempt }}` を使います。
5. 応答の受付結果を確認し、実行回を追跡します（[受付結果と対応する回の追跡](#受付結果と対応する回の追跡)）。

1 日の上限や実行間隔（[config.limits](../reference/program.md#configlimits)）により、外部呼び出しも待機またはスキップになります。

## 受付結果と対応する回の追跡

受信 Webhook（HTTP `202` / `200`）、CLI の `automation signal`、SDK の `automations.signal` は共通形式で受付結果を返します。SDK の `sendHook` の戻り値は [`sendHook(input, options?)`](../sdk/reference.md#sendhookinput-options) にあります。

```json
{
  "automation": { "id": "A3", "project": "P1" },
  "receipt": {
    "id": "8c54436e-cb7e-4b8f-9548-4bfb054f632e",
    "at": "2026-12-13T07:03:46.547Z",
    "runNumber": 12,
    "status": "accepted",
    "reasonKind": null
  },
  "duplicate": false
}
```

| `receipt.status` | 意味 | 呼び出し側の対応 |
| --- | --- | --- |
| `accepted` | 新しい呼び出しを受け付けた | `receipt.runNumber` で実行回を追跡する |
| `coalesced` | すでに待機中の回にまとめた | `receipt.runNumber`（まとめ先の番号）で追跡する |
| `skipped` | 受付の時点でスキップされた | `receipt.reasonKind` で理由を確認する（`daily_limit` または `automation_expired`） |

`receipt.runNumber` には、新規受付・まとめ・スキップのいずれでも対応する実行回の番号が入ります。同じキーの再送でも最初と同じ番号が返ります。

### 実行回の追跡

呼んだ直後の `run get` は `state: "running"` を返すことがあります。`run.finishedAt` に時刻が入るまで `run get` を繰り返し、終わったら `run.summary` と `run.report` で結果を読みます。

#### すでに送った呼び出しを追う

CLI・HTTP・SDK のどれで送った呼び出しでも、控えた自動化 ID と `receipt.runNumber` を入れて `run get` を実行します。

```sh
AUTOMATION_ID=A3
RUN_NUMBER=ここにreceipt.runNumberを入れる
alpacawork automation run get --automation "$AUTOMATION_ID" --number "$RUN_NUMBER"
```

#### 新しく送って追う

CLI で新しく呼び出しを送って応答の `receipt.runNumber` を取り出し、`automation run get` に渡す例です（`jq` が要ります）。`--key` は出来事ごとに変えます。

```sh
AUTOMATION_ID=A3
RUN_NUMBER=$(alpacawork automation signal --automation "$AUTOMATION_ID" \
  --key build-42 --data '{"status":"failed"}' | jq -er '.receipt.runNumber')
alpacawork automation run get --automation "$AUTOMATION_ID" --number "$RUN_NUMBER"
```

Node.js SDK では `aw.automations.runs.wait({ automationId, runNumber: sent.receipt.runNumber }, { timeoutMs })` で完了まで待てます（例は [自動化を呼び出して結果を読む](../sdk/README.md#自動化を呼び出して結果を読む)）。

- `state` の意味は [実行の状態（AutomationRunState）](../sdk/reference.md#実行の状態automationrunstate)、CLI オプションは [CLI コマンド](../reference/cli.md#テスト実行履歴) にあります。受付後にスキップされた理由は実行回の `run.reasonKind`・`run.reason` で確認します。
- 同じ日・同じ理由でスキップされた回が先の回にまとまる場合の扱いは [実行履歴の取得と完了待ち](../sdk/reference.md#実行履歴の取得と完了待ち) にあります。
- 呼び出しごとの結果を外部へ自動で返したいときは、受け取る側を [受信側での署名検証](outgoing-webhook.md#受信側での署名検証) の例のように用意し、呼び出し本文と `destinations.send` の両方に同じ照合用 ID を入れて返ってきた ID で呼び出しと対応づけます（[送信コードの例](outgoing-webhook.md#送信コードの例)）。1 バッチで 20 件を超えた呼び出しは `event.items` から押し出されるため、呼び出し側にタイムアウト処理も置きます。

## 重複防止と受付記録の保持

受信 Webhook・CLI（`automation signal`）・MCP・SDK（`automations.signal` / `sendHook`）で共通のルールです。HTTP ステータスコードごとの応答は [HTTP ステータスコード](incoming-webhook.md#http-ステータスコード) にあります。

| 項目 | 仕様 |
| --- | --- |
| 保持期間 | 対応する実行回の終了から 7 日を過ぎた受付記録は自動で削除される。バックアップからの復元時も引き継がれない |
| 同じキーの再送 | 同じ自動化に同じキーと同じ JSON を送ると、経路をまたいでも前の受付結果が `duplicate: true` で返り、二重に実行されない。受信 URL では自動化が有効かどうかをキー照合より先に確かめる。同じキーに別の JSON を送ると競合エラーになる（CLI・MCP は `idempotency_conflict`、SDK は `conflict`） |
| JSON の同一判定 | 解析後の JSON の値で照合する。文字列外の空白とオブジェクトのキー順は区別せず、配列の要素順と文字列内の空白は区別する |
| 受付レート上限 | 全経路で共有され、自動化ごとに 1 分 12 件、サーバー全体で 1 分 60 件まで（再送も含む） |
| 受付記録の容量上限 | 自動化ごとに 2,048 件、サーバー全体で 32,768 件まで。達すると新しい呼び出しは拒否される（CLI・MCP は `busy`、SDK は `temporary`） |
