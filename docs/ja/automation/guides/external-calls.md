# 外部からの実行

CI やスクリプト、ほかのサービスから自動化を実行し、結果を確認するまでの全体像と、方法の選び方です。

## 連携方法の選び方

| やりたいこと | 使う方法 | 詳しいページ |
| --- | --- | --- |
| HTTP（`curl` やスクリプト）で特定の自動化を呼び出す | 受信 Webhook（HTTP 受信 URL） | [受信 Webhook（HTTP 受信 URL）](incoming-webhook.md) |
| 端末やシェルスクリプトから自動化を呼び出す・今すぐ実行する | CLI（`automation signal`・`automation run now`） | [CLI・MCP からの実行](cli-and-mcp.md) |
| AI ツール（MCP クライアント）から呼び出す | MCP（`alpacawork_read`・`alpacawork_write`） | [CLI・MCP からの実行](cli-and-mcp.md#mcp-からの実行) |
| Node.js プログラムから呼び出す・タスクや履歴を扱う | SDK（`AlpacaworkClient`・`sendHook`） | [SDK のはじめ方](../sdk/README.md) |
| 別の PC や CI から接続できるようにする | Tailscale Serve と `--public-host` | [リモート接続の設定](remote-connection.md) |
| 自動化から外部 HTTPS サービスへ送信する | 送信 Webhook（`destinations.send`） | [送信 Webhook（外部への送信）](outgoing-webhook.md) |
| 自分のリポジトリで自動化を作成・登録する | CLI（`automation new`・`save`・`enable`） | [CLI での作成と更新](cli-workflow.md) |

- 内部の HTTP API を直接呼ぶ方法は互換性を約束していません。Node.js からは [SDK](../sdk/README.md)、HTTP からは [受信 Webhook](incoming-webhook.md) を使ってください。
- 外部からの実行、タスク操作、実行履歴の取得は、alpacawork と同じ PC か、[リモート接続の設定](remote-connection.md) を満たす別の PC から利用できます。
- 自動化の作成・有効化や、確認待ちタスクの受け入れ・差し戻しは画面または CLI で行います。

## CI からの実行手順

外部から `signal` を送信して実行できるのは、トリガーが外部呼び出し（`signal`）の自動化です。受信 Webhook・CLI・MCP・SDK のいずれからも送信できます。

1. トリガーが `signal` の自動化を作成し、有効にします（[チュートリアル](../tutorial.md) または [CLI での作成と更新](cli-workflow.md)）。
2. HTTP（`curl`）または SDK の `sendHook` で呼ぶ場合は、[受信 URL の作成と送信](incoming-webhook.md#受信-url-の作成と送信) の手順で受信 URL を作成して控えます。CLI や `AlpacaworkClient` で呼ぶ場合は受信 URL は不要です。
3. alpacawork へ接続できるランナーを用意します（[リモート接続の設定](remote-connection.md)）。
4. 受信 URL へ POST、SDK の `sendHook`・`aw.automations.signal`、CLI の `automation signal`、または MCP（`alpacawork_write` の `automation signal`）で呼び出します。
   - 受信 URL を知っていれば接続先から呼び出せるため、CI にはシークレットとして渡します。
   - 重複防止キー（`Idempotency-Key`・`--key`・`key`）には、出来事ごとに一意で再送時に変わらない値を指定します。
   - GitHub Actions でジョブの再実行を新しい呼び出しにしたい場合は `${{ github.run_id }}-${{ github.run_attempt }}` を使います（`github.run_id` だけだと再実行で同じ値になります）。
5. 応答の受付結果を確認し、実行結果を追跡します（[受付結果と対応する回の追跡](#受付結果と対応する回の追跡)）。

`limits`（1 日の上限や前の回からの間隔など）の設定により、外部呼び出しも待機またはスキップになります（[config.limits](../reference/program.md#configlimits)）。

## 受付結果と対応する回の追跡

受信 Webhook（HTTP `202` / `200`）、CLI の `automation signal`、SDK の `automations.signal` は、次の共通形式で受付結果を返します。SDK の `sendHook` の戻り値は [`sendHook(input, options?)`](../sdk/reference.md#sendhookinput-options) にあります。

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
| `accepted` | 新しい呼び出しを受け付けた | `receipt.runNumber` を渡して実行回を追跡する（[実行回の追跡](#実行回の追跡)） |
| `coalesced` | すでに待機中の回に今回の呼び出しをまとめた | `receipt.runNumber`（まとめ先の番号）を渡して追跡する（[実行回の追跡](#実行回の追跡)） |
| `skipped` | 受付の時点でスキップされた | `receipt.reasonKind` で理由を確認する（スキップ回も `receipt.runNumber` で読める） |

- `receipt.runNumber` には、新規受付・`coalesced` のまとめ先・`skipped` の記録先のいずれでも、対応する実行回の番号が入ります（同じキーの再送では最初と同じ番号が返ります）。
- `receipt.reasonKind` は `accepted`・`coalesced` では `null`、受付時に `skipped` になったときの理由コード（型は非空の `string`）です。現在の `signal` の受付で `skipped` になる理由は `daily_limit`（1 日の上限到達）と `automation_expired`（`limits.until` 超過）の 2 つです。
- 受付のあとに回が見送られた場合（`condition` の拒否・クールダウン・前のタスク待機など）は受付時の `receipt.reasonKind` ではなく、`receipt.runNumber` で取得した実行回の `run.state`（`'skipped'`）・`run.reasonKind`・`run.reason` で確認します。

### 実行回の追跡

受付応答の `receipt.runNumber` がそのまま対応する実行回の番号です。`accepted` でも `coalesced` でも、履歴一覧から探し直す必要はありません。

- **CLI から確認する**: `alpacawork automation run get --automation "$AUTOMATION_ID" --number "$RUN_NUMBER"` で状態と結果を取得します。
- **Node.js SDK から待つ**: `aw.automations.runs.wait({ automationId, runNumber: sent.receipt.runNumber }, { timeoutMs })` で完了まで待てます（1 回だけ読むときは `aw.automations.runs.get`）。利用例は [SDK のはじめ方（例 2）](../sdk/README.md#例-2-自動化を呼び出して結果を読む) にあります。
- **まとめられた見送り回（`skipped`）の番号**: 同じ日・同じ理由で見送られた回は、先の回に 1 つへまとめられることがあります。まとめられたあとも、受け取った `receipt.runNumber` のまま `automation run get` や `automations.runs.get`・`automations.runs.wait` で引けますが、まとめ先の回が返るため、返る `run.number` は受け取った番号と異なり `count` が増えています（番号を記録や照合に使う場合は注意してください）。返る `run.event` や `event`（`ref`・`items` など）もまとめ先の回のもので、受け取った呼び出しの内容とは異なることがあります。

呼び出しごとの結果を外部へ自動で受け取りたい場合は、呼び出し本文と `destinations.send` の送信本文の両方に同じ照合用 ID を入れて送り返す構成が使えます（[送信コードの例](outgoing-webhook.md#送信コードの例)。ただし 1 バッチに 20 件を超えてまとまった呼び出しは `event.items` から押し出されるため、送信先への配信失敗も含めて照合用 ID のタイムアウト処理を置きます）。

### CLI での履歴の確認

`automation signal` の応答から `receipt.runNumber` を取り出し、そのまま `automation run get` に渡して詳細を読みます（最近の回をまとめて見るときは `automation run list` を使います）。

```sh
AUTOMATION_ID=A3
RUN_NUMBER=$(alpacawork automation signal --automation "$AUTOMATION_ID" \
  --key build-42 --data '{"status":"failed"}' | jq -er '.receipt.runNumber')
alpacawork automation run get --automation "$AUTOMATION_ID" --number "$RUN_NUMBER"
```

- `runs[]` や `run` の `state` と `finishedAt` で進行状況を確認します。終了すると `finishedAt` に時刻が入ります。`state` の値と意味は [実行の状態（AutomationRunState）](../sdk/reference.md#実行の状態automationrunstate) にあります。
- `run` の要約は `summary`、詳細な報告は `run get` の `run.report`、失敗の詳細は `error`・`reasonKind`・`reason` に入ります。
- オプションと出力の詳細は [CLI コマンド](../reference/cli.md#テスト実行履歴)、Node.js からの取得は [SDK のはじめ方（例 2）](../sdk/README.md#例-2-自動化を呼び出して結果を読む) にあります。

## 重複防止と受付記録の保持

受信 Webhook・CLI（`automation signal`）・MCP・SDK（`automations.signal` / `sendHook`）で共通のルールです。受信 Webhook における各 HTTP ステータスコードの意味と対応は [HTTP ステータスコード](incoming-webhook.md#http-ステータスコード) にあります。

- 受付記録の保持期間: 対応する実行回の終了から 7 日を過ぎた受付記録は自動で削除されます。サーバーをバックアップから復元したときも受付記録は引き継がれません。
- 同じキーでの再送: 同じ自動化の受付記録に同じキーと同じ JSON があると、受信 Webhook・CLI・MCP・SDK をまたいでも前の受付結果が `duplicate: true` で返り、二重に実行されません。ただし受信 URL では、自動化が有効かどうかをキーの照合より先に確かめます（HTTP 応答は [HTTP ステータスコード](incoming-webhook.md#http-ステータスコード)、`sendHook` の戻り値は [`sendHook(input, options?)`](../sdk/reference.md#sendhookinput-options) にあります）。同じキーに異なる JSON を送ると競合エラーになります（HTTP 応答は [HTTP ステータスコード](incoming-webhook.md#http-ステータスコード)、CLI・MCP は `idempotency_conflict`、SDK は `conflict`）。
- JSON の同一判定: 解析した JSON の値で照合します。文字列外の空白やオブジェクトのキー順は区別せず、配列の要素順や文字列内の空白は区別します。
- 受付レート上限: すべての経路で共有され、自動化ごとに 1 分 12 件、サーバー全体で 1 分 60 件までです（再送も含みます）。
- 受付記録の容量上限: 自動化ごとに 2,048 件、サーバー全体で 32,768 件までです。達すると新しい呼び出しは受け付けられません（CLI・MCP は `busy` / SDK は `temporary`）。
