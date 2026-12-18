# トリガーと event

自動化を実行するきっかけ（トリガー）の全 5 種類について、`config.on.where` で指定できる絞り込み条件と、`condition`・`run` に渡る `event` の全項目のリファレンスです。

## トリガー一覧

| トリガー | `config.on.event` | `where` で指定できる条件 |
| --- | --- | --- |
| [定期実行](#定期実行schedule) | `schedule` | cron 式（`cron`） |
| [状態変更](#状態変更taskstate_changed) | `task.state_changed` | 変更前後の状態・直接依頼か・使ったスキル・自動化起点を含めるか |
| [指示・質問](#指示質問taskmessage) | `task.message` | 送り主・種類・役割・含む文字列・自動化起点を含めるか |
| [AI の実行](#ai-の実行runstate_changed) | `run.state_changed` | 変更後の状態・役割・自動化起点を含めるか |
| [外部呼び出し](#外部呼び出しsignal) | `signal` | なし |

- プロジェクトの範囲: プロジェクトに属する自動化（画面でそのプロジェクトに作成、または CLI で `--under <projectId>` を指定）は、そのプロジェクトのイベントだけで動きます。`where` にプロジェクト ID を書く必要はありません。全プロジェクト向けの自動化（`--under` なし）は全プロジェクトのイベントが対象になります。
- 子タスクの扱い: タスクに関するトリガー（`task.state_changed`・`task.message`・`run.state_changed`）は、責任者が作成した子タスクでも発生します。`task.state_changed` であなたが直接依頼したタスクだけに絞る場合は `where.userRequestedOnly: true` を使います。
- 自動化起点の除外: タスクに関するトリガーでは、既定（`where.includeAutomated: false`）で自動化が作成したタスクに関するイベントが対象外になります（`task.state_changed` では自動化自身が起こした状態変更も対象外です）。これらを含めるには `where.includeAutomated: true` を指定します（この場合 `limits.tasksPerRun` は `0` のみ許可されます）。
- `where` の配列指定の共通規則: 状態・役割・メッセージ種別・`skills` を配列で渡す場合、空配列と重複した値は指定できません。

## 共通の型

### 共通の event 項目

すべてのトリガーの `event` に共通して含まれる項目です。時刻の項目はすべて ISO 8601（UTC）文字列です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `kind` | `AutomationEventKind` | トリガーの種類（`'schedule' \| 'task.state_changed' \| 'task.message' \| 'run.state_changed' \| 'signal'`。`config.on.event` と同じ値） |
| `ref` | `string` | イベントを指す ID。プレビューでの対象指定に使う |
| `at` | `string` | 発生時刻（ISO 8601、UTC） |
| `manual` | `boolean` | 自動発生は `false`、テスト・手動実行・候補を選ぶプレビューは `true` |

### `EventTask`（`event.task`）

`task.state_changed`・`task.message`・`run.state_changed` の `event.task` の構造です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | タスク ID（例 `'T12'`） |
| `title` | `string` | タスクの現在のタイトル |
| `state` | [`TaskBaseState`](#taskbasestate) | 発生時のタスクの状態（履歴から当時の状態を取れない場合は現在の状態） |
| `userRequested` | `boolean` | あなたが直接依頼したタスクか（`awaitReview: true` で作成したタスクも `true`） |
| `origin` | `AutomationOrigin \| null` | 作成した自動化。自動化以外なら `null` |

`AutomationOrigin` の項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `automationId` | `string` | 作成した自動化の ID（例 `'A3'`） |
| `name` | `string` | 作成時の自動化の名前 |
| `runNumber` | `number` | 作成した回の番号 |

### `TaskBaseState`

| 値 | 画面の表示名 |
| --- | --- |
| `todo` | 未着手 |
| `doing` | 作業中 |
| `waiting` | 確認待ち |
| `error` | エラー |
| `done` | 完了 |
| `stopped` | 中止 |

---

## 定期実行（`schedule`）

指定した曜日・時刻になると実行候補になります。時刻は `config.timezone` を基準に計算します。

```ts
export const config = {
  on: { event: 'schedule', where: { cron: '0 9 * * 1-5' } },
  timezone: 'Asia/Tokyo',
  limits: { perDay: 1 },
} satisfies Config;
```

### `where`

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `cron` | `string` | 必須 | 5 項目の cron 式（分・時・日・月・曜日。最大 160 文字、空白のみ不可） |

### `event`

[共通の event 項目](#共通の-event-項目)に加えて、次の項目があります。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `scheduledAt` | `string` | 予定されていた時刻（ISO 8601、UTC） |

```json
{
  "kind": "schedule",
  "ref": "2026-12-14T00:00:00.000Z",
  "at": "2026-12-14T00:00:00.000Z",
  "manual": false,
  "scheduledAt": "2026-12-14T00:00:00.000Z"
}
```

---

## 状態変更（`task.state_changed`）

タスクの状態が変わると実行候補になります（子タスクを含む）。保留の切り替えだけでは発生しません。

```ts
export const config = {
  on: {
    event: 'task.state_changed',
    where: { to: 'done', userRequestedOnly: true },
  },
  limits: { perDay: 20 },
} satisfies Config;
```

### `where`

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `from` | [`TaskBaseState`](#taskbasestate) \| `TaskBaseState[]` | すべての状態 | 変更前の状態（`to` との組み合わせ全体に起こり得る遷移が 1 つでもあれば保存できる。例: `from: ['todo', 'doing']`・`to: 'doing'` は可。起こり得る遷移が 1 つもない組み合わせは登録・保存時に `invalid_input` で拒否される） |
| `to` | [`TaskBaseState`](#taskbasestate) \| `TaskBaseState[]` | 必須 | 変更後の状態 |
| `userRequestedOnly` | `boolean` | `false` | あなたが直接依頼したタスクのみに限定するか |
| `skills` | `string[]` | 絞らない | いずれかのスキルを使ったタスクに限定する（空配列・重複不可。各名前は 1〜160 文字で、英数字と `_ . : / @ + -`・半角スペースのみ） |
| `includeAutomated` | `boolean` | `false` | 自動化が作成したタスクや自動化による状態変更も含めるか |

- `skills` を指定した場合は、AI が使ったスキルを発生から 60 秒以内に集計できた場合のみ実行候補になります。

### `event`

[共通の event 項目](#共通の-event-項目)に加えて、次の項目があります。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `task` | [`EventTask`](#eventtaskeventtask) | 状態が変わったタスク |
| `title` | `string` | 状態を変更した報告や操作のタイトル。なければタスクのタイトル |
| `description` | `string` | 状態を変更した操作の本文（確認待ちを受け入れて `done` にした場合は受け入れ時のコメントで、未入力なら空文字 `""`。責任者の最後の報告を読むときは `aw.tasks.get` の `task.report` を使う） |
| `descriptionTruncated` | `boolean` | `description` を 64 KiB で切り詰めたか |
| `from` | [`TaskBaseState`](#taskbasestate) | 変更前の状態 |
| `to` | [`TaskBaseState`](#taskbasestate) | 変更後の状態 |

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

---

## 指示・質問（`task.message`）

タスクに人や AI からメッセージが届くと実行候補になります。通常のコメントや管理上の状態変更は対象外で、AI の `report` にも含まれません。

```ts
export const config = {
  on: { event: 'task.message', where: { by: 'ai', type: 'question' } },
  limits: { perDay: 20 },
} satisfies Config;
```

### `where`

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `by` | `'human' \| 'ai'` | 必須 | `human` はあなたとコーディネーター、`ai` はタスクの AI |
| `type` | 値 \| 配列 | すべての種類 | メッセージの種類（下表） |
| `role` | 値 \| 配列 | どちらも | 送り主の役割（下表） |
| `contains` | `string` | 絞らない | タイトルか切り詰め前の本文に含む文字列（大文字・小文字を区別、最大 500 文字、空白のみ不可） |
| `includeAutomated` | `boolean` | `false` | 自動化が作成したタスク上で人や AI が起こした対象メッセージも含めるか |

`by: 'human'` のときの `type`（`HumanMessageType`）と `role`（`HumanMessageRole`）です。

| 項目 | 値 | 意味 |
| --- | --- | --- |
| `type` | `answer` | 質問への回答 |
| `type` | `send_back` | 成果の差し戻し |
| `type` | `accept` | 成果の受け入れ |
| `type` | `instruction` | タスクへの指示 |
| `role` | `user` | あなた |
| `role` | `coordinator` | コーディネーター |

`by: 'ai'` のときの `type`（`AiMessageType`）と `role`（`AiRole`）です。

| 項目 | 値 | 意味 |
| --- | --- | --- |
| `type` | `report` | 作業の報告 |
| `type` | `question` | 質問 |
| `type` | `instruction` | 別の AI への指示 |
| `role` | `owner` | タスクの責任者 |
| `role` | `member` | 作業者の AI |

### `event`

[共通の event 項目](#共通の-event-項目)に加えて、次の項目があります。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `task` | [`EventTask`](#eventtaskeventtask) | メッセージのタスク |
| `title` | `string` | メッセージのタイトル。なければタスクのタイトル |
| `description` | `string` | メッセージの本文（`type: 'question'` では選択肢も含む） |
| `descriptionTruncated` | `boolean` | `description` を 64 KiB で切り詰めたか |
| `by` | `'human' \| 'ai'` | `human` はあなたとコーディネーター、`ai` はタスクの AI（`by` によって `type` と `role` の型が決まる） |
| `type` | `by: 'human'` は `HumanMessageType`、`by: 'ai'` は `AiMessageType` | メッセージの種類 |
| `role` | `by: 'human'` は `HumanMessageRole`、`by: 'ai'` は `AiRole` | 送り主の役割 |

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

---

## AI の実行（`run.state_changed`）

タスクの AI の実行が開始されたとき、または成功・失敗・停止で終了したときに実行候補になります。確認待ち（`needs_review`）で終わったときは発生しません。

失敗時に[予備の AI](../../projects.md#モデルを選ぶ)へ自動で引き継いだ場合、引き継ぎ前の失敗と引き継いだ実行の開始では発生せず、引き継いだ実行が成功・失敗・停止で終わったときに発生します（確認待ちで終わったときは発生しません）。

```ts
export const config = {
  on: { event: 'run.state_changed', where: { to: 'failed', role: 'owner' } },
  limits: { perDay: 10 },
} satisfies Config;
```

### `where`

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `to` | `TaskRunState \| TaskRunState[]` | 必須 | 変更後の実行状態（下表） |
| `role` | `AiRole \| AiRole[]` | どちらも | 責任者（`owner`）か作業者（`member`）か |
| `includeAutomated` | `boolean` | `false` | 自動化が作成したタスクの実行も含めるか |

`TaskRunState` の値です。

| 値 | 意味 |
| --- | --- |
| `running` | 開始した |
| `succeeded` | 成功した |
| `failed` | 失敗した |
| `stopped` | 停止された |

### `event`

[共通の event 項目](#共通の-event-項目)に加えて、次の項目があります。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `task` | [`EventTask`](#eventtaskeventtask) | 実行が発生したタスク |
| `to` | `TaskRunState` | 変更後の実行状態 |
| `title` | `string` | 開始時は依頼のタイトル（なければ空白を除いた依頼本文の 1 行目を 120 文字まで）、終了時は AI の最後の返答の 1 行目（120 文字まで）。返答がなければ空文字 |
| `description` | `string` | 開始時は依頼本文、終了時は AI の最後の返答本文。返答がなければ空文字 |
| `descriptionTruncated` | `boolean` | `description` を 64 KiB で切り詰めたか |
| `run` | `TaskRun` | 実行の詳細情報（下表） |

`event.run`（`TaskRun`）の項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | 実行の ID（例 `'R1'`）。予備の AI へ引き継いだ場合も最初の ID のまま |
| `role` | `'owner' \| 'member'` | 責任者か作業者か |
| `agent` | `string` | AI エージェント名（例 `'claude'`） |
| `model` | `string \| null` | 起動時に決まったモデル名（例 `'opus'`）。モデル名なしで起動した場合は `null` |
| `effort` | `string \| null` | 推論の強さ。未指定なら `null` |
| `reason` | `RunFailureReason \| null` | 失敗理由。実際の失敗では必ず入り、失敗以外は `null`（手動入力で `null` もあり得るため型は常に `null` を含む） |
| `startedAt` | `string \| null` | 開始時刻。開始しなかった場合は `null` |
| `endedAt` | `string \| null` | 終了時刻。開始イベントでは `null` |

`RunFailureReason` の値です。

| 値 | 意味 |
| --- | --- |
| `exit` | AI の処理が異常終了した |
| `output` | AI の出力を読み取れなかった |
| `timeout` | AI の作業が時間切れになった |
| `launch` | AI を起動できなかった |
| `conversation_busy` | 続けようとした AI との会話が別の実行で使用中だった |
| `attachment_save` | 添付ファイルを保存できなかった |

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

---

## 外部呼び出し（`signal`）

SDK・CLI・HTTP 受信 URL・MCP から外部呼び出しを送信すると実行候補になります。[前の回や間隔を待つ間](program.md#configlimits)に受け付けた呼び出しは 1 回の `event` にまとまります。呼び出し方法は [外部からの実行](../guides/external-calls.md) にあります。

```ts
export const config = {
  on: { event: 'signal' },
  limits: { perDay: 20 },
} satisfies Config;
```

### `where`

絞り込み条件がないため、`where` は書きません。

### `event`（`SignalEvent`）

[共通の event 項目](#共通の-event-項目)に加えて、次の項目があります。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `count` | `number` | まとまった呼び出しの総件数（正の整数） |
| `firstAt` | `string` | 最初の呼び出しが届いた時刻 |
| `lastAt` | `string` | 最後の呼び出しが届いた時刻 |
| `items` | `SignalItem[]` | 届いた呼び出しの一覧（新しい順に 20 件まで） |

`SignalItem` の項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `at` | `string` | 届いた時刻 |
| `by` | `SignalSender` | 呼び出し元（下表） |
| `key` | `string \| null` | 重複防止キー。なければ `null` |
| `data` | [`Json`](program.md#json) | 渡された JSON（外部からの受付時は 64 KiB・入れ子 8 段まで。CLI の `--event-file` や画面から手動で渡すイベントの `items[].data` は 64 KiB・入れ子 64 段まで） |

`SignalSender`（`by`）の構造です。

| `by.kind` | 意味 | 追加項目 |
| --- | --- | --- |
| `human` | 人の権限（通常の端末や CI の CLI など）で呼ばれた | なし |
| `coordinator` | コーディネーターが呼んだ | なし |
| `webhook` | HTTP の受信 URL で呼ばれた | なし |
| `task` | タスクの AI が呼んだ | `taskId: string`（タスクの ID） |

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

---

## `--event-file` と画面の手動入力の形式

CLI の `--event-file`（`preview`・`try`・`run now`）と、画面のテスト実行にある「JSON を手動入力」では、入力する JSON の形が異なります。

| 入力元 | 書く JSON の形 | 補足 |
| --- | --- | --- |
| CLI の `--event-file` | 各トリガーの `event` 節にある JSON 例と同じオブジェクト（`manual` のみ省略可） | `kind` は `config.on.event` と一致させる。`ref` は任意の識別文字列（1〜256 文字、例 `'manual-1'`）、`at` は ISO 8601（UTC）。受け取るイベントでは `manual` は必須だが、`--event-file` では省略でき、省略しても指定しても読み込み時に `true` が入る（候補を選ぶプレビューでも `manual: true` になる）。タスクのイベントでは `task.id` に実在するタスク ID（プロジェクトに属する自動化なら同プロジェクトのタスク）が必要で、`task.title` などの他項目は型に合えばテスト用の値でよい |
| 画面の「JSON を手動入力」 | 画面があらかじめ補う項目を除いたデータ | `kind`・`ref`・`at`・`manual` は画面が自動で補う。定期実行（`schedule`）は現在時刻で直接テストするため手動入力はなく、初期ひな形を書き換えられるのは `signal` とタスクに関するトリガーのみ（`signal` では渡す `data` そのもの、タスクのトリガーでは実在する `task.id` などを書き換える） |
