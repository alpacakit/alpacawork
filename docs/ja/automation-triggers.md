# トリガーと event

自動化を動かすタイミングを「トリガー」と言います。`config.on` に1つ書きます。トリガーが起きると、その中身が `event` として `trigger` と `run` に渡ります。

## トリガーの一覧

| トリガー | `config.on.event` の値 | `where` で絞れる事 |
| --- | --- | --- |
| [定期実行](#定期実行schedule) | `schedule` | cron の時刻指定 |
| [状態変更](#状態変更taskstate_changed) | `task.state_changed` | 変更前後の状態・依頼元・スキル |
| [指示・質問](#指示質問taskmessage) | `task.message` | 送り主・種類・役割・含む文字 |
| [AI の実行](#ai-の実行runstate_changed) | `run.state_changed` | 変わった後の状態・役割 |
| [外部呼び出し](#外部呼び出しsignal) | `signal` | なし |

自動化が作ったタスクで起きた事では、初めは動きません。動かすときは `where` に `includeAutomated: true` を書きます。

## どの event にもある項目

| 項目 | 型 | 中身 |
| --- | --- | --- |
| `kind` | `string` | トリガーの種類。`config.on.event` と同じ値 |
| `ref` | `string` | 起きた事の ID |
| `at` | `string` | 起きた時刻（ISO 8601、UTC） |
| `manual` | `boolean` | 自動で起きたときは `false`、テストなどは `true` |

`ref` の形はトリガーごとに決まります。状態変更と指示・質問は履歴の ID、AI の実行は `R1.failed` の形です。定期実行は予定時刻、外部呼び出しは UUID です。

## event.task の中身

状態変更、指示・質問、AI の実行の `event` には、`task` があります。

| 項目 | 型 | 中身 |
| --- | --- | --- |
| `id` | `string` | タスクの ID（例 `T12`） |
| `title` | `string` | タスクの題 |
| `state` | `TaskState` | 起きた時のタスクの状態 |
| `userRequested` | `boolean` | あなたが直接頼んだタスクか |
| `origin` | `AutomationOrigin \| null` | 作った自動化。人が作ったタスクは `null` |

`origin` の中身です。

| 項目 | 型 | 中身 |
| --- | --- | --- |
| `automationId` | `string` | 作った自動化の ID（例 `A3`） |
| `name` | `string` | 作った時の自動化の名前 |
| `runNumber` | `number` | 作った回の番号 |

`TaskState` の値と画面の言葉です。

| 値 | 画面の言葉 |
| --- | --- |
| `todo` | 未着手 |
| `doing` | 作業中 |
| `waiting` | 確認待ち・待機中 |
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

| 項目 | 型 | 省略した時 | 中身 |
| --- | --- | --- | --- |
| `cron` | `string` | 省略できない | 5項目の cron 式（分・時・日・月・曜日） |

### event

[どの event にもある項目](#どの-event-にもある項目)のほかに、次の項目があります。

| 項目 | 型 | 中身 |
| --- | --- | --- |
| `scheduledAt` | `string` | 予定されていた時刻（ISO 8601、UTC） |

### event の見本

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

タスクの状態が変わったときに動きます。保留の切り替えだけでは動きません。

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

| 項目 | 型 | 省略した時 | 中身 |
| --- | --- | --- | --- |
| `from` | `TaskState` か配列 | どの状態からでも | 変わる前の状態 |
| `to` | `TaskState` か配列 | 省略できない | 変わった後の状態 |
| `userRequestedOnly` | `boolean` | `false` | あなたが直接頼んだタスクだけにするか |
| `skills` | `string[]` | 絞らない | いずれかのスキルを使ったタスクに絞る |
| `includeAutomated` | `boolean` | `false` | 自動化が作ったタスクや操作も含めるか |

`TaskState` の値は [event.task の中身](#eventtask-の中身) にあります。

### event

[どの event にもある項目](#どの-event-にもある項目)のほかに、次の項目があります。

| 項目 | 型 | 中身 |
| --- | --- | --- |
| `task` | `EventTask` | 状態が変わったタスク。[event.task の中身](#eventtask-の中身) |
| `title` | `string` | 記録の題。無ければタスクの題 |
| `description` | `string` | 記録の本文 |
| `descriptionTruncated` | `boolean` | `description` を 64 KiB で切ったか |
| `from` | `TaskState` | 変わる前の状態 |
| `to` | `TaskState` | 変わった後の状態 |

### event の見本

```json
{
  "kind": "task.state_changed",
  "ref": "L82",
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

| 項目 | 型 | 省略した時 | 中身 |
| --- | --- | --- | --- |
| `by` | `'human' \| 'ai'` | 省略できない | 送り主が人側か AI か |
| `type` | 値か配列 | すべての種類 | メッセージの種類 |
| `role` | 値か配列 | どちらの役割も | 送り主の役割 |
| `contains` | `string` | 絞らない | 題か本文に含む文字（大小文字を区別） |
| `includeAutomated` | `boolean` | `false` | 自動化が作ったタスクや操作も含めるか |

`by: 'human'` のときに使える `type` と `role` です。

| 項目 | 値 | 意味 |
| --- | --- | --- |
| `type` | `answer` | 質問への回答 |
| `type` | `send_back` | 成果の差し戻し |
| `type` | `accept` | 成果の受け入れ |
| `type` | `instruction` | タスクへの指示 |
| `role` | `user` | あなた |
| `role` | `coordinator` | コーディネーター |

`by: 'ai'` のときに使える `type` と `role` です。

| 項目 | 値 | 意味 |
| --- | --- | --- |
| `type` | `report` | 作業の報告 |
| `type` | `question` | 人への質問 |
| `type` | `instruction` | 別の AI への指示 |
| `role` | `owner` | タスクの責任者 |
| `role` | `member` | 手伝うメンバーの AI |

### event

[どの event にもある項目](#どの-event-にもある項目)のほかに、次の項目があります。

| 項目 | 型 | 中身 |
| --- | --- | --- |
| `task` | `EventTask` | メッセージのタスク。[event.task の中身](#eventtask-の中身) |
| `title` | `string` | 記録の題。無ければタスクの題 |
| `description` | `string` | メッセージの本文 |
| `descriptionTruncated` | `boolean` | `description` を 64 KiB で切ったか |
| `by` | `'human' \| 'ai'` | 送り主が人側か AI か |
| `type` | `HumanMessageType \| AiMessageType` | メッセージの種類 |
| `role` | `HumanMessageRole \| AiRole` | 送り主の役割 |

### event の見本

```json
{
  "kind": "task.message",
  "ref": "L85",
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

タスクの AI の実行が始まったとき、または終わったときに動きます。

別の AI へ自動で切り替わって引き継いだ失敗や、引き継いだ実行の始まりでは、動きません。

### config の例

責任者の AI の実行が失敗したときに動きます。

```ts
export const config = {
  on: { event: 'run.state_changed', where: { to: 'failed', role: 'owner' } },
  limits: { perDay: 10 },
} satisfies Config;
```

### where

| 項目 | 型 | 省略した時 | 中身 |
| --- | --- | --- | --- |
| `to` | `RunState` か配列 | 省略できない | 変わった後の実行の状態 |
| `role` | `AiRole` か配列 | どちらも | 責任者かメンバーか |
| `includeAutomated` | `boolean` | `false` | 自動化が作ったタスクの実行も含めるか |

`RunState` の値です。

| 値 | 意味 |
| --- | --- |
| `running` | 始まった |
| `succeeded` | 成功した |
| `failed` | 失敗した |
| `stopped` | 止められた |

`AiRole` は、タスクの責任者なら `owner`、手伝うメンバーの AI なら `member` です。

### event

[どの event にもある項目](#どの-event-にもある項目)のほかに、次の項目があります。

| 項目 | 型 | 中身 |
| --- | --- | --- |
| `task` | `EventTask` | 実行したタスク。[event.task の中身](#eventtask-の中身) |
| `to` | `RunState` | 変わった後の実行の状態 |
| `title` | `string` | 始まりは依頼の題、終わりは返事の1行目 |
| `description` | `string` | 始まりは依頼の本文、終わりは返事の全文 |
| `descriptionTruncated` | `boolean` | `description` を 64 KiB で切ったか |
| `run` | `TaskRun` | 実行の詳しい中身 |

終わりのとき、返事が残っていなければ `title` と `description` は空文字です。

`event.run` の中身です。

| 項目 | 型 | 中身 |
| --- | --- | --- |
| `id` | `string` | 実行の ID（例 `R1`） |
| `role` | `AiRole` | 責任者かメンバーか |
| `agent` | `string` | AI エージェントの名前（例 `claude`） |
| `model` | `string \| null` | 起動時に選んだモデル名。未指定なら `null` |
| `effort` | `string \| null` | 推論の強さ。指定が無いときは `null` |
| `reason` | `RunFailureReason \| null` | 失敗なら必ず入る理由。それ以外は `null` |
| `startedAt` | `string \| null` | 始まった時刻。始まらなかったときは `null` |
| `endedAt` | `string \| null` | 終わった時刻。実行中は `null` |

`reason` の値です。

| 値 | 意味 |
| --- | --- |
| `exit` | AI の処理が異常終了した |
| `output` | AI の出力を読み取れなかった |
| `timeout` | AI の作業が時間切れになった |
| `launch` | AI を起動できなかった |
| `conversation_busy` | AI の同じ会話が別の作業に使われていた |
| `attachment_save` | 添付ファイルを保存できなかった |

### event の見本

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

CLI または HTTP の受信 URL から呼ばれたときに動きます。実行を待つ間に届いた呼び出しは、1回の `event` にまとまります。

CLI から呼ぶ例です。再送時の重複を防ぐには `--key` に同じ値を渡します。

```sh
alpacawork automation signal --automation A1 --key build-42 --data '{"status":"failed"}'
```

HTTP で呼ぶための受信 URL は、自動化の「概要」タブで作れます。

### config の例

外部呼び出しを受けたら動きます。

```ts
export const config = {
  on: { event: 'signal' },
  limits: { perDay: 20 },
} satisfies Config;
```

### where

絞り込む項目はありません。`where` は書かないでください。

### event

[どの event にもある項目](#どの-event-にもある項目)のほかに、次の項目があります。

| 項目 | 型 | 中身 |
| --- | --- | --- |
| `count` | `number` | この回にまとまった呼び出しの件数 |
| `firstAt` | `string` | 最初の呼び出しが届いた時刻（UTC） |
| `lastAt` | `string` | 最後の呼び出しが届いた時刻（UTC） |
| `items` | `SignalItem[]` | 届いた呼び出しの一覧（新しい順に20件まで） |

`items` の各要素（`SignalItem`）の中身です。

| 項目 | 型 | 中身 |
| --- | --- | --- |
| `at` | `string` | 届いた時刻（ISO 8601、UTC） |
| `by` | `SignalSender` | 呼び出した相手 |
| `key` | `string \| null` | `--key` の値。無ければ `null` |
| `data` | `Json` | `--data` や HTTP 本文の JSON（64 KiB まで） |

`by`（`SignalSender`）の形です。

| `by.kind` | 意味 | 追加の項目 |
| --- | --- | --- |
| `human` | あなたが CLI で呼んだ | なし |
| `coordinator` | コーディネーターが呼んだ | なし |
| `webhook` | HTTP の受信 URL で呼ばれた | なし |
| `task` | タスクの AI が呼んだ | `taskId`（タスクの ID） |

### event の見本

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
