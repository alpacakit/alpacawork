# context の操作

`condition` と `run` の第 2 引数（コンテキスト。例では `aw` と表記。型は `ConditionContext`・`RunContext`）が提供するプロパティ・操作・戻り値の型・エラーのリファレンスです。操作の結果は `await` で受け取ります。待たなかった操作は、[`run` が返した後も続きます](program.md#返した後も続く処理)。

タスク・Run・コーディネーターの操作は外部 SDK（`AlpacaworkClient`）と基本の名前と戻り値が共通です（差分は [自動化の中（context）との違い](../sdk/reference.md#自動化の中contextとの違い) にあります）。

## ID の扱い方

| 規則 | 例 |
| --- | --- |
| 引数の ID は `〜Id` | `taskId`・`runId`・`projectId` |
| 書く操作は ID を返す | `const { taskId, runId } = await aw.tasks.createAndRequest(...)` |
| 読む操作はオブジェクトを返す | `const { task } = await aw.tasks.get({ taskId })`（ID は `task.id`） |

`event.task.id` と `event.run.id` はそのまま `taskId`・`runId` に渡せます。時刻はすべて ISO 8601（UTC）文字列です。

## プロパティとオプション

### プロパティ

| 項目 | 型 | 使える場所 | 説明 |
| --- | --- | --- | --- |
| `preview` | `boolean` | `condition`・`run` | プレビュー実行中なら `true` |
| `conditionData` | [`Json`](program.md#json) | `run` のみ | `condition` が返した `data`。省略時は `null` |
| `abortSignal` | `AbortSignal` | `condition`・`run` | 中止または時間切れを通知するシグナル |
| `z` | `typeof z` | `condition`・`run` | `agent.run` の `schema` を定義するための Zod（Zod v4） |

### `reject`

`aw.reject(reason)` の戻り値を `run` から返すと、AI の書いた報告・質問・コメントを記録せずに、理由（300 文字まで）を AI に戻します。[`before`](triggers.md#ai-に送り返す) の `run` だけで使えます。あなた・コーディネーター・自動化の書いた文、依頼、回答、返事に返すと失敗になり、文はそのまま渡ります。

### 操作オプション（`OperationOptions`・`WaitOptions`）

各操作には、その呼び出しに効くオプションを渡せます。入力オブジェクトを取る操作は第 2 引数、入力オブジェクトを取らない操作（`coordinator.getContext`・`settings.get`・`automation.get`・`automation.disable`）は第 1 引数に渡します。

```ts
await aw.tasks.wait({ taskId }, { timeoutMs: 5 * 60_000, abortSignal });
await aw.coordinator.getContext({ timeoutMs: 10_000 });
```

| 項目 | 型 | 省略時 | 説明 |
| --- | --- | --- | --- |
| `timeoutMs` | `number` | その段階の残り時間（`tasks.wait` のみ必須） | 呼び出しの制限時間（正の有限数、ミリ秒）。過ぎると `timeout` |
| `abortSignal` | `AbortSignal` | 自動化が止められたときに自動中断 | 中断すると `aborted` |

- `tasks.wait`・`agent.run`・`coordinator.run` の実際の打ち切り時間は、指定した `timeoutMs` と「その段階の残り時間から 5 秒を引いた値」の短い方です（たとえば残り 10 秒のときに `timeoutMs: 8000` を渡しても 5 秒で打ち切ります）。`timeoutMs` を省略した `agent.run`・`coordinator.run` も残り時間の 5 秒前で打ち切られ、`catch` して結果を返せます。その他の操作は `timeoutMs` と段階の残り時間の短い方です。
- `agent.run`・`coordinator.run` で AI 実行枠の空きを待つ時間は、1 回の呼び出し全体で合計最大 60 秒です（超えると `timeout`）。`timeoutMs` 省略時は枠待ち時間を残り時間に数えず、明示時は枠待ち時間も含めて `timeoutMs` で打ち切ります。

## 操作一覧

| 操作 | 概要 | `condition` | `run` | 待つ範囲 |
| --- | --- | --- | --- | --- |
| [`tasks.create`](#taskscreate) | タスクを作成する（依頼しない） | 不可 | 可 | 待たない |
| [`tasks.request`](#tasksrequest) | タスクへ作業を依頼する | 不可 | 条件つき | 受付まで |
| [`tasks.createAndRequest`](#taskscreateandrequest) | タスクを作成してすぐ依頼する（1 回の保存） | 不可 | 可 | 受付まで |
| [`tasks.wait`](#taskswait) | `task.waitingFor` が `'ai'` でなくなるまで待つ | 可 | 可 | AI の番が終わるまで |
| [`tasks.comment`](#taskscomment) | タスクにコメントを記録する | 不可 | 条件つき | 待たない |
| [`tasks.stop`](#tasksstop) | タスクと配下の子タスク・実行中 Run を止める | 不可 | 条件つき | 待たない |
| [`tasks.get`](#tasksget) | タスクの詳細を取得する | 可 | 可 | 待たない |
| [`tasks.list`](#taskslist) | 条件に合うタスクを一覧取得する | 可 | 可 | 待たない |
| [`runs.get`](#runsget) | AI の実行（Run）の状態と最後の返答を取得する | 可 | 可 | 待たない |
| [`agent.run`](#agentrun) | タスクを作らずに AI を動かし、返答を待つ | 可 | 可 | AI の返答まで |
| [`coordinator.getContext`](#coordinatorgetcontext) | コーディネーターのメモとその後の発言を読む | 条件つき | 条件つき | 待たない |
| [`coordinator.run`](#coordinatorrun) | コーディネーターとして AI を動かし、要ればタスクを作って依頼する | 不可 | 条件つき | コーディネーター役の返答まで |
| [`folder.list`](#folderlist) | 記憶フォルダのファイル一覧を取得する | 可 | 可 | 待たない |
| [`folder.get`](#folderget) | 記憶フォルダのテキストファイルを読む | 可 | 可 | 待たない |
| [`folder.put`](#folderput) | 記憶フォルダのファイルを照合つきで保存する | 可 | 可 | 待たない |
| [`folder.edit`](#folderedit) | 記憶フォルダのファイルを照合つきで部分編集する | 可 | 可 | 待たない |
| [`destinations.get`](#destinationsget) | 送信先から HTTP GET で取得する | 可 | 可 | HTTP 応答まで（60 秒まで） |
| [`destinations.send`](#destinationssend) | 送信先へ JSON を送信する | 不可 | 可 | HTTP 応答まで（60 秒まで） |
| [`settings.get`](#settingsget) | 設定のタイムゾーンと表示言語を読む | 可 | 可 | 待たない |
| [`settings.set`](#settingsset) | 設定のタイムゾーン・表示言語を変える | 不可 | 可 | 待たない |
| [`automation.get`](#automationget) | 当日の実行数・タスク作成数・AI 呼び出し数を取得する | 可 | 可 | 待たない |
| [`automation.disable`](#automationdisable) | この自動化を無効にする | 不可 | 可 | 待たない |

あなたあての問いに答える `tasks.answer` は外部 SDK（[SDK リファレンス](../sdk/reference.md)）のみにあります。

表中の「条件つき」の条件は次のとおりです。

- `tasks.request`・`tasks.stop`: この自動化が直接作ったタスクのみ可（[タスクに対する権限](#タスクに対する権限)）。`tasks.request` は `limits.tasksPerRun >= 1` も必要
- `tasks.comment`: この自動化が作ったタスク（子タスクを含む）またはイベント元のタスクのみ可。`comment` のトリガーに `includeAutomated: true` を書いた自動化では使えません（[タスクに対する権限](#タスクに対する権限)）
- `coordinator.getContext`: `config.uses.coordinator: true` が必要
- `coordinator.run`: `config.uses.coordinator: true` と `limits.tasksPerRun >= 1` が必要

## 権限と省略時の既定値

### タスクに対する権限

| 相手のタスク | 読む（`get`・`list`・`wait`・`runs.get`） | `tasks.comment` | `tasks.request` | `tasks.stop` |
| --- | --- | --- | --- | --- |
| この自動化が直接作ったタスク（プロジェクト直下） | 可 | 可 | 可（下の依頼できない状態を除く） | 可（下の停止できない状態を除く） |
| その下の子タスク・イベント元のタスク | 可 | 可 | 不可（`forbidden`） | 不可（`forbidden`） |
| 同じプロジェクトのほかのタスク | 可 | 不可（`forbidden`） | 不可（`forbidden`） | 不可（`forbidden`） |
| ほかのプロジェクトのタスク | 不可（`not_found`。全プロジェクト向け自動化は可） | 不可 | 不可 | 不可 |

次の状態のタスクには `tasks.request` を送れず `conflict` になります（`task.canRequest` で事前確認できます）。

- アーカイブ済み、あなたの確認待ち、またはあなたが直接依頼したタスクが失敗した状態
- 保留中、中止済み、またはあなたあての問いが開いている状態
- 責任者の Run が確認待ち（`needs_review`）

`tasks.stop` が `conflict` になるのは、アーカイブ済み・あなたの確認待ち・あなたが直接依頼したタスクが失敗した状態だけです。保留中・あなたあての問い・責任者の Run の確認待ちは停止の制限に掛かりません。

### 引数を省略したときの既定値

| 引数 | 省略したときの動作 |
| --- | --- |
| `projectId`（プロジェクトに属する自動化） | その自動化のプロジェクト。別プロジェクト指定は `forbidden` |
| `projectId`（全プロジェクト向け・タスクイベント） | イベントのタスクのプロジェクト |
| `projectId`（全プロジェクト向け・`schedule` / `signal`） | `tasks.list` は全プロジェクト。`tasks.create`・`tasks.createAndRequest`・`agent.run`・`coordinator.run`・`folder.*` は省略不可（`invalid`） |
| `ai`（責任者不在タスクへの依頼・`agent.run`） | 設定画面の「責任者・作業者のデフォルト」の並び |
| `ai`（`coordinator.run`） | 設定画面の「コーディネーター」の並び |
| `ai`（責任者がいるタスクへの `tasks.request`） | 書かない（指定すると `invalid`） |
| `awaitReview` | `false`（完了するとそのまま `done`。`true` であなたの確認待ち） |
| `urgent` | `false`（`true` で空きが少ないときも予備枠で先に動く。テスト時は無視） |
| `data` | 資料なし |
| `purpose` | 画面の AI の札に呼び出しごとの既定の名前（「エージェントの実行」「タスクへの依頼」「コーディネーターの実行」）が出る |

- `ai` には `config.uses.ai` に定義した名前を指定します。`tasks.request`・`tasks.createAndRequest`・`coordinator.run` では配列（1〜20 件、重複不可、例 `['worker', 'backup']`）も指定でき、利用上限に当たると次へ移り、配列末尾で止まります（設定画面の並びへは移りません）。`agent.run` は 1 つのみです。
- `purpose` には、その呼び出しで AI が何をするかの短い説明（40 文字まで、1 行）を書きます。画面の「条件」「実行内容」の欄の AI の札に `説明: AI の名前` の形で出ます。省略すると呼び出しごとの既定の名前で出ます。
- 画面の AI の札は、`condition`・`run` の第 2 引数（`aw`）を使った直接呼び出しのオブジェクトリテラルを静的に解析して作ります。実行時に有効な書き方でも、札に表示するには次の条件を満たす必要があります。
  - `ai` と `purpose` は、呼び出しのオブジェクトに直接、文字どおりの文字列（`'…'` または補間のない `` `…` ``）で書く。
  - `ai` のフォールバック配列に文字列と変数が混在する場合は、静的に読めた文字列の名前だけが札に出る。
  - スプレッド（`...options`）や計算プロパティを含むオブジェクト、または `ai` を変数で渡す呼び出しは、実行時には有効でも札が出ない（`purpose` を書いても抽出されない）。`purpose` だけを変数にすると説明なしの札になる。
- タスク依頼に付けた `data` は依頼ごとに保存され、依頼文の末尾に `alpacawork automation input --task <taskId> --request <requestId>` の案内 1 行が自動で付きます（`instruction` の 160 KiB 上限に含みます）。

## 操作の詳細

### `tasks.create`

タスクを作成するだけ（AI への依頼は行わない）の操作です。`run` のみ。`limits.tasksPerRun >= 1` が必要です。

| 項目 | 型・内容 |
| --- | --- |
| 入力 | `{ title: string; projectId?: string; awaitReview?: boolean }`（`title` は 200 文字まで） |
| 戻り値 | `{ taskId: string; preview: boolean }` |
| 主なエラー | `invalid`・`not_found`・`limit`・`forbidden`・`unknown_result` |

### `tasks.request`

タスクへ作業を依頼します（受付まで待機）。`run` のみ。`limits.tasksPerRun >= 1` が必要です。

| 項目 | 型・内容 |
| --- | --- |
| 入力 | `{ taskId: string; instruction: string; data?: Json; ai?: string \| string[]; purpose?: string; urgent?: boolean }`（`instruction` は 160 KiB まで、`data` は 64 KiB・入れ子 64 段まで、`purpose` は 40 文字まで） |
| 戻り値 | `{ taskId: string; runId: string; preview: boolean }` |
| 主なエラー | `invalid`・`not_found`・`forbidden`・`conflict`・`temporary`・`limit`・`unknown_result` |

### `tasks.createAndRequest`

タスクの作成と依頼を 1 回の保存で行います。拒否された場合はタスクも責任者も依頼も残りません。`run` のみ。`limits.tasksPerRun >= 1` が必要です。

| 項目 | 型・内容 |
| --- | --- |
| 入力 | `{ title: string; projectId?: string; awaitReview?: boolean; instruction: string; data?: Json; ai?: string \| string[]; purpose?: string; urgent?: boolean }`（`purpose` は 40 文字まで） |
| 戻り値 | `{ taskId: string; runId: string; preview: boolean }` |
| 主なエラー | `tasks.create` と `tasks.request` のエラー |

### `tasks.wait`

`task.waitingFor` が `'ai'` でなくなるまで待ち、最新の `TaskDetail` を返します。すでに `'ai'` でなければすぐ返ります。`condition`・`run` の両方で使えます。

| 項目 | 型・内容 |
| --- | --- |
| 入力 | `{ taskId: string }`、第 2 引数 `{ timeoutMs: number; abortSignal?: AbortSignal }` が必須 |
| 戻り値 | `{ task: TaskDetail }` |
| 主なエラー | `not_found`・`forbidden`（プレビュー時の権限外）・`timeout`・`aborted` |

`timeout` や `aborted` になっても AI の作業は続きます。

### `tasks.comment`

イベント元のタスク、またはこの自動化が作ったタスク（子タスクを含む）にコメントを記録します。`run` のみ。

| 項目 | 型・内容 |
| --- | --- |
| 入力 | `{ taskId: string; title: string; description: string }`（`title` は 200 文字まで、`description` は 16 KiB まで） |
| 戻り値 | `{ taskId: string; at: string; preview: boolean }` |
| 主なエラー | `invalid`・`not_found`・`forbidden`・`unknown_result` |

### `tasks.stop`

この自動化が直接作ったタスクと、配下の子タスク・実行中 Run を止めます。`run` のみ。

| 項目 | 型・内容 |
| --- | --- |
| 入力 | `{ taskId: string }` |
| 戻り値 | `{ taskId: string; preview: boolean }` |
| 主なエラー | `not_found`・`forbidden`・`conflict`・`unknown_result` |

### `tasks.get`

対象範囲内のタスク詳細を取得します。`condition`・`run` の両方で使えます。

| 項目 | 型・内容 |
| --- | --- |
| 入力 | `{ taskId: string }` |
| 戻り値 | `{ task: TaskDetail }` |
| 主なエラー | `not_found`・`forbidden`（プレビュー時の権限外） |

### `tasks.list`

アーカイブされていないタスクを新しく作った順に一覧取得します。引数省略可。`condition`・`run` の両方で使えます。

| 入力項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `projectId` | `string` | 既定のプロジェクト | 対象プロジェクト ID |
| `state` | `TaskBaseState \| TaskBaseState[]` | すべて | 状態の絞り込み |
| `title` | `string` | 絞らない | タイトルの完全一致 |
| `since` | `string` | 絞らない | この時刻（ISO 8601、UTC）より後に作成されたタスク |
| `limit` | `number` | `20` | 取得件数（1〜100） |
| `cursor` | `string` | なし | 前ページの `nextCursor` |
| `createdByThis` | `boolean` | `false` | この自動化が直接作ったタスクのみ（子タスクは含まない） |
| `createdToday` | `boolean` | `false` | 当日作成のみ（[`config.timezone`](program.md#config-の項目) 基準） |

- 戻り値: `{ tasks: Task[]; nextCursor: string | null }`
- 主なエラー: `invalid`・`not_found`・`forbidden`

### `runs.get`

AI の実行（Run）の状態と最後の返答を取得します。タスクの Run と `agent.run`・`coordinator.run` の Run の両方を読めます。`condition`・`run` の両方で使えます。

| 項目 | 型・内容 |
| --- | --- |
| 入力 | `{ runId: string }` |
| 戻り値 | `{ run: RunDetail }` |
| 主なエラー | `not_found`・`forbidden`（プレビュー時の権限外） |

### `agent.run`

タスクを作らずに AI を 1 回動かし、返答まで待ちます。alpacawork に対する書く操作はすべて拒否され、`coordinator.md` やプロジェクト方針は読みません。`condition`・`run` の両方で使えます。呼び出しごとに [`config.limits`](program.md#configlimits) の `aiCallsPerDay`（既定 20）を 1 消費するため、`perDay` を大きくするときはあわせて設定します。使い分けは [AI に仕事を任せる](../guides/ai-delegation.md) にあります。

| 入力項目 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `prompt` | `string` | 必須 | AI への指示 |
| `data` | [`Json`](program.md#json) | 任意 | 資料として渡す JSON（`prompt` と合わせて 128 KiB・入れ子 64 段まで） |
| `schema` | `z.ZodType` | 任意 | `aw.z` で定義した構造化出力スキーマ（JSON Schema に変換できる型のみ。省略時は文字列） |
| `ai` | `string` | 任意 | `config.uses.ai` に定義した名前（1 つのみ） |
| `purpose` | `string` | 任意 | 画面の AI の札に出る短い説明（40 文字まで）。文字どおりの文字列で書く |
| `projectId` | `string` | 任意 | 対象プロジェクト ID |

- 戻り値: `{ reply: T; runId: string }`（`schema` 指定時は検証済みの値、省略時は `string`）
- 主なエラー: `invalid`・`not_found`・`forbidden`・`limit`（`aiCallsPerDay`）・`temporary`・`timeout`・`aborted`

### `coordinator.getContext`

画面のコーディネーター会話のメモと、その後のあなたの発言を読みます。`config.uses.coordinator: true` が必要です（通常の外部 SDK では人として読むため設定不要ですが、自動化内ではこの宣言が必要です）。`condition`・`run` の両方で使えます。プレビューでは呼び手自身にもコーディネーター会話を読む権限（人）が必要です。

| 項目 | 型・内容 |
| --- | --- |
| 署名 | `getContext(options?: OperationOptions): Promise<CoordinatorGetContextOutput>` |
| 入力 | なし（第 1 引数に `OperationOptions` を渡せる） |
| 戻り値 | `CoordinatorGetContextOutput`（[`CoordinatorContext`](#coordinatorcontext) の別名。開いている会話がなければ `{ memo: null, messages: [], truncated: false }`） |
| 主なエラー | `forbidden`（`uses.coordinator: true` 未宣言、またはプレビュー時の権限外）・`invalid`（オプション不正）・`timeout`・`aborted` |

### `coordinator.run`

画面のコーディネーターと同じ指示（`coordinator.md`・メモとあなたの発言）とプロジェクト方針で AI を動かし、必要なら AI 自身にタスク作成・依頼・コメントをさせます。`config.uses.coordinator: true` と `limits.tasksPerRun >= 1`（残りのタスク枠）が必要です。`run` のみ。詳細は [AI に仕事を任せる](../guides/ai-delegation.md) にあります。

- 署名: `run(input: CoordinatorRunInput, options?: OperationOptions): Promise<CoordinatorRunOutput>`（`input.ai` は `config.uses.ai` に定義した名前に絞られます。第 2 引数に `OperationOptions` を渡せます）

| 入力項目 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `prompt` | `string` | 必須 | 自動化からの指示（空白のみ不可、あなたの言葉としては扱われない） |
| `data` | [`Json`](program.md#json) | 任意 | コーディネーター役へ参考資料として渡す JSON（`prompt` と合わせて 128 KiB・入れ子 64 段まで）。作成するタスクへは自動では付かないため、責任者に渡す内容は `prompt` などで依頼文に含めるよう指示する |
| `ai` | `string \| string[]` | 任意 | `config.uses.ai` に定義した名前（1〜20 件、重複不可。省略時はコーディネーターの並び） |
| `purpose` | `string` | 任意 | 画面の AI の札に出る短い説明（40 文字まで）。文字どおりの文字列で書く |
| `projectId` | `string` | 条件つき | 対象プロジェクト ID。全プロジェクト向けの `schedule`・`signal` 自動化では必須（省略時は `invalid`）。プロジェクトに属する自動化で別プロジェクトを指定すると `forbidden` |
| `awaitReview` | `boolean` | 任意 | `true` にすると AI が作る全タスクが確認待ちになる（既定 `false`） |

- 戻り値（`CoordinatorRunOutput`）: `{ reply: string; runId: string; taskIds: string[]; refusedByLimit: number; preview: boolean }`
  - プレビュー時は AI を起動せず、`{ reply: '(preview) The coordinator was not run.', runId: 'preview-run-N', taskIds: [], refusedByLimit: 0, preview: true }` を返します。
- 主なエラー: `invalid`・`not_found`・`forbidden`・`limit`・`temporary`・`timeout`・`aborted`

### 記憶フォルダ（`folder.*`）

自動化専用の記憶フォルダ（対象プロジェクト内の `automations/<自動化ID>`）にテキストファイルを読み書きします。画面ではプロジェクトの「ファイル」から確認できます。すべて `condition`・`run` の両方で使えます。

| 制約 | 仕様・上限 |
| --- | --- |
| `path` | 相対パス、3 階層まで、1,024 文字まで、拡張子 `.md`・`.txt`・`.json`・`.jsonl`・`.csv`、英数字と `._-` のみ |
| 1 ファイルサイズ | 64 KiB まで |
| フォルダ全体 | 50 ファイル・1 MiB まで |
| `folder.edit` の `edits` | 1〜20 件（合計・結果とも 64 KiB まで） |

#### `folder.list`

| 項目 | 型・内容 |
| --- | --- |
| 入力 | `{ projectId?: string }`（省略可） |
| 戻り値 | `{ location: { projectId: string; path: string } \| null; files: { path: string; bytes: number; digest: string; updatedAt: string }[] }`（パス順） |
| 主なエラー | `invalid`・`not_found`・`forbidden` |

#### `folder.get`

| 項目 | 型・内容 |
| --- | --- |
| 入力 | `{ path: string; projectId?: string }` |
| 戻り値 | `{ path: string; content: string \| null; digest: string \| null }`（未作成なら両方 `null`） |
| 主なエラー | `invalid`・`not_found`・`forbidden` |

#### `folder.put`

| 項目 | 型・内容 |
| --- | --- |
| 入力 | `{ path: string; content: string; expectedDigest: string \| null; projectId?: string }`（新規作成は `expectedDigest: null`） |
| 戻り値 | `{ path: string; bytes: number; digest: string; preview: boolean }` |
| 主なエラー | `conflict`・`invalid`・`not_found`・`forbidden`・`limit` |

#### `folder.edit`

| 項目 | 型・内容 |
| --- | --- |
| 入力 | `{ path: string; expectedDigest: string; edits: { oldText: string; newText: string }[]; projectId?: string }`（`oldText: ''` は末尾追記。空でない `oldText` はファイル内にちょうど 1 か所必要） |
| 戻り値 | `{ path: string; bytes: number; digest: string; preview: boolean }` |
| 主なエラー | `conflict`・`invalid`・`not_found`・`forbidden`・`limit` |

### `destinations.get`

`config.uses.destinations` に宣言した送信先から HTTP GET でデータを取得します。`condition`・`run` の両方で使えます。署名は付きません。再送の条件は [配信仕様と再送](../guides/outgoing-webhook.md#配信仕様と再送) にあります。

| 項目 | 型・内容 |
| --- | --- |
| 入力 | `{ to: string; path?: string }`（`path` は送信先配下の相対パスのみ、最大 8,192 文字。`..`・`.`・`#`・`\`・制御文字・スキーム指定・既存クエリキーの上書きは不可） |
| 戻り値 | `{ status: number; body: string \| null }`（429 を除く 500 未満のステータスが返る。`body` は 64 KiB まで、空・超過・中断は `null`） |
| 主なエラー | `invalid`・`forbidden`・`temporary` |

### `destinations.send`

`config.uses.destinations` に宣言した送信先へ JSON を送信します。`run` のみ。送信先の登録・配信仕様・再送・署名検証は [送信 Webhook](../guides/outgoing-webhook.md) にあります。

| 項目 | 型・内容 |
| --- | --- |
| 入力 | `{ to: string; path?: string; method?: 'POST' \| 'PUT' \| 'PATCH'; body?: Json }`（`path` の制約は `destinations.get` と同じ、`method` 既定 `'POST'`、`body` は 64 KiB・入れ子 64 段まで、省略時は空本文） |
| 戻り値 | 実送信時 `{ preview: false; status: number; body: string \| null }`（429 を除く 500 未満のステータスが返るため、4xx は例外にならず `status` で判定する。`body` は 64 KiB まで、空・超過・中断は `null`）、プレビュー時 `{ preview: true; status: null; body: null }` |
| 主なエラー | `invalid`・`forbidden`・`temporary`・`unknown_result` |

### `settings.get`

設定画面の「タイムゾーン」と「表示言語」を読みます。日時や文章を利用者に合わせるときに使います。`condition`・`run` の両方で使えます。

| 項目 | 型・内容 |
| --- | --- |
| 入力 | なし（第 1 引数に `OperationOptions` を渡せる） |
| 戻り値 | `{ timezone: string; language: 'en' \| 'ja' \| 'zh-CN' \| 'es' \| 'pt-BR' }`（`timezone` は IANA 名。未設定ならサーバーの PC のタイムゾーン） |

```ts
const { timezone, language } = await aw.settings.get();
const today = new Intl.DateTimeFormat(language, { timeZone: timezone, dateStyle: 'full' }).format(new Date());
```

### `settings.set`

設定のタイムゾーンと表示言語を変えます。画面で変えたときと同じく、`timezone` を書いていないすべての自動化の実行時刻と 1 日の区切り、ワークスペース全体とプレビューの 1 日の AI 呼び出し上限の区切り、通知停止時間帯、全員の画面の言語に反映されます。`run` のみ。

| 項目 | 型・内容 |
| --- | --- |
| 入力 | `{ timezone?: string; language?: 'en' \| 'ja' \| 'zh-CN' \| 'es' \| 'pt-BR' }`（省略した項目は変わらない） |
| 戻り値 | `{ timezone: string; language: …; preview: boolean }`（変更後の値。プレビューでは保存せず `preview: true`） |
| 主なエラー | `invalid`（IANA 名でないタイムゾーン、対応していない言語、ほかの設定） |

変更した実行自身の「1 日」の区切りは、開始したときのタイムゾーンのままです。

### `automation.get`

この自動化の当日分（`config.timezone` 基準、本番実行のみ）の実行数・実行先プロジェクト内のタスク作成数・AI 呼び出し数を取得します。`condition`・`run` の両方で使えます。

| 項目 | 型・内容 |
| --- | --- |
| 入力 | なし（第 1 引数に `OperationOptions` を渡せる） |
| 戻り値 | `{ today: { runs: number; tasksCreated: number; aiCalls: number } }` |

### `automation.disable`

この自動化を無効にし、進行中の実行も停止します。テスト実行（`trial`）では実際に無効になり、プレビューでは無効化せず `{ preview: true }` を返します。`run` のみ。

| 項目 | 型・内容 |
| --- | --- |
| 入力 | なし（第 1 引数に `OperationOptions` を渡せる） |
| 戻り値 | `{ preview: boolean }` |
| 主なエラー | `forbidden` |

## 戻り値の共通型

### `Task` と `TaskDetail`

`tasks.list` は `Task[]`、`tasks.get` と `tasks.wait` は `TaskDetail` を返します。

```ts
type Task = {
  id: string;                 // 'T12'。プレビューでは 'preview-1'
  projectId: string;          // 'P1'
  parentId: string | null;    // 親タスク ID。プロジェクト直下は null
  title: string;
  state: 'todo' | 'doing' | 'waiting' | 'done' | 'error' | 'stopped';
  held: boolean;              // 人が保留にしているか
  waitingFor: 'ai' | 'answer' | 'review' | null;
  userRequested: boolean;     // awaitReview: true で作ったタスクも true
  origin: { automationId: string; name: string; runNumber: number } | null;
  createdAt: string;
  updatedAt: string;
  preview: boolean;
};

type TaskDetail = Task & {
  owner: { agent: string; model: string | null; effort: string | null } | null;
  lastRun: Run | null;        // 責任者の最新 Run（作業者の Run は含まない）
  canRequest: boolean;        // この呼び手が今 tasks.request を送れるか
  report: { at: string; title: string; description: string } | null;
  question: { id: string; title: string; description: string; items: QuestionItem[] } | null; // QuestionItem は「トリガーと event」を参照
  values: Record<string, Json>;
  records: TaskRecord[];      // 新しい順に 50 件まで（1 件 16 KiB で切り詰め）
  skills: { names: string[]; complete: boolean } | null;
};
```

#### `waitingFor` の読み方

| `waitingFor` | 意味 | 次に見る項目 |
| --- | --- | --- |
| `'ai'` | AI の番（実行中・順番待ち・作業者 AI や子タスク・親タスクあての問いの返り待ち） | 待つ |
| `'answer'` | あなたあての問いが開いている | `task.question` |
| `'review'` | あなたの確認待ち（`awaitReview: true` のタスクが完了） | `task.report` |
| `null` | 完了・中止・失敗・保留・未着手・人の対応待ち・Run の確認待ち | `task.state`・`task.held`・`task.lastRun` |

- `tasks.wait` が返った時点では責任者の Run は終了しています。保留中でも実行中の責任者 Run が終わるまでは `'ai'` です。
- `waitingFor: null` かつ `state: 'doing'` のときは、`task.held` が `true` なら保留、`task.lastRun?.state === 'needs_review'` なら Run の確認待ち、それ以外は人の対応待ちです。

### `Run` と `RunDetail`

```ts
type Run = {
  id: string;                 // 渡した runId と同じ（例 'R41'）
  actualRunId: string;        // 実際に動いた Run。合流・引き継ぎがなければ id と同じ
  taskId: string | null;      // agent.run・coordinator.run の Run は null
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'stopped' | 'needs_review';
  reason: string | null;
  agent: string;
  model: string | null;
  effort: string | null;
  startedAt: string | null;
  endedAt: string | null;
  preview: boolean;
};

type RunDetail = Run & {
  automation: { automationId: string | null; runNumber: number | null; kind: 'agent' | 'coordinator' } | null;
} & (
  | { replyStatus: 'present'; reply: string }
  | { replyStatus: 'pending' | 'missing' | 'too_large' | 'unreadable'; reply: null }
);
```

- `RunDetail` は `replyStatus` による判別共用体です。`run.replyStatus === 'present'` で分岐すると `run.reply` は `string`、それ以外では `null` に絞り込まれます。
- `tasks.request` が返す `runId` はその依頼で起きた最初の Run です。最終的な返答や失敗理由は `task.lastRun.id` を `runs.get` に渡して読みます。
- 合流や次の AI への引き継ぎが起きた場合も、`runs.get` は行き着いた先の Run の状態と返答を返します（`actualRunId` に実際に動いた ID が入ります）。

### `TaskRecord` と `TaskSkills`

```ts
type TaskRecord = {
  at: string;
  event: 'request' | 'question' | 'report' | 'comment' | 'task'; // event・action・by は「トリガーと event」と同じ
  action: string;
  by: EventActor;
  title: string;
  description: string; // 16 KiB まで
  truncated: boolean;
};

type TaskSkills = { names: string[]; complete: boolean };
```

### `CoordinatorContext`

`coordinator.getContext`（自動化内および外部 SDK 共通）の戻り値です。

```ts
type CoordinatorContext = {
  memo: { text: string; updatedAt: string } | null; // 2,000 文字まで
  messages: { at: string; text: string }[];         // 古い順に最大 8 件・本文合計 8 KiB まで
  truncated: boolean;
};
```

- 開いているコーディネーター会話がない場合は `{ memo: null, messages: [], truncated: false }` が返ります。
- `messages` には、メモより後の発言のうち最新 8 件を候補として本文合計 8 KiB 以内に収まるものを選び、古い順に返します。収まらない発言は切り詰めず丸ごと省きます。
- `truncated` は、件数上限（8 件）または容量上限（8 KiB）により、メモ以降の発言が 1 件でも省かれたときに `true` になります。

## 操作のエラー（`AlpacaworkError`）

操作が失敗すると `AlpacaworkError` が投げられます。自動化プログラムの中では型定義のみの読み込み（`import type`）になるため、`error instanceof AlpacaworkError` は使えません。`code` プロパティでエラーの種類を見分けます。

```ts
import type { AlpacaworkError } from 'alpacawork';

try {
  await aw.tasks.request({ taskId, instruction: 'Continue the work.' });
} catch (error) {
  if (error && typeof error === 'object' && 'code' in error && (error as AlpacaworkError).code === 'conflict') {
    return { summary: 'Task is no longer accepting requests.' };
  }
  throw error;
}
```

| プロパティ | 型 | 説明 |
| --- | --- | --- |
| `code` | `AutomationErrorCode` | 下表の 9 種類 |
| `operation` | `string` | 失敗した操作名（例 `'tasks.request'`） |
| `opId` | `string \| null` | 自動化の中では常に `null` |
| `detail` | [`Json`](program.md#json) \| `null` | サーバーや実行時の補足情報 |

| `code` | 意味 | 未 catch 時の扱いと対応 |
| --- | --- | --- |
| `invalid` | 引数・形式・応答スキーマが合わない | 失敗。引数やスキーマを確認 |
| `not_found` | 対象が存在しない、または見えない | 失敗。ID と対象範囲を確認 |
| `forbidden` | 対象は見えるが操作が許されていない | 失敗。呼ぶ場所（`condition` / `run`）・対象・`config.uses` を見直す |
| `conflict` | 今の状態ではできない、または読んだ後に変わった | 失敗。`tasks.get` や `folder.get` で読み直して決め直す |
| `limit` | 自動化の上限に達した | `condition` はスキップ、`run` は中止（連続失敗に数えない） |
| `temporary` | 一時的に利用できない（`detail.reason`: `'unreachable'`・`'no_ai'`・`'ai_limit_after_write'` など） | 失敗。後でやり直す |
| `unknown_result` | 書く操作を送ったが結果が分からない | 失敗。作り直さず・`tasks.stop` せず、`tasks.list`・`tasks.get` や送信先で確認 |
| `timeout` | `timeoutMs` または残り時間に達した | 失敗。`tasks.wait` なら作業は継続中。`agent.run`・`coordinator.run` は停止済み |
| `aborted` | `abortSignal` または手動中止でやめた | 自動化自体への停止は中止、操作に渡した自前の `abortSignal` による未 catch の中断は失敗。`tasks.wait` なら作業は継続中 |

- `agent.run` の `invalid` は `detail.phase`（`'input'` または `'output'`）で原因を判別できます。`'output'` の場合は AI の返答が `schema` に合わず失敗しており、`detail.runId` で返答を確認できます。
- `coordinator.run` で起動後に失敗した場合、どの `code` でも `detail.runId` と `detail.taskIds` が入ります。作成済みのタスクは残るため、やり直す前に確認します。
- `destinations.get`・`destinations.send` の再送仕様は [配信仕様と再送](../guides/outgoing-webhook.md#配信仕様と再送) にあります。
