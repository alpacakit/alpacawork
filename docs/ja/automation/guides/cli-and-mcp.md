# CLI・MCP からの実行

CLI や AI ツール（MCP クライアント）から自動化を呼び出す手順です。例の中の `A3` は自分の環境にある自動化 ID に置き換えて使います。別の PC から接続する設定は [リモート接続の設定](remote-connection.md) にあります。

## CLI からの実行

`automation signal` には有効な `signal` の自動化（まだ無ければ [外部呼び出し（`signal`）のとき](cli-workflow.md#外部呼び出しsignalのとき) の手順で作ります）、`automation run now` には有効な自動化（[CLI での作成と更新](cli-workflow.md)）が必要です。

### 外部呼び出し（`automation signal`）

有効な `signal` 自動化へ呼び出しを送信します。`5499` は既定の番号です。違うときは `alpacawork status` に出る URL に置き換えます。

```sh
# 同じ PC での例。別の PC では接続できる HTTPS のアドレスに置き換える
export ALPACAWORK_SERVER=http://127.0.0.1:5499

alpacawork automation signal --automation A3 \
  --key build-42 --data '{"status":"failed"}'
```

| オプション | 必須 | 説明 |
| --- | --- | --- |
| `--automation` | 必須 | 呼び出す自動化の ID（例 `A3`） |
| `--key` | 任意 | 重複防止キー（1〜512 文字）。再送時は同じキーと同じ JSON を渡す |
| `--data` | 任意 | 渡す JSON（64 KiB まで、入れ子 8 段まで）。省略時は `null` |

- 成功時は標準出力に JSON を返します（形式と実行回の追跡は [受付結果と対応する回の追跡](external-calls.md#受付結果と対応する回の追跡) にあります）。終了コード `0` でも `receipt.status` が `skipped` の場合は処理がスキップされています。
- 重複照合と受付上限は全経路で共有されます（保持期間や上限は [重複防止と受付記録の保持](external-calls.md#重複防止と受付記録の保持)）。`--key` を省略すると `--op-id`（省略時は自動生成 UUID）が重複判定に使われ、`event.items[].key` は `null` になります。
- エラー時は終了コードが `0` 以外になり、標準エラーに JSON が出ます。`error.retry` の意味は [エラー出力と error.retry](../reference/cli.md#エラー出力と-errorretry) にあります。
- あなた・コーディネーター・同じプロジェクトのタスク AI が送信できます（自動化が作ったタスクの AI は不可）。

Node.js からは通常 [SDK](../sdk/README.md) を使います。CLI を子プロセスから呼ぶ場合の例です。

```js
import { execFileSync } from 'node:child_process';

const reply = JSON.parse(execFileSync('alpacawork', [
  'automation', 'signal', '--automation', 'A3',
  '--key', 'node-build-42', '--data', JSON.stringify({ status: 'failed' }),
], { encoding: 'utf8' }));

console.log(reply.receipt.status, reply.receipt.runNumber);
```

### 今すぐ 1 回実行する（`automation run now`）

有効な自動化を、定期実行の予定時刻やイベント発生を待たずに今すぐ 1 回だけ本番実行（`mode: 'live'`）します。1 日の上限や間隔制限（`limits`）の範囲内で実行されます。呼べるのは、人・コーディネーターと、同じプロジェクトのタスクの責任者・作業者です。自動化が作ったタスクの AI は呼べません。定期実行以外で渡す `ref` やイベント JSON の用意の仕方は [定期実行以外のとき](cli-workflow.md#定期実行以外のとき) にあります。

```sh
AUTOMATION_ID=A3

# 定期実行のとき
alpacawork automation run now --automation "$AUTOMATION_ID"

# 定期実行以外のとき（候補の ref を使うときは --event-file の代わりに --event <ref>）
alpacawork automation run now --automation "$AUTOMATION_ID" --event-file ./event.json
```

出力は受け付けた回の `{ automation, run }` です。上限などにより `run.state` が `skipped` で返ることがあります。実行が始まった回は、終わりを待たずに `running` で返ります。出力の `run.number` を渡し、`run.finishedAt` に時刻が入るまで次のコマンドを繰り返します。結果の本文は `run.report` に入ります。

```sh
RUN_NUMBER=ここに出力のrun.numberを入れる
alpacawork automation run get --automation "$AUTOMATION_ID" --number "$RUN_NUMBER"
```

- 無効または削除済みの自動化は `conflict` になります。
- `schedule` 以外のトリガーで `--event` も `--event-file` も省略すると入力エラー（`invalid_input`）になります。`--event-file` に渡す JSON の形式は [トリガーと event](../reference/triggers.md) にあります。
- オプションの詳細は [CLI コマンド](../reference/cli.md#テスト実行履歴) にあります。

## MCP からの実行

MCP は初期状態では無効です。次のコマンドで有効にします。

```sh
alpacawork setup --mcp on
```

有効にすると、MCP クライアントは次のいずれかで接続できます。

- HTTP: クライアントの MCP 設定の接続先 URL に `http://127.0.0.1:5499/mcp` を指定する（`5499` は既定の番号。違うときは `alpacawork status` に出る URL の後ろに `/mcp` を付ける。別の PC からは [リモート接続の設定](remote-connection.md) で設定した HTTPS アドレスの `/mcp`）
- 標準入出力の中継: クライアントの MCP 設定で、起動コマンドに `alpacawork`、引数に `mcp` を指定する

### 公開ツールと呼び出し方

MCP サーバーが公開するツールは次の 2 つです。

| ツール名 | 用途 | 主な入力 |
| --- | --- | --- |
| `alpacawork_read` | 読み取り系コマンドの実行 | `{ command, input? }` |
| `alpacawork_write` | 書き込み系コマンドの実行 | `{ command, input?, restoreId, opId? }` |

- `command` には `automation signal`・`automation run list`・`automation run get`・`task get`・`task request` などのコマンド名を空白区切りで渡します。`input` は各コマンドの引数をオブジェクトで渡します（各コマンドの引数は `alpacawork_read` で `command: "help"` を呼んで確認できます）。
- 応答は `content[0].text` に JSON 文字列として返ります。成功時は応答オブジェクトに `restoreId` が付くため、`alpacawork_write` を呼ぶ前に直前の読み取り応答から `restoreId` をコピーして渡します。
- `opId`（1〜256 文字の可視 ASCII）は、`automation signal` などの保存を伴う書き込みコマンド（`write`）では必須、それ以外の `alpacawork_write` 対象コマンドでは指定不可です（指定すると `invalid` になります）。結果が分からず送り直すときは同じ `opId` と同じ `input` を使います。
- 失敗時は `isError: true` が付き、`content[0].text` に CLI と同じ `{ error: { code, message, retry, ... } }` の JSON 文字列が返ります。

先に `alpacawork_read` を次の入力で呼び、応答の `restoreId` を控えます。

```json
{ "command": "automation list" }
```

控えた `restoreId` を渡し、`alpacawork_write` で `automation signal` を呼びます。

```json
{
  "command": "automation signal",
  "input": {
    "automation": "A3",
    "key": "mcp-build-42",
    "data": { "status": "failed" }
  },
  "restoreId": "直前の読み取り応答のrestoreId",
  "opId": "550e8400-e29b-41d4-a716-446655440000"
}
```

### MCP からは使えないコマンド

外部の MCP クライアントはコーディネーターと同じ権限で扱われるため、端末（人）専用の次の自動化コマンドは拒否されます。また、`automation destination set` は人の直接 URL 指定が端末（人）専用、`--source-request` 経由の指定が画面のコーディネーター専用のため、外部 MCP クライアントからはどちらの経路も使えません。次のコマンドは自分の端末の CLI で実行します（有効化・「新しい版への切り替え」・受信 URL の再発行・送信先の設定は画面でもできます）。

- `automation hook get`・`automation hook rotate`・`automation hook delete`
- `automation approval set`
- `automation enable`（新しい版への切り替えが `manual`（確認してから）で、最後に有効にした版以外を有効にするときだけ）
- `automation try`（同じ設定で、最後に有効にした版以外の、`uses.coordinator: true` を宣言した版をテストするときだけ）
- `automation destination set`（人の直接指定・`--source-request` とも外部 MCP 不可）
