# トリガーと event

自動化を実行するきっかけの種類を「トリガー」と呼び、`config.on` に1つ指定します。条件に合うイベントが発生すると、自動化の実行候補になります。`condition` や `run` が呼ばれるときは、その内容が `event` として渡されます。

## トリガー一覧

トリガーは次の5種類です。

| トリガー | `config.on.event` の値 | `where` で指定できる条件 |
| --- | --- | --- |
| [定期実行](#定期実行schedule) | `schedule` | cron の時刻指定 |
| [状態変更](#状態変更taskstate_changed) | `task.state_changed` | 変更前後の状態・直接依頼か・使用スキル |
| [指示・質問](#指示質問taskmessage) | `task.message` | 送り主・種類・役割・含む文字 |
| [AI の実行](#ai-の実行runstate_changed) | `run.state_changed` | 変更後の状態・役割 |
| [外部呼び出し](#外部呼び出しsignal) | `signal` | なし |

自動化が作成したタスクでは、既定では実行候補になりません。状態変更は、自動化が状態を変更した場合も実行候補になりません。これらを含めるには `where` に `includeAutomated: true` を指定します。

## 共通の event 項目

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `kind` | `string` | トリガーの種類。`config.on.event` と同じ値 |
| `ref` | `string` | イベントを指す ID。プレビューで対象を選ぶときに使う |
| `at` | `string` | 発生時刻 |
| `manual` | `boolean` | 自動で発生した場合は `false`、テストなどは `true` |

時刻の項目はすべて ISO 8601（UTC）の文字列です。

## event.task の構造

状態変更、指示・質問、AI の実行の `event` には、`task`（`EventTask`）が含まれます。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | タスクの ID（例 `T12`） |
| `title` | `string` | タスクの現在のタイトル |
| `state` | [`TaskBaseState`](#taskbasestate) | 発生時のタスクの状態 |
| `userRequested` | `boolean` | あなたが直接依頼したタスクか（`awaitReview: true` で作成したタスクも `true`） |
| `origin` | `AutomationOrigin \| null` | 作成した自動化。自動化以外なら `null` |

`origin`（`AutomationOrigin`）の項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `automationId` | `string` | 作成した自動化の ID（例 `A3`） |
| `name` | `string` | 作成時の自動化の名前 |
| `runNumber` | `number` | 作成した回の番号 |

### TaskBaseState

状態の表示名との対応です。

| 値 | 状態の表示名 |
| --- | --- |
| `todo` | 未着手 |
| `doing` | 作業中 |
| `waiting` | 確認待ち |
| `error` | エラー |
| `done` | 完了 |
| `stopped` | 中止 |

## 定期実行（schedule）

指定した時刻になると、実行候補になります。時刻は `config.timezone` を基準に計算します。

### config の例

平日の朝9時に実行する例です。

```ts
export const config = {
  on: { event: 'schedule', where: { cron: '0 9 * * 1-5' } },
  timezone: 'Asia/Tokyo',
  limits: { perDay: 1 },
} satisfies Config;
```

### where

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `cron` | `string` | 必須 | 5項目の cron 式（分・時・日・月・曜日） |

### event

[共通の event 項目](#共通の-event-項目)に加えて、次の項目があります。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `scheduledAt` | `string` | 予定されていた時刻 |

### event の例

```json
{
  "kind": "schedule",
  "ref": "2026-12-14T00:00:00.000Z",
  "at": "2026-12-14T00:00:00.000Z",
  "manual": false,
  "scheduledAt": "2026-12-14T00:00:00.000Z"
}
```

## 状態変更（task.state_changed）

タスクの状態が変わると、実行候補になります。責任者が作った子タスクの状態変更でも起きます（あなたが直接依頼したタスクだけに絞るときは `where.userRequestedOnly: true` を使います）。タスクを後回しにする印（「保留」）の切り替えだけでは実行候補になりません。

### config の例

あなたが依頼したタスクが完了したときに実行する例です。

```ts
export const config = {
  on: {
    event: 'task.state_changed',
    where: { to: 'done', userRequestedOnly: true },
  },
  limits: { perDay: 20 },
} satisfies Config;
```

### where

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `from` | [`TaskBaseState`](#taskbasestate) か配列 | すべての状態 | 変更前の状態 |
| `to` | [`TaskBaseState`](#taskbasestate) か配列 | 必須 | 変更後の状態 |
| `userRequestedOnly` | `boolean` | `false` | あなたが直接依頼したタスクのみに限定するか |
| `skills` | `string[]` | 絞らない | いずれかのスキルを使ったタスクに限定する |
| `includeAutomated` | `boolean` | `false` | 自動化が作成したタスクや、自動化が状態を変更した場合も含めるか |

`skills` を指定した場合は、AI が使ったスキルを発生から60秒以内に集計できた場合のみ、実行候補になります。

### event

[共通の event 項目](#共通の-event-項目)に加えて、次の項目があります。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `task` | [`EventTask`](#eventtask-の構造) | 状態が変わったタスク |
| `title` | `string` | 状態を変更した報告や操作のタイトル。なければタスクのタイトル |
| `description` | `string` | その本文 |
| `descriptionTruncated` | `boolean` | `description` を 64 KiB で切り詰めたか |
| `from` | [`TaskBaseState`](#taskbasestate) | 変更前の状態 |
| `to` | [`TaskBaseState`](#taskbasestate) | 変更後の状態 |

`event.description` には状態を変えた操作の本文が入ります（確認待ちを受け入れて `done` にした場合は受け入れ時のコメントで、未入力なら空文字 `""`、確認待ちなしで責任者が完了報告して `done` になった場合はその報告本文が 64 KiB まで入ります）。確認待ちの有無によらずタスクの結果（責任者の最後の報告）を読むときは、`aw.tasks.get({ taskId: event.task.id })` の `task.report` を使います。

### event の例

```json
{
  "kind": "task.state_changed",
  "ref": "L2a1b3c4d-5e6f-47a8-9b0c-1d2e3f4a5b6c",
  "at": "2026-12-13T03:15:00.000Z",
  "manual": false,
  "task": {
    "id": "T12",
    "title": "Fix the login form",
    "state": "done",
    "userRequested": true,
    "origin": null
  },
  "title": "Accepted the result",
  "description": "Looks good.",
  "descriptionTruncated": false,
  "from": "waiting",
  "to": "done"
}
```

## 指示・質問（task.message）

タスクに人や AI からメッセージが届くと、実行候補になります。通常のコメントでは実行候補になりません。

### config の例

AI から質問が届いたときに実行する例です。

```ts
export const config = {
  on: { event: 'task.message', where: { by: 'ai', type: 'question' } },
  limits: { perDay: 20 },
} satisfies Config;
```

### where

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `by` | `'human' \| 'ai'` | 必須 | `human` はあなたとコーディネーター、`ai` はタスクの AI |
| `type` | 値か配列 | すべての種類 | メッセージの種類 |
| `role` | 値か配列 | どちらも | 送り主の役割 |
| `contains` | `string` | 絞らない | タイトルか本文に含む文字列（大文字・小文字を区別） |
| `includeAutomated` | `boolean` | `false` | 自動化が作成したタスクのメッセージも含めるか |

`by: 'human'` の値（`HumanMessageType` と `HumanMessageRole`）です。

| 項目 | 値 | 意味 |
| --- | --- | --- |
| `type` | `answer` | 質問への回答 |
| `type` | `send_back` | 成果の差し戻し |
| `type` | `accept` | 成果の受け入れ |
| `type` | `instruction` | タスクへの指示 |
| `role` | `user` | あなた |
| `role` | `coordinator` | コーディネーター |

`by: 'ai'` の値（`AiMessageType` と `AiRole`）です。

| 項目 | 値 | 意味 |
| --- | --- | --- |
| `type` | `report` | 作業の報告 |
| `type` | `question` | 質問 |
| `type` | `instruction` | 別の AI への指示 |
| `role` | `owner` | タスクの責任者 |
| `role` | `member` | メンバーの AI |

### event

[共通の event 項目](#共通の-event-項目)に加えて、次の項目があります。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `task` | [`EventTask`](#eventtask-の構造) | メッセージのタスク |
| `title` | `string` | メッセージのタイトル。なければタスクのタイトル |
| `description` | `string` | メッセージの本文 |
| `descriptionTruncated` | `boolean` | `description` を 64 KiB で切り詰めたか |
| `by` | `'human' \| 'ai'` | `human` はあなたとコーディネーター、`ai` はタスクの AI |
| `type` | `HumanMessageType \| AiMessageType` | メッセージの種類 |
| `role` | `HumanMessageRole \| AiRole` | 送り主の役割 |

`type` と `role` の値は、この節の `where` にある表と同じです。

### event の例

```json
{
  "kind": "task.message",
  "ref": "L9f8e7d6c-5b4a-4321-89ab-cdef01234567",
  "at": "2026-12-13T03:20:00.000Z",
  "manual": false,
  "task": {
    "id": "T12",
    "title": "Fix the login form",
    "state": "waiting",
    "userRequested": true,
    "origin": null
  },
  "title": "Which error message should we show?",
  "description": "Choose the copy for invalid passwords.",
  "descriptionTruncated": false,
  "by": "ai",
  "type": "question",
  "role": "owner"
}
```

## AI の実行（run.state_changed）

タスクの AI の実行が開始されたとき、または成功・失敗・停止で終了したときに実行候補になります。

失敗時に[予備の AI](../projects.md#モデルを選ぶ)へ自動で引き継いだ場合、引き継ぎ前の失敗と引き継いだ実行の開始では実行候補になりません。引き継いだ実行が成功・失敗・停止で終了したときに実行候補になります。

### config の例

責任者の AI の実行が失敗したときに実行する例です。

```ts
export const config = {
  on: { event: 'run.state_changed', where: { to: 'failed', role: 'owner' } },
  limits: { perDay: 10 },
} satisfies Config;
```

### where

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `to` | `TaskRunState` か配列 | 必須 | 変更後の実行状態 |
| `role` | `AiRole` か配列 | どちらも | 責任者かメンバーか |
| `includeAutomated` | `boolean` | `false` | 自動化が作成したタスクの実行も含めるか |

`TaskRunState` の値です。

| 値 | 意味 |
| --- | --- |
| `running` | 開始した |
| `succeeded` | 成功した |
| `failed` | 失敗した |
| `stopped` | 停止された |

`AiRole` は、タスクの責任者なら `owner`、メンバーの AI なら `member` です。

### event

[共通の event 項目](#共通の-event-項目)に加えて、次の項目があります。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `task` | [`EventTask`](#eventtask-の構造) | 実行が発生したタスク |
| `to` | `TaskRunState` | 変更後の実行状態 |
| `title` | `string` | 開始時は依頼のタイトル（なければ依頼本文の1行目）、終了時は AI の最後の返答の1行目。1行目は120字まで |
| `description` | `string` | 開始時は依頼本文、終了時は AI の最後の返答本文 |
| `descriptionTruncated` | `boolean` | `description` を 64 KiB で切り詰めたか |
| `run` | `TaskRun` | 実行の詳細情報 |

終了時に返答が残っていない場合、`title` と `description` は空文字です。

`event.run`（`TaskRun`）の項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | 実行の ID（例 `R1`） |
| `role` | `AiRole` | 責任者かメンバーか |
| `agent` | `string` | AI エージェント名（例 `claude`） |
| `model` | `string \| null` | 起動時に決まったモデル名（例 `opus`）。プロジェクト設定から選ばれた値も入る。モデル名なしで起動した場合は `null` |
| `effort` | `string \| null` | 推論の強さ。未指定なら `null` |
| `reason` | `RunFailureReason \| null` | 失敗理由。実際の失敗では必ず入り、失敗以外は `null` |
| `startedAt` | `string \| null` | 開始時刻。開始しなかった場合は `null` |
| `endedAt` | `string \| null` | 終了時刻。実際の実行では開始イベントは `null`、終了イベントには入る。手動入力では `null` にもできる |

- 予備の AI に引き継いだ場合も、`id` は最初の実行の ID のままです。ほかの項目は、そのイベントが発生した回の値です。
- `model` が `null` の場合、実際に使われたモデル名は `event` からは分かりません。
- `reason` の型は、`where` で `to: 'failed'` に限定しても `null` を含みます。手動入力の `event` では `null` を指定できるためです。

`reason`（`RunFailureReason`）の値です。

| 値 | 意味 |
| --- | --- |
| `exit` | AI の処理が異常終了した |
| `output` | AI の出力を読み取れなかった |
| `timeout` | AI の作業が時間切れになった |
| `launch` | AI を起動できなかった |
| `conversation_busy` | 続けようとした AI との会話が別の実行で使用中だった |
| `attachment_save` | 添付ファイルを保存できなかった |

### event の例

```json
{
  "kind": "run.state_changed",
  "ref": "R41.failed",
  "at": "2026-12-13T02:10:00.000Z",
  "manual": false,
  "task": {
    "id": "T12",
    "title": "Fix the login form",
    "state": "doing",
    "userRequested": true,
    "origin": null
  },
  "to": "failed",
  "title": "",
  "description": "",
  "descriptionTruncated": false,
  "run": {
    "id": "R41",
    "role": "owner",
    "agent": "claude",
    "model": "opus",
    "effort": "medium",
    "reason": "timeout",
    "startedAt": "2026-12-13T01:10:00.000Z",
    "endedAt": "2026-12-13T02:10:00.000Z"
  }
}
```

## 外部呼び出し（signal）

SDK・CLI・HTTP の受信 URL・MCP から外部呼び出しを送信できます。受け付けた呼び出しは上限に従って実行されます。[前の回や間隔を待つ間](README.md#config-の項目)に受け付けた呼び出しは、1回の `event` にまとまります。

呼び出し方法とネットワーク要件は [外部からの実行](external-calls.md) にあります。

### config の例

外部呼び出しを受けたときに実行する例です。

```ts
export const config = {
  on: { event: 'signal' },
  limits: { perDay: 20 },
} satisfies Config;
```

### where

絞り込み条件がないため、`where` は書きません。

### event

[共通の event 項目](#共通の-event-項目)に加えて、次の項目があります。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `count` | `number` | まとまった呼び出しの件数 |
| `firstAt` | `string` | 最初の呼び出しが届いた時刻 |
| `lastAt` | `string` | 最後の呼び出しが届いた時刻 |
| `items` | `SignalItem[]` | 届いた呼び出しの一覧（新しい順に20件まで） |

`items` の各要素（`SignalItem`）の項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `at` | `string` | 届いた時刻 |
| `by` | `SignalSender` | 呼び出し元 |
| `key` | `string \| null` | 重複防止キー。なければ `null` |
| `data` | [`Json`](README.md#json) | `--data` や HTTP 本文の JSON（64 KiB まで） |

`by`（`SignalSender`）の構造です。

| `by.kind` | 意味 | 追加項目 |
| --- | --- | --- |
| `human` | 人の権限で呼ばれた | なし |
| `coordinator` | コーディネーターが呼んだ | なし |
| `webhook` | HTTP の受信 URL で呼ばれた | なし |
| `task` | タスクの AI が呼んだ | `taskId`（タスクの ID） |

AI の実行や会話に紐づかない端末や CI から CLI で新しく送信すると、`by.kind` は `human` になります。

### event の例

```json
{
  "kind": "signal",
  "ref": "550e8400-e29b-41d4-a716-446655440000",
  "at": "2026-12-13T04:00:00.000Z",
  "manual": false,
  "count": 1,
  "firstAt": "2026-12-13T04:00:00.000Z",
  "lastAt": "2026-12-13T04:00:00.000Z",
  "items": [
    {
      "at": "2026-12-13T04:00:00.000Z",
      "by": { "kind": "human" },
      "key": "build-42",
      "data": { "status": "failed" }
    }
  ]
}
```
