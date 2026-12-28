# CLI コマンド

`alpacawork automation` 配下のコマンド一覧です。すべてのコマンドは成功時に標準出力へ JSON を返します。接続先の指定（`--server`・`ALPACAWORK_SERVER`）は [リモート接続の設定](../guides/remote-connection.md#別の-pc-から-cli-を使う) にあります。書き込み系コマンドの重複防止 ID（`--op-id`）を省略すると UUID が自動で付きます。

## 実行できる主体の見方

| 表記 | 実行できる主体 |
| --- | --- |
| 人 | AI の実行や会話に紐づかない端末からの人 |
| 人・コーディネーター | 人とコーディネーター |
| 人・コーディネーター・AI | 人・コーディネーター・対象プロジェクトのタスク AI（一部制約あり） |
| 人・コーディネーター・AI（※） | 上と同じ。ただし、自動化が作ったタスクの AI は不可 |

## 作成・更新・管理

| コマンド | 必須オプション | 任意オプション | 実行できる主体 | 成功時の主な JSON | 説明 |
| --- | --- | --- | --- | --- | --- |
| `automation types` | `--dir <path>` | なし | 人・コーディネーター・AI | `{ directory, files }` | 型定義（`alpacawork.d.ts`・`alpacawork-zod.d.ts`）と `examples/` を書き出す |
| `automation new` | `--name <name>`・`--dir <path>` | `--under <projectId>`・`--source-request <id>`・`--reason <text>` | 人・コーディネーター・AI（※） | `{ automation, saved }` | 新しい自動化を下書きとして保存する（`--dir` が必須、`--under` 省略時は全プロジェクト向けで、AI は自分のプロジェクトの指定が必須、`--source-request` は画面のコーディネーター専用、`--reason` は変更履歴に残す理由で人は任意・AI/プログラムは必須） |
| `automation save` | `--automation <id>`・`--expected-hash <hash>`・`--dir <path>` | `--source-request <id>`・`--reason <text>` | 人・コーディネーター・AI（※） | `{ automation, saved }` | 新しい版を保存する（`--dir` が必須、`--source-request` は画面のコーディネーター専用、`--reason` は変更履歴に残す理由で人は任意・AI/プログラムは必須） |
| `automation pull` | `--automation <id>`・`--dir <path>` | `--version <digest>` | 人・コーディネーター・AI | `{ digest, directory, files }` | 指定した版（省略時は最新版）のソースと型定義を書き出す（書き出すパスが既存ファイルと重なると `conflict`） |
| `automation get` | `--automation <id>` | なし | 人・コーディネーター・AI | `{ automation }` | 自動化の最新版・稼働版・新しい版への切り替え設定・`hash` を取得する |
| `automation list` | なし | `--under <projectId>` | 人・コーディネーター・AI | `{ automations, counts, today, cursor? }` | 自動化の一覧を取得する（`cursor` はプロジェクト未指定のときのみ付く） |
| `automation versions` | `--automation <id>` | なし | 人・コーディネーター・AI | `{ versions }` | 保存済みの版一覧を取得する |
| `automation enable` | `--automation <id>`・`--expected-hash <hash>` | `--reason <text>` | 人・コーディネーター・AI（※） | `{ automation }` | 保存済みの最新版を有効にする（新しい版への切り替えが `manual`（確認してから）のとき、新しい版を有効にできるのは人だけ。`--reason` は変更履歴に残す理由で人は任意・AI/プログラムは必須） |
| `automation approval set` | `--automation <id>`・`--expected-hash <hash>`・`--approval <inherit\|manual\|auto>` | `--reason <text>` | 人 | `{ project, editApproval, automation }` | 自動化 1 つの新しい版への切り替え設定を変更する（`inherit` はプロジェクトまたは全体の設定に従う。全体の既定は `auto`（自動）で、稼働中の自動化は保存と同時に切り替わる。`manual`（確認してから）は人が有効にするまで切り替わらない）。全体とプロジェクトの設定は `settings get`・`settings set --key automations.edit_approval`（プロジェクトは `--project <projectId>`）で読み書きする |
| `automation disable` | `--automation <id>` | `--reason <text>` | 人・コーディネーター・AI（※） | `{ automation }` | 自動化を無効にする（`--reason` は変更履歴に残す理由で人は任意・AI/プログラムは必須） |
| `automation rename` | `--automation <id>`・`--expected-hash <hash>`・`--name <name>` | `--reason <text>` | 人・コーディネーター | `{ automation }` | 表示名を変更する（`--reason` は変更履歴に残す理由で人は任意・AI/プログラムは必須） |
| `automation restore` | `--automation <id>`・`--expected-hash <hash>`・`--version <digest>` | `--reason <text>` | 人・コーディネーター | `{ automation }` | 指定した過去の版を最新版にする（稼働版は変わらない。`--reason` は変更履歴に残す理由で人は任意・AI/プログラムは必須） |
| `automation delete` | `--automation <id>`・`--expected-hash <hash>` | `--reason <text>` | 人・コーディネーター | `{ automation: { id } }` | 自動化を削除する（`hash` は `automation list` または `automation get` で取得。`--reason` は変更履歴に残す理由で人は任意・AI/プログラムは必須） |
| `automation calendar` | `--start <iso>`・`--end <iso>` | `--under <projectId>`・`--automation <id>`・`--timezone <tz>`・`--disabled` | 人・コーディネーター・AI | `{ entries, busyDays }` | 指定期間（最大 42 日間）の定期実行予定と実行結果を取得する。`--disabled` を付けると、無効の自動化が有効なら動く予定も含める（1 日に 8 回以上動く自動化は、その日を `busyDays` の 1 行にまとめ、`entries` には失敗などだけを載せる） |

### 端末から自動化を削除する

1. `alpacawork automation list` を実行します。
2. 結果の `automations` から、削除する自動化を名前（`name`）で探します。同じ項目の `id`（例：`A1`）と `hash` を確認します。
3. 確認画面は出ません。次の例の `A1` と `<hash>` を確認した値に置き換えて実行します。

```sh
alpacawork automation delete --automation A1 --expected-hash "<hash>"
```

成功すると、削除した自動化の `id` が返ります。削除は画面の[変更履歴から取り消せます](../tutorial.md#削除した自動化を戻す)。

## テスト・実行・履歴

| コマンド | 必須オプション | 任意オプション | 実行できる主体 | 成功時の主な JSON | 説明 |
| --- | --- | --- | --- | --- | --- |
| `automation preview` | `--automation <id>` または（`--dir <path>` / `--files <json>`） | `--under <projectId>`・`--run`・`--event <ref>`・`--event-file <path>` | 人・コーディネーター・AI | `{ events, preview }` | 候補イベントの一覧取得（`preview: null`）、または `condition`（`--run` 指定時は `run` も）をプレビューする（`--automation` と `--dir` を両方渡すと、保存した版の代わりに手元のフォルダの内容を試す。`--automation` と `--under` は併用不可、`--event` と `--event-file` も併用不可、`--dir` と `--files` を両方渡すと `--dir` を使う） |
| `automation try` | `--automation <id>`・`--preview-hash <hash>` | `--event <ref>`・`--event-file <path>` | 人・コーディネーター・AI（※） | `{ automation, run }` | 確認済みのプレビューを使ってテストとして 1 回実行する。タスクの作成や送信も実際に行う（最新版に対する 7 日以内の完了済みプレビューで `condition` を通過したものの `hash` が必要。`--run` なしでも可。イベント省略時はプレビュー時のイベントを使う） |
| `automation run now` | `--automation <id>` | `--event <ref>`・`--event-file <path>` | 人・コーディネーター・AI（※） | `{ automation, run }` | 有効な自動化を上限の範囲内で今すぐ 1 回実行する（`schedule` 以外は `--event` か `--event-file` のどちらか一方が必須） |
| `automation run list` | なし | `--automation <id>`・`--task <taskId>`・`--under <projectId>`・`--limit <1..200>`・`--cursor <token>`・`--before <number>` | 人・コーディネーター・AI | `{ runs, nextCursor }` | 実行履歴を新しい順に取得する（既定 `limit` 50。`--before` は `--automation` が必須で `--cursor` と併用不可） |
| `automation run get` | `--automation <id>`・`--number <n>` | なし | 人・コーディネーター・AI | `{ run, event }` | 1 回分の実行詳細とイベントを取得する。テスト実行や「今すぐ 1 回実行」を誰が始めたかは `run.startedBy` に入る（[項目](../sdk/reference.md#automationrunsummaryrunslist-の各要素)） |
| `automation result set` | `--automation <id>`・`--choice <urgent\|list\|history>` | なし | 人・コーディネーター | `{ automation }` | 結果の知らせ方を選ぶ（`urgent`: 一覧に出し、急ぎは通知する。`list`: 一覧に出すだけ。`history`: 「実行結果」タブに残すだけ） |
| `automation run stop` | `--automation <id>`・`--number <n>`・`--expected-run-version <v>` | なし | 人・コーディネーター | `{ automation, run }` | 待機中または実行中の回を中止する |
| `automation signal` | `--automation <id>` | `--key <1..512文字>`・`--data <json>` | 人・コーディネーター・AI（※） | `{ automation, receipt, duplicate }` | 有効な `signal` 自動化を呼び出す |
| `automation input` | `--task <taskId>` | `--request <requestId>` | 人・コーディネーター・同じプロジェクトの AI | `{ automation, run, data }` | タスクの依頼に添付された参考資料（`data`）を読む（`--request` 省略時は自分のタスク Run なら自分の依頼を優先し、それ以外は 1 つに特定できるときのみ解決。直接 SDK で付いた資料では `automation`・`run` が `null` になり得る） |

`automation try` の条件とエラーは次のとおりです。

- 「新しい版への切り替え」が `manual`（確認してから）のとき、最後に有効にした版以外で `uses.coordinator: true` を宣言した版は、人だけがテストできます（ほかは `forbidden`）。
- 最新版に対する 7 日以内のプレビューで、完了かつ `condition` を通過したものが必要です（`run: false` で止まったプレビューや未完了のプレビューは `conflict`）。
- `--event` と `--event-file` を両方渡すと入力エラー（`invalid_input`）になります。
- 片方を再指定した場合、候補が見つからなければ `not_found`、イベントの種類が `config.on.event` と違えば `invalid_input` になります。
- 解決できたイベントがプレビュー時に保存された内容と一致しないとき、プレビューが期限切れまたは変更されたとき、プレビュー後に記憶フォルダが変更されたとき、または別のテストがすでに実行中のときは `conflict` になります。

## 送信先と受信 URL

| コマンド | 必須オプション | 任意オプション | 実行できる主体 | 成功時の主な JSON | 説明 |
| --- | --- | --- | --- | --- | --- |
| `automation destination set` | `--under <projectId>`・`--name <name>`・（`--url <https>` / `--url-file <path>` または `--source-request <id>` のいずれか 1 つ） | `--header <name: value>`・`--header-file <path>`・`--signing-key <whsec_...>` | 人（`--source-request` は画面のコーディネーター） | `{ destinations }` | プロジェクトの送信先を登録・更新する |
| `automation destination list` | `--under <projectId>` | なし | 人・コーディネーター・AI | `{ destinations }` | 登録済みの送信先一覧（公開ホストのみ）を取得する |
| `automation hook new` | `--automation <id>`・`--expected-hash <hash>` | なし | 人・コーディネーター | `{ automation }` | `signal` 自動化の受信 URL を作成する（既に受信 URL がある場合は変わらない） |
| `automation hook get` | `--automation <id>` | なし | 人 | `{ url }` | 受信 URL を取得する |
| `automation hook rotate` | `--automation <id>`・`--expected-hash <hash>` | なし | 人 | `{ automation }` | 受信 URL のトークンを再発行し、古い URL を無効にする（URL 未作成時は `not_found`） |
| `automation hook delete` | `--automation <id>`・`--expected-hash <hash>` | なし | 人 | `{ automation }` | 受信 URL のみを削除して失効させる（自動化の稼働版は維持、URL 未作成時は `not_found`） |

- `automation destination set` の `--url-file`・`--header-file` は、UTF-8 の通常ファイルの絶対パスまたは `-`（標準入力）を取ります。それぞれ `--url`・`--header` と併用できず、標準入力（`-`）は 1 コマンドにつき 1 項目にだけ使えます。

## エラー出力と `error.retry`

コマンドが失敗すると終了コードは `0` 以外になり、標準エラーに JSON（`error` に `code`・`message`・`retry` を含み、内容によって `reason`・`issues`・`detail` が付く）が出力されます。

| `error.retry` | 意味と対応 |
| --- | --- |
| `fix` | 入力や設定の誤り。修正するか中止する |
| `reread` | 状態や `hash`・`version` が変わった。`get` などで読み直して判断し直す |
| `later` | 一時的な失敗や上限超過。時間をおいて同じ内容で再送できる |
| `check` | 書き込み結果が不明。`error.detail.operation.checkCommand` を実行して結果を確認してから判断する |
