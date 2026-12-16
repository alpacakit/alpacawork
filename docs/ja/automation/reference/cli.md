# CLI コマンド

`alpacawork automation` 配下のコマンド一覧です。すべてのコマンドは成功時に標準出力へ JSON を返します。共通の接続先指定（`--server`・`ALPACAWORK_SERVER`）や操作 ID（`--op-id`）の詳細は [外部からの実行](../guides/external-calls.md) を参照してください。

## 実行できる主体の見方

| 表記 | 実行できる主体 |
| --- | --- |
| 人 | AI の実行や会話に紐づかない端末からの人 |
| 人・コーディネーター | 人とコーディネーター |
| 人・コーディネーター・AI | 人・コーディネーター・対象プロジェクトのタスク AI（一部制約あり） |

## 作成・更新・管理

| コマンド | 主なオプション | 実行できる主体 | 成功時の主な JSON | 説明 |
| --- | --- | --- | --- | --- |
| `automation types` | `--dir <path>` | 人・コーディネーター・AI | `{ declarations, examples }` | 型定義（`alpacawork.d.ts`・`alpacawork-zod.d.ts`）と `examples/` を書き出す |
| `automation new` | `--name <name>`・`--under <projectId>`・`--dir <path>` または `--files <json>` | 人・コーディネーター | `{ automation }` | 新しい自動化を下書きとして保存する（`--under` 省略時は全プロジェクト向け） |
| `automation save` | `--automation <id>`・`--expected-hash <hash>`・`--dir <path>` または `--files <json>` | 人・コーディネーター | `{ automation }` | 新しい版を保存する |
| `automation pull` | `--automation <id>`・`--version <digest>`・`--dir <path>` | 人・コーディネーター・AI | `{ automationId, digest, files }` | 指定した版（省略時は最新版）のソースを読み出す |
| `automation get` | `--automation <id>` | 人・コーディネーター・AI | `{ automation }` | 自動化の最新版・稼働版・AI レビュー状態・`hash` を取得する |
| `automation list` | `--under <projectId>` | 人・コーディネーター・AI | `{ automations }` | 自動化の一覧を取得する |
| `automation versions` | `--automation <id>` | 人・コーディネーター・AI | `{ versions }` | 保存済みの版一覧を取得する |
| `automation review` | `--automation <id>`・`--version <digest>` | 人・コーディネーター | `{ review }` | 指定した版の AI レビューを実行する |
| `automation enable` | `--automation <id>`・`--expected-hash <hash>`・`--acknowledge-review` | 人 | `{ automation }` | 保存済みの最新版を有効にする |
| `automation disable` | `--automation <id>` | 人・コーディネーター | `{ automation }` | 自動化を無効にする |
| `automation rename` | `--automation <id>`・`--expected-hash <hash>`・`--name <name>` | 人・コーディネーター | `{ automation }` | 表示名を変更する |
| `automation restore` | `--automation <id>`・`--expected-hash <hash>`・`--version <digest>` | 人・コーディネーター | `{ automation }` | 過去の版を最新版として復元する |
| `automation delete` | `--automation <id>`・`--expected-hash <hash>` | 人・コーディネーター | `{ automation }` | 自動化を削除する |
| `automation calendar` | `--under <projectId>`・`--start <iso>`・`--end <iso>` | 人・コーディネーター・AI | `{ items, ... }` | 指定期間の定期実行予定と完了済み実行を取得する |

## テスト・実行・履歴

| コマンド | 主なオプション | 実行できる主体 | 成功時の主な JSON | 説明 |
| --- | --- | --- | --- | --- |
| `automation preview` | `--automation <id>`・`--under <projectId>`・`--dir <path>`・`--files <json>`・`--run`・`--event <ref>`・`--event-file <path>` | 人・コーディネーター・AI | `{ candidates }` または `{ preview }` | 候補イベントの一覧取得、または `condition`（`--run` 指定時は `run` も）をプレビューする |
| `automation try` | `--automation <id>`・`--preview-hash <hash>`・`--event <ref>`・`--event-file <path>` | 人 | `{ run }` | 確認済みのプレビューを使ってテストとして 1 回実行する |
| `automation run now` | `--automation <id>`・`--event <ref>`・`--event-file <path>` | 人 | `{ run }` | 有効な自動化を上限の範囲内で今すぐ 1 回実行する |
| `automation run list` | `--automation <id>`・`--task <taskId>`・`--under <projectId>`・`--limit <1..200>`・`--cursor <token>`・`--before <number>` | 人・コーディネーター・AI | `{ runs, nextCursor }` | 実行履歴を新しい順に取得する（既定 `limit` 50） |
| `automation run get` | `--automation <id>`・`--number <n>` | 人・コーディネーター・AI | `{ run, event }` | 1 回分の実行詳細とイベントを取得する |
| `automation run stop` | `--automation <id>`・`--number <n>`・`--expected-run-version <v>` | 人・コーディネーター | `{ run }` | 待機中または実行中の回を中止する |
| `automation signal` | `--automation <id>`・`--key <1..512文字>`・`--data <json>` | 人・コーディネーター・AI | `{ automation, receipt, duplicate }` | 有効な `signal` 自動化を呼び出す（自動化が作ったタスクの AI は不可） |
| `automation input` | `--task <taskId>`・`--request <requestId>` | 人・コーディネーター・同じプロジェクトの AI | `{ input }` | タスクの依頼に添付された参考資料（`data`）を読む |

## 送信先と受信 URL

| コマンド | 主なオプション | 実行できる主体 | 成功時の主な JSON | 説明 |
| --- | --- | --- | --- | --- |
| `automation destination set` | `--under <projectId>`・`--name <name>`・`--url <https>`・`--header <name: value>`・`--signing-key <whsec_...>` | 人 | `{ destinations }` | プロジェクトの送信先を登録・更新する |
| `automation destination list` | `--under <projectId>` | 人・コーディネーター・AI | `{ destinations }` | 登録済みの送信先一覧（公開ホストのみ）を取得する |
| `automation hook new` | `--automation <id>`・`--expected-hash <hash>` | 人・コーディネーター | `{ automation }` | `signal` 自動化の受信 URL を作成する |
| `automation hook get` | `--automation <id>` | 人 | `{ url }` | 受信 URL を取得する |
| `automation hook rotate` | `--automation <id>`・`--expected-hash <hash>` | 人 | `{ automation }` | 受信 URL のトークンを再発行し、古い URL を無効にする |
| `automation hook delete` | `--automation <id>`・`--expected-hash <hash>` | 人 | `{ automation }` | 受信 URL を削除し、無効にする |

## エラー出力と `error.retry`

コマンドが失敗すると終了コードは `0` 以外になり、標準エラーに JSON（`{ error: { code, message, retry, detail } }`）が出力されます。

| `error.retry` | 意味と対応 |
| --- | --- |
| `fix` | 入力や設定の誤り。修正するか中止する |
| `reread` | 状態や `hash`・`version` が変わった。`get` 等で読み直して判断し直す |
| `later` | 一時的な失敗や上限超過。時間をおいて同じ内容で再送できる |
| `check` | 書き込み結果が不明。`error.detail.operation.checkCommand` を実行して結果を確認してから判断する |
