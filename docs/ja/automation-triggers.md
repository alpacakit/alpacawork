# トリガーと event

自動化を動かすきっかけの種類を「トリガー」と呼び、`config.on` に1つ書きます。トリガーが起きると、その内容が `event` として `trigger` と `run` の関数に渡ります。

## トリガーの一覧

トリガーは次の5種類です。

| トリガー | `config.on.event` の値 | `where` で絞れること |
| --- | --- | --- |
| [定期実行](#定期実行schedule) | `schedule` | cron の時刻指定 |
| [状態変更](#状態変更taskstate_changed) | `task.state_changed` | 変更前後の状態・直接依頼か・使用スキル |
| [指示・質問](#指示質問taskmessage) | `task.message` | 送り主・種類・役割・含む文字 |
| [AI の実行](#ai-の実行runstate_changed) | `run.state_changed` | 変わった後の状態・役割 |
| [外部呼び出し](#外部呼び出しsignal) | `signal` | なし |

自動化が作ったタスクでは、既定では動きません。状態変更は、自動化が状態を変えたときも動きません。含めるには `where` に `includeAutomated: true` を書きます。

## どの event にもある項目

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `kind` | `string` | トリガーの種類。`config.on.event` と同じ値 |
| `ref` | `string` | イベントを指す ID。プレビューで対象を選ぶときに使う |
| `at` | `string` | 起きた時刻 |
| `manual` | `boolean` | 自動で起きたときは `false`、テストなどは `true` |

時刻の項目はすべて ISO 8601（UTC）の文字列です。

## event.task の中身

状態変更、指示・質問、AI の実行の `event` には、`task`（`EventTask`）があります。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | タスクの ID（例 `T12`） |
| `title` | `string` | タスクの今の題 |
| `state` | [`TaskState`](#taskstate) | 起きたときのタスクの状態 |
| `userRequested` | `boolean` | あなたが直接頼んだタスクか |
| `origin` | `AutomationOrigin \| null` | 作った自動化。自動化以外なら `null` |

`origin`（`AutomationOrigin`）の項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `automationId` | `string` | 作った自動化の ID（例 `A3`） |
| `name` | `string` | 作ったときの自動化の名前 |
| `runNumber` | `number` | 作った回の番号 |

### TaskState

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

決めた時刻になったときに動きます。時刻は `config.timezone` で数えます。

### config の例

平日の朝9時に動きます。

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

[どの event にもある項目](#どの-event-にもある項目)のほかに、次の項目があります。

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

タスクの状態が変わったときに動きます。タスクを後回しにする印（「保留」）の切り替えだけでは動きません。

### config の例

あなたが頼んだタスクが完了したときに動きます。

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
| `from` | [`TaskState`](#taskstate) か配列 | どの状態からでも | 変わる前の状態 |
| `to` | [`TaskState`](#taskstate) か配列 | 必須 | 変わった後の状態 |
| `userRequestedOnly` | `boolean` | `false` | あなたが直接頼んだタスクだけにするか |
| `skills` | `string[]` | 絞らない | いずれかのスキルを使ったタスクに絞る |
| `includeAutomated` | `boolean` | `false` | 自動化が作ったタスクや、自動化が状態を変えた場合も含めるか |

`skills` で絞ったときは、AI が使ったスキルを発生から60秒以内に集計できた場合だけ動きます。

### event

[どの event にもある項目](#どの-event-にもある項目)のほかに、次の項目があります。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `task` | [`EventTask`](#eventtask-の中身) | 状態が変わったタスク |
| `title` | `string` | 状態を変えた報告や操作の題。無ければタスクの題 |
| `description` | `string` | その本文 |
| `descriptionTruncated` | `boolean` | `description` を 64 KiB で切ったか |
| `from` | [`TaskState`](#taskstate) | 変わる前の状態 |
| `to` | [`TaskState`](#taskstate) | 変わった後の状態 |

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

タスクに人や AI からメッセージが届いたときに動きます。ふつうのコメントでは動きません。

### config の例

AI から質問が届いたときに動きます。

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
| `contains` | `string` | 絞らない | 題か本文に含む文字（大小文字を区別） |
| `includeAutomated` | `boolean` | `false` | 自動化が作ったタスクのメッセージも含めるか |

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
| `role` | `member` | 手伝うメンバーの AI |

### event

[どの event にもある項目](#どの-event-にもある項目)のほかに、次の項目があります。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `task` | [`EventTask`](#eventtask-の中身) | メッセージのタスク |
| `title` | `string` | メッセージの題。無ければタスクの題 |
| `description` | `string` | メッセージの本文 |
| `descriptionTruncated` | `boolean` | `description` を 64 KiB で切ったか |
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

タスクの AI の実行が始まったとき、または成功・失敗・停止で終わったときに動きます。

失敗したときに代わりに動く[予備の AI](projects.md#モデルを選ぶ)へ自動で引き継いだときは、引き継ぐ前の失敗と、引き継いだ実行の開始では動きません。引き継いだ実行が成功・失敗・停止で終わったときは動きます。

### config の例

責任者の AI の実行が失敗したときに動きます。

```ts
export const config = {
  on: { event: 'run.state_changed', where: { to: 'failed', role: 'owner' } },
  limits: { perDay: 10 },
} satisfies Config;
```

### where

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `to` | `RunState` か配列 | 必須 | 変わった後の実行の状態 |
| `role` | `AiRole` か配列 | どちらも | 責任者かメンバーか |
| `includeAutomated` | `boolean` | `false` | 自動化が作ったタスクの実行も含めるか |

`RunState` の値です。

| 値 | 意味 |
| --- | --- |
| `running` | 開始した |
| `succeeded` | 成功した |
| `failed` | 失敗した |
| `stopped` | 止められた |

`AiRole` は、タスクの責任者なら `owner`、手伝うメンバーの AI なら `member` です。

### event

[どの event にもある項目](#どの-event-にもある項目)のほかに、次の項目があります。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `task` | [`EventTask`](#eventtask-の中身) | 実行が起きたタスク |
| `to` | `RunState` | 変わった後の実行の状態 |
| `title` | `string` | 開始時は依頼の題（題がなければ依頼の本文の1行目）、終了時は AI の最後の返事の1行目。1行目は120字まで |
| `description` | `string` | 開始時は依頼の本文、終了時は AI の最後の返事の本文 |
| `descriptionTruncated` | `boolean` | `description` を 64 KiB で切ったか |
| `run` | `TaskRun` | 実行の詳しい内容 |

終了時に返事が残っていなければ、`title` と `description` は空文字です。

`event.run`（`TaskRun`）の項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | 実行の ID（例 `R1`） |
| `role` | `AiRole` | 責任者かメンバーか |
| `agent` | `string` | AI エージェントの名前（例 `claude`） |
| `model` | `string \| null` | 起動時に決まったモデル名（例 `opus`）。プロジェクトの設定から選ばれた値も入る。モデル名なしで起動したときは `null` |
| `effort` | `string \| null` | 推論の強さ。未指定なら `null` |
| `reason` | `RunFailureReason \| null` | 失敗の理由。実際の失敗では必ず入り、失敗以外は `null` |
| `startedAt` | `string \| null` | 開始時刻。始まらなかったときは `null` |
| `endedAt` | `string \| null` | 終了時刻。実際の実行では、開始のイベントは `null`、終了のイベントには入る。手動入力では `null` にもできる |

- 予備の AI に引き継いだときも、`id` は最初の実行の ID のままです。ほかの項目は、そのイベントが起きた回の値です。
- `model` が `null` のとき、実際に使われたモデル名は `event` からは分かりません。
- `reason` の型は、`where` で `to: 'failed'` に絞っても `null` を含みます。手動入力の `event` では `null` にもできるためです。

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

CLI または HTTP の受信 URL から呼ばれたときに動きます。[前の回や間隔を待つ間](automations.md#config-の項目)に受け付けた呼び出しは、1回の `event` にまとまります。

CLI から呼ぶ例です。再送時の重複を防ぐには `--key` に同じ値を渡します。

```sh
alpacawork automation signal --automation A1 --key build-42 --data '{"status":"failed"}'
```

受信 URL は、この自動化を HTTP で呼び出す専用の URL です。「概要」タブで作り、有効にした後に `Content-Type: application/json` で POST します。VPN の中からだけ届きます。

### config の例

外部呼び出しを受けたら動きます。

```ts
export const config = {
  on: { event: 'signal' },
  limits: { perDay: 20 },
} satisfies Config;
```

### where

絞り込む項目が無いため、`where` は書きません。

### event

[どの event にもある項目](#どの-event-にもある項目)のほかに、次の項目があります。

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
| `by` | `SignalSender` | 呼び出した相手 |
| `key` | `string \| null` | 重複防止キー。無ければ `null` |
| `data` | [`Json`](automations.md#json) | `--data` や HTTP 本文の JSON（64 KiB まで） |

`by`（`SignalSender`）の形です。

| `by.kind` | 意味 | 追加の項目 |
| --- | --- | --- |
| `human` | あなたが CLI で呼んだ | なし |
| `coordinator` | コーディネーターが呼んだ | なし |
| `webhook` | HTTP の受信 URL で呼ばれた | なし |
| `task` | タスクの AI が呼んだ | `taskId`（タスクの ID） |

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
