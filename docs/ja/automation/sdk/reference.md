# SDK リファレンス

`@alpacakit/alpacawork-sdk`（ベータ）のクラス・関数・入力・戻り値・エラー・自動再送・権限の仕様です。導入手順と利用例は [SDK のはじめ方](README.md) にあります。

## 公開するシンボル

公開する値（クラス・関数）は次の 3 つです。各名前空間（`Tasks`・`Runs`・`Coordinator`・`Settings`・`Automations`・`AutomationRuns`）や入出力・イベント・エラーの型はパッケージの型宣言ファイル（`dist/index.d.ts`）から `import type` できます。

| シンボル | 種類 | 役割 |
| --- | --- | --- |
| `AlpacaworkClient` | クラス | サーバーのオリジンを指定してタスク・Run・コーディネーター・設定・自動化を操作する |
| `sendHook` | 関数 | 発行済みの受信 URL へ JSON を送信する |
| `AlpacaworkError` | クラス | 呼び出し中の失敗を表すエラー |

## ID の扱い方

| 規則 | 例 |
| --- | --- |
| 引数の ID は `〜Id`（自動化の回番号は `runNumber`） | `taskId`・`runId`・`projectId`・`questionId`・`automationId`・`runNumber` |
| 書く操作は ID を返す | `const { taskId, runId } = await aw.tasks.createAndRequest(...)` |
| 読む操作はオブジェクトを返す | `const { task } = await aw.tasks.get({ taskId })`（ID は `task.id`） |

`automations.runs.*` は自動化の実行回（`automationId` + `runNumber`）、`runs.get` は AI の Run（`runId`、例 `'R41'`）です。

## `new AlpacaworkClient(options)`

| オプション項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `server` | `string \| URL` | 必須 | サーバーのオリジン（スキーム・ホスト・必要ならポート）。ループバックのみ `http:` 可、ほかは `https:` のみ。パス・クエリ・フラグメント・認証情報は不可 |
| `timeoutMs` | `number` | `65000` | 1 回のメソッド呼び出し全体（自動再送を含む）の制限時間（正の整数、ミリ秒）。1 回の HTTP 試行は読み取り・書き込みとも最大 30 秒 |
| `fetch` | `typeof globalThis.fetch` | グローバルの `fetch` | 通信に使う `fetch` 実装（`undefined` 以外で関数でない値は `TypeError`） |

生成された `AlpacaworkClient` インスタンスは次の読み取り専用プロパティを持ちます。

| プロパティ | 型 | 説明 |
| --- | --- | --- |
| `readonly server` | `string` | 正規化されたサーバーのオリジン（例 `'https://work.example.ts.net'`） |
| `readonly tasks` | `Tasks` | タスクの作成・依頼・待機・回答・コメント・停止・取得・一覧 |
| `readonly runs` | `Runs` | AI の実行（Run）の取得 |
| `readonly coordinator` | `Coordinator` | コーディネーターのメモと発言の読み取り |
| `readonly automations` | `Automations` | 自動化の一覧・詳細・呼び出しと、実行回操作（`readonly runs: AutomationRuns`） |

リダイレクト（HTTP 3xx）は追わず、`AlpacaworkError`（`code: 'invalid'`）になります（書く操作で先に結果未確定の試行があった後のリダイレクトは `unknown_result`）。

## 呼び出しオプション

各メソッドの末尾の引数で、その呼び出しだけに効く設定を渡せます。入力オブジェクトを取るメソッドでは第 2 引数、入力オブジェクトがない `coordinator.getContext(options?)`・`settings.get(options?)` では第 1 引数です。読む操作は `RequestOptions`、書く操作は `WriteOptions`、`tasks.wait` と `automations.runs.wait` は `WaitOptions`、`sendHook` は `SendHookOptions` です。

| 項目 | 型 | 対象 | 既定値 | 説明 |
| --- | --- | --- | --- | --- |
| `timeoutMs` | `number` | すべて | クライアントの `timeoutMs`（`sendHook` は `65000`）。`tasks.wait`・`automations.runs.wait` のみ必須 | 呼び出し全体の制限時間（正の整数、ミリ秒）。超過で `timeout`（書く操作の送信後は `unknown_result`） |
| `abortSignal` | `AbortSignal` | すべて | なし | 呼び出しを中断するシグナル。中断で `aborted`（書く操作の送信後は `unknown_result`） |
| `opId` | `string` | `WriteOptions` のみ | 1 回ごとに UUID を自動生成 | 重複防止の操作 ID（1〜256 文字の可視 ASCII、`X-Alpacawork-Op-Id` で送信） |
| `fetch` | `typeof globalThis.fetch` | `SendHookOptions` のみ | グローバルの `fetch` | 通信に使う `fetch` 実装（関数でない値は `AlpacaworkError` の `'invalid'`） |

入力型の省略可能な項目（`cursor`・`projectId`・`data`・`ai`・`state` など）だけでなく、クライアントと各呼び出しのオプション型（`AlpacaworkClientOptions`・`RequestOptions`・`WriteOptions`・`WaitOptions`・`SendHookOptions`）の省略可能な項目もすべて `?: T | undefined` で定義されています。`exactOptionalPropertyTypes: true` の環境でも、`{ cursor }` や `{ timeoutMs, abortSignal }` のように `undefined` を含みうる変数をそのまま渡せます（実行時にオブジェクトの `undefined` プロパティは省略されたものとして扱われ、送信対象からも省かれます）。

## タスクと Run の操作

| メソッド | 引数 | 戻り値 | 待つ範囲 | 主な失敗 `code` |
| --- | --- | --- | --- | --- |
| `tasks.create` | `{ projectId: string, title: string, awaitReview?: boolean }` | `{ taskId: string, preview: boolean }` | 待たない | `invalid`・`not_found`・`forbidden`・`conflict` |
| `tasks.request` | `{ taskId: string, instruction: string, data?: Json, ai?: Ai \| readonly Ai[] }` | `{ taskId: string, runId: string, preview: boolean }` | 受付まで | `invalid`・`not_found`・`forbidden`・`conflict`・`limit`・`temporary` |
| `tasks.createAndRequest` | `{ projectId: string, title: string, awaitReview?: boolean, instruction: string, data?: Json, ai?: Ai \| readonly Ai[] }` | `{ taskId: string, runId: string, preview: boolean }` | 受付まで | `invalid`・`not_found`・`forbidden`・`conflict`・`limit`・`temporary` |
| `tasks.wait` | `{ taskId: string }`（`TaskWaitInput`、第 2 引数 `WaitOptions` 必須） | `{ task: TaskDetail }`（`TaskWaitResult`） | `waitingFor !== 'ai'` まで | `invalid`・`not_found`・`timeout`・`aborted` |
| `tasks.answer` | `{ questionId: string, answer: string }` | `{ taskId: string }` | 受付まで | `invalid`・`not_found`・`forbidden`・`conflict` |
| `tasks.comment` | `{ taskId: string, title: string, description: string }` | `{ taskId: string, at: string, preview: boolean }` | 待たない | `invalid`・`not_found`・`forbidden`・`conflict` |
| `tasks.stop` | `{ taskId: string }` | `{ taskId: string, preview: boolean }` | 待たない | `invalid`・`not_found`・`forbidden`・`conflict` |
| `tasks.get` | `{ taskId: string }` | `{ task: TaskDetail }` | 待たない | `invalid`・`not_found`・`forbidden` |
| `tasks.list` | `{ projectId?: string, state?: TaskBaseState \| readonly TaskBaseState[], title?: string, since?: string, limit?: number, cursor?: string, automationId?: string }`（省略可） | `{ tasks: Task[], nextCursor: string \| null }` | 待たない | `invalid`・`not_found`・`forbidden` |
| `runs.get` | `{ runId: string }` | `{ run: RunDetail }` | 待たない | `invalid`・`not_found`・`forbidden` |

- 通常の外部呼び出し（印なし・タスク Run）では `preview` は常に `false` です（自動化プログラムのプレビュー環境で呼んだ場合のみ `preview: true` で仮の ID が返ることがあります）。書く操作では、送信後に結果が確定しない場合に `unknown_result` が返ることがあります。
- `Task`・`TaskDetail`・`waitingFor`・`Run`・`RunDetail` の各項目は [戻り値の共通型](../reference/context.md#戻り値の共通型) と共通です。`RunDetail` は `replyStatus` の判別共用体で、`run.replyStatus === 'present'` のとき `run.reply` は `string`、それ以外（`'pending' | 'missing' | 'too_large' | 'unreadable'`）のとき `run.reply` は `null` に絞り込まれます。
- `projectId`: `tasks.create`・`tasks.createAndRequest` では必須。`tasks.list` で省略すると全プロジェクトが対象です。存在しない `projectId` は `not_found` になります。
- `ai`: 型は `TaskAiChoice`（`Ai | readonly Ai[]`、`type Ai = { agent: string; model?: string | undefined; effort?: string | undefined }`）。`as const` の読み取り専用配列もそのまま渡せます。文字列の AI 名（`'sonnet'` など）は外部 SDK の型では渡せず、実行時にも `invalid` になります。配列にすると AI の利用上限に当たったときに次へ移り、配列末尾で止まります（設定画面の「責任者・作業者のデフォルト」の並びへは移りません）。責任者がいないタスクで省略すると設定画面の「責任者・作業者のデフォルト」の並びが使われ、すでに責任者がいるタスクへの `tasks.request` で指定すると `invalid` になります。
- `awaitReview` と `tasks.request`: `awaitReview` 省略時は `false`（完了でそのまま `done`）、`true` で完了後に確認待ち（`waitingFor: 'review'`）になります。通常の外部呼び出しから `tasks.request` を送ると、確認待ち（`waitingFor: 'review'`）や開いている問い（`waitingFor: 'answer'`）があっても拒否せず、それらを閉じて作業を再開します。プロジェクト自体への依頼は `invalid`、削除済みなど非アクティブなタスクや会話の再確認が必要な状態は `conflict` になります。
- `tasks.answer`: あなたあての問いにあなたとして答えます。回答時点で Run はまだ作られていないため、回答後の Run は `task.lastRun` で読みます。
- `tasks.list`: `title` は完全一致、`since` は指定時刻（ISO 8601、UTC）より後の作成、`state` は `TaskBaseState | readonly TaskBaseState[]`（空配列不可）、`limit` は 1〜100（既定 20、新しい順）、`automationId` はその自動化が直接作ったタスクのみ（子タスクは含まない）。
- サイズ上限: `title` 200 文字、`instruction`・`answer` 160 KiB（`data` 添付時の案内 1 行を含む）、`data` 64 KiB・入れ子 64 段まで（最上位の配列・オブジェクトを 1 段目）、`tasks.comment` の `description` 16 KiB。`data` を付けた依頼では、責任者が `alpacawork automation input --task "$TASK_ID" --request "$REQUEST_ID"` で読みます。

## コーディネーターの操作（`Coordinator`）

画面のコーディネーター会話のメモと、メモ以降のあなたの発言を読みます。外部 SDK にあるコーディネーター操作は読み取り（`coordinator.getContext`）だけです（自動化プログラム内部では `config.uses.coordinator: true` で [`aw.coordinator.getContext`](../reference/context.md#coordinatorgetcontext) を使え、さらに `run` の段で `limits.tasksPerRun` の残りがあれば [`aw.coordinator.run`](../reference/context.md#coordinatorrun) も使えます）。

| 項目 | 型・内容 |
| --- | --- |
| 公開インターフェース | `interface Coordinator { getContext(options?: RequestOptions): Promise<CoordinatorContext>; }`（`AlpacaworkClient.coordinator`） |
| 入力 | なし（第 1 引数が `RequestOptions`） |
| 戻り値 | [`CoordinatorContext`](../reference/context.md#coordinatorcontext)（`{ memo, messages, truncated }`。開いている会話がなければ `{ memo: null, messages: [], truncated: false }`） |
| 権限と設定 | 通常の外部クライアント（印なし）はあなた（人）として読むため専用設定は不要 |
| 主な失敗 `code` | `invalid`（`options` 不正）・`forbidden`（タスク Run の資格情報など読み取り権限のない環境）・`temporary`・`timeout`・`aborted` |

`messages` にはメモ以降のあなたの発言のうち最新 8 件かつ本文合計 8 KiB 以内に収まるものが古い順に入り、収まらない発言は丸ごと省かれて `truncated: true` になります（各フィールドの詳細は [`CoordinatorContext`](../reference/context.md#coordinatorcontext)）。例の `5499` は既定の番号で、違うときは `alpacawork status` に出る URL に置き換えます。

```ts
import { AlpacaworkClient, type CoordinatorContext } from '@alpacakit/alpacawork-sdk';

const aw = new AlpacaworkClient({ server: 'http://127.0.0.1:5499' });
const ctx: CoordinatorContext = await aw.coordinator.getContext();

if (ctx.memo !== null) {
  console.log('Memo:', ctx.memo.text);
}
for (const message of ctx.messages) {
  console.log(message.at, message.text);
}
```

## 設定の操作（`Settings`）

設定画面の「タイムゾーン」と「表示言語」を読み書きします。ほかの設定は扱いません。

| メソッド | 入力 | 戻り値 |
| --- | --- | --- |
| `settings.get(options?)` | なし（第 1 引数が `RequestOptions`） | `{ timezone, language }` |
| `settings.set(input, options?)` | `{ timezone?, language? }`（省略した項目は変わらない） | 変更後の `{ timezone, language, preview }` |

`timezone` は IANA 名（例 `'Asia/Tokyo'`）、`language` は `'en'`・`'ja'`・`'zh-CN'`・`'es'`・`'pt-BR'` です。それ以外の値は `invalid` になります。変更がどこに反映されるかは [`settings.set`](../reference/context.md#settingsset) にあります。

```ts
const { timezone } = await aw.settings.get();
await aw.settings.set({ timezone: 'America/Los_Angeles' });
```

## 自動化の操作

### 一覧と詳細の取得

| メソッド | 入力 | 戻り値 | 主な失敗 `code` |
| --- | --- | --- | --- |
| `automations.list` | `{ projectId?: string }`（省略可） | `{ automations: AutomationListEntry[] }` | `invalid`・`forbidden` |
| `automations.get` | `{ automationId: string }` | `{ automation: Automation }` | `invalid`・`not_found` |

- `automations.list({ projectId })` は、そのプロジェクトに属する自動化に加えて全プロジェクト向け（`project: null`）の自動化も返します（配下のサブプロジェクトは含みません）。存在しない `projectId` を渡しても `not_found` にならず、全プロジェクト向けの自動化だけ（なければ空配列）が返ります。タスク Run 内から別プロジェクトを指定した場合も空配列になります。
- `automations.get` は最新版・稼働中の版と最後の実行（`lastRun`）を返します（日次・週次の統計値は含みません）。

`AutomationListEntry` と `Automation` の主な項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id`・`project`・`name` | `string` / `string \| null` / `string` | 自動化 ID、プロジェクト ID、表示名 |
| `enabled`・`disabledReason` | `boolean` / `string \| null` | 有効か、無効になった理由（例 `'consecutive_failures'`） |
| `awaitingEnable`・`everEnabled` | `boolean` | 未有効の新しい版があるか、一度でも有効になったことがあるか |
| `nextAt` | `string \| null` | 次の予定時刻 |
| `hook` | `{ exists: boolean }` | 受信 URL が作成済みか |
| `pendingSignal` | `{ count: number; firstAt: string; lastAt: string } \| null` | 待機中の外部呼び出しのまとめ情報 |
| `lastRun` | `AutomationLastRun \| null` | 最後の実行の要約（`number`・`state`・`at`・`lastAt`・`httpStatus`・`tasks`。`get` では `event` も含む）。`tasks` はその回が作成または依頼したタスク、`httpStatus` は失敗として記録された送信先操作（`destinations.get`・`destinations.send`）の HTTP ステータス（該当なしなら `null`） |
| `latest`・`live` | `list`: `{ when, timezone }` / `get`: `{ digest, savedAt, facts: { when, limits } }`（未有効なら `live` は `null`） | 保存した最新版と稼働中の版。`list` では `timezone` が直下にあり、`get` では `facts.limits.timezone` に入る |

- `when`（`AutomationTriggerSummary`）: `{ on: { event: AutomationEventKind; before: boolean; where: Json }[] }`（`config.on` に書いたトリガー。1 つだけでも配列。[`before`](../reference/triggers.md#渡る前の値before) で書いたものは `before` が `true`）。
- `limits`（`AutomationLimits`）: `{ perDay, cooldownMinutes, waitForPrevious, until, timeoutMinutes, valueWithinSeconds, aiCallsPerDay, tasksPerRun, timezone }`（各上限の意味は [`config.limits`](../reference/program.md#configlimits)）。

### 呼び出し（`automations.signal`）

有効な `signal` 自動化へ呼び出しを送信します。`alpacawork automation signal` と同じ操作です。

- 新規の呼び出しで、対象の自動化が無効・削除済み、または稼働中の版のトリガーが `signal` でない場合は `conflict` を投げます（すでに受付記録に残っている同じ `key` の再送は、稼働状態の検査より先に照合され、同じ `data` なら前の受付結果が返ります）。
- 受付記録に残っている同じ `key` に異なる `data` を渡した場合も `conflict` を投げます（重複照合と保持期間のルールは [重複防止と受付記録の保持](../guides/external-calls.md#重複防止と受付記録の保持) にあります）。

#### 入力（`AutomationSignalInput`）

| 項目 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `automationId` | `string` | 必須 | 自動化の ID（例 `'A3'`） |
| `key` | `string` | 任意 | 重複防止キー（1〜512 文字）。自動化側では `event.items[].key` に渡る。省略時は `opId` が重複判定に使われ、`event.items[].key` は `null` になる |
| `data` | [`Json`](../reference/program.md#json) | 任意 | 渡す JSON（64 KiB まで、入れ子 8 段まで）。省略時は `null`。`event.items[].data` に渡る |

#### 戻り値（`AutomationSignalResult`）

`receipt` は `status` による判別共用体です。`status === 'skipped'` のとき `reasonKind` は非空の `string`、`status === 'accepted' | 'coalesced'` のとき `reasonKind` は `null` に絞り込まれます。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `automation` | `{ id: string; project: string \| null }` | 対象の自動化 ID とプロジェクト ID |
| `receipt.id` | `string` | 今回の呼び出しの UUID。`accepted` では開始された回の `event.ref` と一致する |
| `receipt.at` | `string` | 受付時刻（ISO 8601、UTC） |
| `receipt.runNumber` | `number` | この受付が属する実行回の番号（新規受付・`coalesced` のまとめ先・`skipped` の記録先。同じキーの再送では最初と同じ番号が返る）。そのまま `automations.runs.get`・`automations.runs.wait` に渡せる（まとめられたスキップ回の扱いは [実行履歴の取得と完了待ち](#実行履歴の取得と完了待ち)） |
| `receipt.status` | `'accepted' \| 'coalesced' \| 'skipped'` | 受付結果（新規受付・待機中の回へまとめ・受付時スキップ） |
| `receipt.reasonKind` | `string \| null` | 受付時に `skipped` になった理由コード（型は非空の `string`）。現在の `signal` の受付で `skipped` になる理由は `'daily_limit'`（1 日の上限到達）と `'automation_expired'`（`limits.until` 超過）の 2 つ。`'accepted'`・`'coalesced'` では `null`（受付のあとに回がスキップされたときの理由は、取得した実行回の `run.reasonKind` に入る） |
| `duplicate` | `boolean` | 同じキーの受付記録と一致して前の結果を返したとき `true` |

### 実行履歴の取得と完了待ち

| メソッド | 入力 | 戻り値 | 待つ範囲 | 主な失敗 `code` |
| --- | --- | --- | --- | --- |
| `automations.runs.list` | `{ automationId?: string; taskId?: string; projectId?: string; limit?: number; cursor?: string }`（すべて任意。`limit` は整数 1〜200・既定 50） | `{ runs: AutomationRunSummary[]; nextCursor: string \| null }` | 待たない | `invalid`・`not_found`・`forbidden` |
| `automations.runs.get` | `{ automationId: string; runNumber: number }` | `{ run: AutomationRun; tasks: { id: string; title: string; state: TaskState \| null }[]; newer: number \| null; older: number \| null; event: AutomationEvent \| null }` | 待たない | `invalid`・`not_found` |
| `automations.runs.wait` | `{ automationId: string; runNumber: number }`（`AutomationWaitInput`、第 2 引数 `WaitOptions` の `timeoutMs` 必須） | `{ run: AutomationRun }`（`AutomationWaitResult`） | `state` が `'waiting'`・`'running'` 以外になるまで | `invalid`・`not_found`・`timeout`・`aborted` |

- `runs.list` の並び順は `at` 降順です。同じ時刻のときは、`automationId` 指定時は `number` 降順、`automationId` 省略時は自動化番号（`A` に続く番号）の降順が先で、その中で `number` 降順になります。次ページを読むときは前の戻り値の `nextCursor` を `cursor` に渡します（不正な `cursor` は `invalid`）。
- `runs.list` の絞り込みと失敗: `taskId` はそのタスクをきっかけに動いた本番（`mode: 'live'`）の回に絞ります。存在しない `automationId` は `not_found` です。端末からの `projectId` 指定には、そのプロジェクト・配下のプロジェクト・全プロジェクト向けの自動化が含まれ、存在しない `projectId` を渡しても `not_found` にならず全プロジェクト向けの履歴（なければ空配列）が返ります。
- `runs.get` の戻り値にある外側の `event` は保持されたイベント本体（構造は [トリガーと event](../reference/triggers.md)。`before` の自動化では `value` を持つ `RequestValueEvent` などの型になり、`'value' in event` で見分ける）、`run.event` はその参照（`{ kind, ref, manual }`）です。
- `runs.get` の戻り値の `tasks` はその回で作成または依頼したタスク、`newer`・`older` は同じ自動化の次の回と前の回の番号です（読める回が無ければ `null`）。
- `runs.wait` は `run.state` が `'waiting'` でも `'running'` でもなくなるまで `automations.runs.get` をポーリングし、`{ run }` を返します（すでに終了していれば即座に返します）。待機中の `temporary` や 1 回の試行の時間切れは `timeoutMs` の範囲内で再試行し、`abortSignal` で中断すると `aborted` を投げます（自動化の実行自体は止まりません）。
- まとめられたスキップ回（`skipped`）の扱い: 同じ日・同じ理由でスキップされた回は、先の回に 1 つへまとめられることがあります。テスト実行や「今すぐ 1 回実行」で始めた回は、まとめられません。まとめられたあとも、受け取った `receipt.runNumber` のまま `runs.get`・`runs.wait` を引けます。その場合はまとめ先の回が返るため、返る `run.number` は渡した `runNumber` と異なり、`run.count` が増えています（番号を記録や照合に使う場合は注意してください）。あわせて、返る `run.event`（`ref`）や `runs.get` の `event`（`ref`・`items` など）もまとめ先の回のもので、受け取った呼び出しの内容とは異なることがあります。

#### `AutomationRunSummary`（`runs.list` の各要素）

`AutomationRun` から `report`・`operations`・`output` を除き、一覧表示用の項目を足した形です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `automationId` | `string` | 自動化 ID |
| `number`・`version` | `number` | 実行番号と版番号（`automations.runs.stop` の `expectedRunVersion` に渡す） |
| `digest`・`activationRevision` | `string` / `number \| null` | 実行した版のダイジェストと有効化リビジョン |
| `event` | `{ kind: AutomationEventKind; action: string \| null; ref: string; manual: boolean }` | きっかけになったイベントの参照。`action` は `schedule` と `signal` では `null` |
| `mode` | `'live' \| 'trial'` | 本番実行かテスト実行か |
| `state`・`phase` | `AutomationRunState` / `'condition' \| 'run' \| 'background' \| 'stopping' \| null` | 実行の状態と現在の段階。`background` は、結果が決まった後に[裏の処理](../reference/program.md#返した後も続く処理)が続いている間（`state` はもう終わった値になる） |
| `at`・`lastAt` | `string` | 受付または最初の発生時刻と、最新のまとめ時刻（ISO 8601、UTC） |
| `startedAt`・`phaseStartedAt`・`runStartedAt`・`finishedAt` | `string \| null` | 実行開始時刻・現在段階の開始時刻・`run` 開始時刻・結果が決まった時刻（未開始・未終了なら `null`） |
| `startedBy` | `{ kind: 'user' } \| { kind: 'coordinator'; runId: string \| null } \| { kind: 'ai'; runId: string; taskId: string; role: 'owner' \| 'member' } \| null` | テスト実行や「今すぐ 1 回実行」を始めた相手。AI なら、作業していたタスク・役割・Run の ID。コーディネーターなら、画面で返答していた Run の ID（外部の会話では `null`）。トリガーで始まった回は `null` |
| `count` | `number` | まとまった回数（通常 `1`、同じ理由のスキップなどがまとまると増える） |
| `reasonKind`・`reason` | `string \| null` | `skipped`・`stopped`・`failed` および停止処理中（`state: 'running'`・`phase: 'stopping'`）の理由の種類と説明。裏の処理が最後まで終わらなかった回では `background_` で始まる種類 |
| `condition` | `{ run: boolean; reason: string } \| null` | `condition` 関数の判定結果 |
| `summary`・`notify` | `string \| null` / `boolean` | `run` が返した要約と急ぎの指定 |
| `delivery` | `'list' \| 'urgent' \| 'task' \| null` | 結果の届き方。`list` は「自動化」タブ、`urgent` は「自動化」タブと通知、`task` は確認待ちのタスク、`null` は「実行結果」タブだけ |
| `passed` | `'changed' \| 'unchanged' \| 'rejected' \| 'declined' \| 'skipped' \| 'failed' \| null` | [`before`](../reference/triggers.md#渡る前の値before) の自動化が、受け取った値をどうしたか。`changed` は変えた、`unchanged` は変えずに返した、`rejected` は AI に送り返した。`declined`（`condition` が `run: false`）・`skipped`（上限などで飛ばした）・`failed`（失敗した）では、受け取った値がそのまま渡る。`before` 以外の回、テスト実行の回、扱いが決まる前の回、値の記録が消えた後は `null` |
| `error` | `AutomationRunError \| null` | `failed` 時、または裏の処理が失敗した時の詳細（`code`・`message`・`file`・`line`。下述） |
| `tasks` | `{ id: string; title: string; state: TaskState \| null }[]` | この回で作成または依頼したタスクの要約 |
| `httpStatus` | `number \| null` | この回で失敗として記録された送信先操作（`destinations.get`・`destinations.send`）の HTTP ステータス（該当なし、または応答記録がなければ `null`） |

- `AutomationRunError` の `code` は `AutomationOperationCode` の 11 種類（`AlpacaworkError` の 9 種類 + `'ai_unavailable'`・`'destination_missing'`）に加えて `'interrupted'`・`'program_start_failed'`・`'program_no_result'` または `null` です。`code` と `message` は片方だけに値が入ります（実行時コードがあるときは `message: null`、通常の例外メッセージのときは `code: null`）。`file`・`line` は発生箇所が分かったときだけ入ります。

#### `AutomationRun`（`runs.get` の `run`）

`AutomationRunSummary` の項目（`automationId`・`tasks`・`httpStatus` を除く）に加えて、次の項目を含みます。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `report` | `string \| null` | `done` のときにプログラム（`run`）が返した詳細な報告 |
| `returned` | 渡した値 \| `{ rejected: string }`（任意） | `before` の自動化が返した値、または `aw.reject` の理由。渡せる値が返らなかった回にはない |
| `operations` | `AutomationRunOperation[]` | 各操作の記録（下表） |
| `output` | `{ stream: 'stdout' \| 'stderr'; text: string }[]` | プログラムの標準出力・標準エラー |

- `run.report` には、自動化プログラムの `run` 自身が返した報告だけが入ります。タスクを作成・依頼する自動化では、AI の作業結果はタスク側に残るため、`automations.runs.list` か `automations.runs.get` の `tasks[].id`（または `operations` の対象タスク ID）を `aw.tasks.get({ taskId })` に渡して `task.report` を読み、返った `task.lastRun` があればその `id` を `aw.runs.get({ runId })` に渡して AI の返答を読みます。
- `coalesced` は、1 つの待機中の回にまとまったという受付結果です（その回が期限切れや実行上限でスキップされることもあります）。`report` は、まとめ先の本処理（`run`）が実際に動いて報告を返した場合に、その回に 1 件入ります（呼び出しごとの個別 `report` には分かれません）。

#### `AutomationRunOperation`（`operations` の各要素）

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `ordinal` | `number` | この回の中での操作の通し番号 |
| `name` | `string` | 操作名（例 `'tasks.createAndRequest'`・`'agent.run'`） |
| `outcome` | `'running' \| 'done' \| 'failed'` | 操作の結果 |
| `code` | `AutomationOperationCode \| null` | 失敗時のエラーコード（`AlpacaworkError` の 9 種類に加えて `'ai_unavailable'`・`'destination_missing'`）。失敗以外は `null` |
| `target` | [`Json`](../reference/program.md#json) \| `null` | 操作対象の要約（タスク ID や送信先名など）。対象がない・未記録のときは `null` |
| `input` | [`Json`](../reference/program.md#json) | 操作に渡した入力の要約（入力なし・未記録のときは `null`） |
| `result` | [`Json`](../reference/program.md#json) \| `null` | 操作の戻り値の要約。記録がなければ `null`（失敗した操作でも、送信先の応答ステータスや本文の要約などが入る場合がある） |
| `replaced` | `boolean` | プレビューで実操作の代わりに仮の結果を返したか（`runs.get` では通常 `false`） |
| `at` | `string` | 操作の開始時刻（ISO 8601、UTC） |
| `durationMs` | `number \| null` | 所要時間（ミリ秒）。実行中または未記録のときは `null` |
| `taskState` | `TaskState \| null` | タスクの書く操作が対象にしたタスクの現在の状態（`TaskBaseState` に `'held'` を含む）。タスクの書く操作以外や削除済みのときは `null` |
| `usage` | `{ model: string \| null; costUsd: number \| null; inputTokens: number \| null; outputTokens: number \| null } \| null` | AI 呼び出し（`agent.run`・`coordinator.run`）の使用量。AI 呼び出し以外は `null`、各項目も未取得のときは `null` |

#### 実行の状態（`AutomationRunState`）

| `state` | 意味 |
| --- | --- |
| `waiting` | 待機中 |
| `running` | 実行中 |
| `done` | 完了（`run` が正常終了。自動化が作ったタスクの成否は含まない） |
| `skipped` | スキップ（`condition` が `run: false` を返した、上限に該当した、または開始前に中止した） |
| `failed` | 失敗（例外・操作エラー・起動失敗・時間切れなど） |
| `stopped` | 中止（`run` の実行中に中止した、または操作上限に達した） |

### 実行の中止（`automations.runs.stop`）

待機中（`waiting`）または実行中（`running`）の自動化の回を中止します。

- 入力（`AutomationRunStopInput`）: `{ automationId: string; runNumber: number; expectedRunVersion: number }`（すべて必須）
- 戻り値（`AutomationRunStopResult`）: `{ automation: { id: string; project: string | null }; run: AutomationRun }`
- `expectedRunVersion` には事前に読んだ `run.version` を渡します。該当する回がない場合は `not_found`、すでに終了しているかサーバー側の版が変わっている場合は `conflict` になります。
- 実行中（`running`）の回を止めた直後は、停止処理中の `phase: 'stopping'` で返ることがあります。

```ts
const { run } = await aw.automations.runs.get({ automationId: 'A3', runNumber: 1 });
if (run.state === 'waiting' || run.state === 'running') {
  const stopped = await aw.automations.runs.stop({
    automationId: 'A3',
    runNumber: run.number,
    expectedRunVersion: run.version,
  });
  console.log(stopped.run.state, stopped.run.phase);
}
```

## `sendHook(input, options?)`

発行済みの受信 URL へ JSON を送信します。第 2 引数は `SendHookOptions`（`timeoutMs`・`abortSignal`・`fetch`）。受信 URL だけで対象の 1 つの自動化を呼び出せるため CI へ渡す設定を絞れますが、同じサーバーへのネットワーク上の到達権限そのものを制限する仕組みではありません（URL に到達できる環境なら誰でもその自動化を呼べます）。

### 入力（`SendHookInput`）

| 項目 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `url` | `string \| URL` | 必須 | 発行済みの受信 URL（`<オリジン>/hooks/<43文字のトークン>` の正確なパスのみ。クエリ・フラグメント・認証情報は不可、`http:` はループバックのみ） |
| `key` | `string` | 必須 | 重複防止キー（印字可能 ASCII `0x20`〜`0x7E` の 1〜512 文字、前後の空白は不可・内部の半角空白は可）。`Idempotency-Key` ヘッダーで送信 |
| `data` | [`Json`](../reference/program.md#json) | 必須 | 自動化へ渡す JSON（64 KiB まで、入れ子 8 段まで、`undefined` 不可）。`event.items[].data` に渡る |

### 戻り値（`SendHookResult`）

| 条件 | 戻り値 |
| --- | --- |
| 自動化が有効で受け付けた（HTTP `202`、重複再送は `200`） | `{ automationEnabled: true; result: AutomationSignalResult }` |
| 自動化が無効（HTTP `204`） | `{ automationEnabled: false; result: null }` |

- `input` がオブジェクトでない場合と `url` 形式不正は `TypeError`、`key`・`data`・`options`（`null` 等）・`options.fetch` 不正は `AlpacaworkError`（`code: 'invalid'`）を投げます。
- HTTP `408`・`429` を受けた場合、`sendHook` は `AlpacaworkError`（`code: 'temporary'`、`detail` に `{ reason: 'busy', status }`）を投げ、SDK 内では自動再送しません。
- `sendHook` の失敗時は `error.opId` が常に `null` です。送信後に結果が確定しない `unknown_result` のときは、同じ `url`・`key`・`data` で送り直します。なお、1 回目の試行で結果が確定しなかった後の再送で HTTP `204`（無効）や拒否応答が返った場合、1 回目が受け付けられたか確定できないため `unknown_result` になります。
- サーバーをバックアップから復元した後は受信 URL のトークンが変わり、古い URL は `404` になります（各 HTTP ステータスは [HTTP ステータスコード](../guides/incoming-webhook.md#http-ステータスコード) にあります）。

## エラー（`AlpacaworkError`）

- `TypeError` を投げる条件: `new AlpacaworkClient` の引数不正（`options` がオブジェクトでない、`server` 形式不正、`timeoutMs` が正の整数でない、`fetch` が `undefined` 以外かつ関数でない）と、`sendHook` の `input` がオブジェクトでない場合・`url` 形式不正。
- `AlpacaworkError` を投げる条件: メソッド呼び出し時の引数・`options`・`opId`・`ai` 形式・`sendHook` の `key`/`data`/`options`/`fetch` 不正、送信前の JSON 値検査違反、リダイレクト（HTTP 3xx）、サーバー応答・通信エラーはすべて `AlpacaworkError` です（`error instanceof AlpacaworkError` で判別）。書く操作を送る前に失敗した場合（入力・オプション・JSON 値の検査による `invalid`、実行環境の認証情報検査による `forbidden`、送信前の復元 ID 確認の失敗、送信前の `aborted`・`timeout`）は、どの経路でも `error.opId` は `null` になります。
  - 送信前の JSON 値検査: 書く操作と `sendHook` は通信を行う前に値を検証し、`NaN`・`Infinity` などの非有限数、`BigInt`、関数、`Symbol`、循環参照、上限を超える入れ子（入力オブジェクト全体ではなく、渡す JSON 値そのものの最上位の配列・オブジェクトを 1 段目として、タスクの `data` など書く操作の JSON 値は 64 段まで、`automations.signal`・`sendHook` の `data` は 8 段まで）、プレーンオブジェクト以外のオブジェクト（`Date`・`Map` など）、配列内の `undefined`、配列に付いた要素以外のプロパティ（`Object.assign([1], { extra: 1 })` など）、`sendHook` の `data: undefined` を `AlpacaworkError`（`code: 'invalid'`、`opId: null`）で拒否します（オブジェクトの `undefined` プロパティは省略されます）。HTTP・CLI・MCP で直接送った場合も入力の検査で拒否されます（HTTP は `400`、CLI は終了コード `2`、MCP はツールのエラー（`isError: true`））。返る `error.code` は経路と深さによって `'invalid_input'` か `'too_deep'` になるため、どちらも入力の誤りとして扱ってください。

```ts
class AlpacaworkError extends Error {
  readonly code: 'invalid' | 'not_found' | 'forbidden' | 'conflict' | 'limit'
      | 'temporary' | 'unknown_result' | 'timeout' | 'aborted';
  readonly operation: string;   // 例 'tasks.request'
  readonly opId: string | null; // 書く操作で送信した X-Alpacawork-Op-Id（読む操作・sendHook・送信前に失敗したエラーは null）
  readonly detail: Json | null; // サーバーまたは通信層の補足情報
}
```

| `code` | 意味 | 対応 |
| --- | --- | --- |
| `invalid` | 引数・JSON 値・形式・URL が合わない、またはリダイレクト（3xx） | 引数や設定を直す |
| `not_found` | 対象がない、または見えない | ID を確認する |
| `forbidden` | 見えるが操作が許されていない | [実行環境による権限の違い](#実行環境による権限の違い) を見直す |
| `conflict` | 今の状態ではできない（問いが閉じた、`expectedRunVersion` 不一致、重複キーに別本文など） | 読み直して決め直す |
| `limit` | 上限に達した | 上限を確認し、時間をおく |
| `temporary` | 一時的に使えない（`detail.reason`: `'unreachable'`・`'no_ai'`・`'busy'`・`'no_answer'`・`'invalid_answer'` など） | URL とサーバーの起動を確かめ、時間をおいてやり直す |
| `unknown_result` | 書く操作を送ったが結果が分からない（送信後の時間切れ・中断・切断、結果未確定後の拒否・3xx を含む） | 同じ `opId`（`sendHook` は同じ `key`）と同じ引数で送り直す |
| `timeout` | `timeoutMs` が過ぎた | `tasks.wait`・`automations.runs.wait` なら処理は継続中。同じ `taskId`（または `runNumber`）で待ち直すか、停止する |
| `aborted` | `abortSignal` で中断した | 何もしない（`tasks.wait`・`automations.runs.wait` なら処理は継続中） |

```ts
import { AlpacaworkError } from '@alpacakit/alpacawork-sdk';

try {
  await aw.tasks.request({ taskId, instruction: 'Continue with step 2.' }, { opId });
} catch (error) {
  if (error instanceof AlpacaworkError) {
    console.error(error.operation, error.code, error.opId, error.detail);
  } else {
    throw error;
  }
}
```

## 自動再送と重複防止

### SDK が自動で行う再送

- 書く操作（`tasks.*` の書き込み・`settings.set`・`automations.signal`・`automations.runs.stop`・`sendHook`）で結果を確定できない失敗（送信後の切断・時間切れ、HTML や空本文の `503` のように alpacawork の応答形式として解釈できない応答、`retry: 'check'` の応答など）が起きた場合、SDK は同じ `opId`（`sendHook` は同じ `Idempotency-Key`）のまま `timeoutMs` の範囲内で初回を含め最大 3 回（250 ミリ秒・1,000 ミリ秒待機、1 回の HTTP 試行は最大 30 秒）自動再送します。それでも確定しない場合、または結果未確定の試行の後に拒否応答・リダイレクト（3xx）・`204` が返った場合は `unknown_result` を投げます。
- 書く操作でも、alpacawork が明確に拒否した応答（構造化されたエラー応答で `retry !== 'check'` のもの、および `sendHook` での `408`・`429`）は再送せず、その失敗をすぐ返します。HTTP ステータス番号だけで再送の有無が決まるのではなく、「明確な拒否応答か、結果を確定できない応答か」で分かれます。
- `tasks.wait` と `automations.runs.wait` は待機中に一時エラー（`temporary`）や 1 回の試行の時間切れが起きた場合、`timeoutMs` の範囲内でポーリングを続けます。
- そのほかの読む操作（`tasks.get`・`tasks.list`・`runs.get`・`coordinator.getContext`・`settings.get`・`automations.list`・`automations.get`・`automations.runs.list`・`automations.runs.get`）は自動再送しません（1 試行あたり最大 30 秒、`timeoutMs` の範囲内）。

### 呼び出し側が送り直すときの重複防止

- タスクの書く操作（`opId` を使う）: 呼び出し前に重複防止の操作 ID（1〜256 文字の可視 ASCII、例 UUID）を保存して第 2 引数 `{ opId }` に渡します。`unknown_result` や `temporary` が出たら、同じ `opId` と同じ引数で送り直せば前の結果が返り二重作成されません。ただしサーバーをバックアップから復元した後は前の書き込みとの照合は保証されないため、復元後は `tasks.list` などで結果を確認してから送り直してください。送信に使った ID は `error.opId` でも確認でき、CLI で状態を確認できます（`5499` は既定の番号で、違うときは `alpacawork status` に出る URL に置き換えます）。

```sh
SERVER=http://127.0.0.1:5499
OP_ID=ここにerror.opIdを入れる
alpacawork --server "$SERVER" operation get --op-id "$OP_ID"
```

- `settings.set`: 同じ値で呼び直します。
- `automations.signal`: `key` を指定した場合は同じ `key` と同じ `data`、`key` を省略した場合は同じ `opId` と同じ `data` で送り直します（受付記録の保持期間や照合条件は [重複防止と受付記録の保持](../guides/external-calls.md#重複防止と受付記録の保持) にあります）。保持期間後やリストア後は先に `automations.runs.list` で確認します。
- `sendHook`: `opId` は使わないため、同じ `url`・`key`・`data` で送り直します（失敗時の `unknown_result` の扱いは [`sendHook(input, options?)`](#sendhookinput-options) にあります）。
- `automations.runs.stop`: `automations.runs.get` で最新の状態を読み、まだ止まっていなければ新しい `run.version` で呼び直します。

## 実行環境による権限の違い

SDK がサーバーへ送る実行元の印は、alpacawork が実行環境へ渡す専用トークン（タスク Run の `ALPACAWORK_RUN` + `ALPACAWORK_RUN_TOKEN`、または自動化プログラムの `ALPACAWORK_PROGRAM_TOKEN` + `ALPACAWORK_PROGRAM_RESTORE_ID`）だけです。Claude Code や Codex などの会話の印は拾いません。

| 実行環境 | 誰として扱うか | できること |
| --- | --- | --- |
| 印なし（通常のスクリプト・アプリ） | あなた（人） | SDK の全操作をどのタスクにも呼べる。`tasks.request` は開いている問いや確認待ちを閉じて作業を再開する（プロジェクト自体への依頼は `invalid`、非アクティブなタスクは `conflict`） |
| タスクの Run 内（`ALPACAWORK_RUN` + `ALPACAWORK_RUN_TOKEN` あり） | その Run | 自分のプロジェクトの参照、`tasks.comment`、同じプロジェクトの `automations.signal`（自動化が作ったタスクの Run を除く）。`coordinator.getContext` やほかの操作は `forbidden` |
| 自動化プログラム内（`ALPACAWORK_PROGRAM_TOKEN` + `ALPACAWORK_PROGRAM_RESTORE_ID` あり） | その自動化 | 通常は外部 SDK ではなく第 2 引数 `aw` を使う。この印がある環境から呼ぶとその自動化の権限・プレビュー挙動（`preview: true` になりうる）で動き、実行時の `ai` は宣言済み AI 名のみ受理する（外部公開型では `Ai \| readonly Ai[]` に限定） |

## 自動化の中（`context`）との違い

タスク・Run・コーディネーター・設定の操作は、自動化プログラム（`main.ts`）の第 2 引数（[context の操作](../reference/context.md)）と基本の名前と戻り値が共通ですが、次の点が異なります。

| 点 | 自動化の中（`context`） | 外部 SDK（`AlpacaworkClient`） |
| --- | --- | --- |
| 作成時の `projectId`（`tasks.create`・`tasks.createAndRequest`） | 省略可 | 必須 |
| `ai` の指定（`tasks.request`・`tasks.createAndRequest`） | `config.uses.ai` に定義した名前（`string \| string[]`） | `{ agent, model?, effort? }`（`Ai \| readonly Ai[]`） |
| コーディネーター | `config.uses.coordinator: true` が必要。[`coordinator.getContext`](../reference/context.md#coordinatorgetcontext) と [`coordinator.run`](../reference/context.md#coordinatorrun)（`run` のみ、`limits.tasksPerRun` の残りが必要）あり | 設定不要。`coordinator.getContext` のみ（読み取り専用） |
| 自動化が作ったタスクの絞り込み（`tasks.list`） | `createdByThis: true`（ほかに `createdToday` あり） | `automationId`（`createdByThis`・`createdToday` はなし） |
| 書く操作の `urgent`・`opId` | `urgent` あり、`opId` なし | `urgent` なし、第 2 引数に `opId` あり |
| 片方にしかない操作 | [`agent.run`](../reference/context.md#agentrun)・[`coordinator.run`](../reference/context.md#coordinatorrun)・`folder.*`・`destinations.*`・`automation.*`・`z` | `tasks.answer`・`automations.*`・`sendHook` |
