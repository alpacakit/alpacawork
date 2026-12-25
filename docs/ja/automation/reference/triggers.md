# トリガーと event

自動化を実行するきっかけ（トリガー）の全 6 種類について、`config.on.where` で指定できる絞り込み条件と、`condition`・`run` に渡る `event` の全項目のリファレンスです。

## トリガー一覧

| トリガー | `config.on.event` | `where` で指定できる条件 |
| --- | --- | --- |
| [定期実行](#定期実行schedule) | `schedule` | cron 式（`cron`） |
| [状態変更](#状態変更taskstate_changed) | `task.state_changed` | 変更前後の状態・直接依頼か・使ったスキル・自動化起点を含めるか |
| [指示・質問](#指示質問taskmessage) | `task.message` | 送り主・種類・役割・含む文字列・質問の宛先・自動化起点を含めるか |
| [タスクの変化](#タスクの変化taskchanged) | `task.changed` | 変化の種類・自動化起点を含めるか |
| [AI の実行](#ai-の実行runstate_changed) | `run.state_changed` | 変更後の状態・役割・自動化起点を含めるか |
| [外部呼び出し](#外部呼び出しsignal) | `signal` | なし |

- プロジェクトの範囲: プロジェクトに属する自動化（画面でそのプロジェクトに作成、または CLI で `--under <projectId>` を指定）は、そのプロジェクトのイベントだけで動きます。`where` にプロジェクト ID を書く必要はありません。全プロジェクト向けの自動化（`--under` なし）は全プロジェクトのイベントが対象になります。
- 子タスクの扱い: タスクに関するトリガー（`task.state_changed`・`task.message`・`task.changed`・`run.state_changed`）は、責任者が作成した子タスクでも発生します。`task.state_changed` であなたが直接依頼したタスクだけに絞る場合は `where.userRequestedOnly: true` を使います。ほかのトリガーでは `condition` で `event.task.userRequested` を確かめます。
- 自動化起点の除外: タスクに関するトリガーでは、既定（`where.includeAutomated: false`）で自動化が作成したタスクに関するイベントが対象外になります（`task.state_changed` と `task.changed` では、自動化自身が起こした変化も対象外です）。これらを含めるには `where.includeAutomated: true` を指定します（この場合 `limits.tasksPerRun` は `0` のみ許可されます）。
- `where` の配列指定の共通規則: 状態・役割・メッセージ種別・`skills` を配列で渡す場合、空配列と重複した値は指定できません。

## 動かしたい場面から選ぶ

タスクが作られてから片付くまでの場面と、`config.on` に書く内容です。どの行も子タスクで起きた分を含みます。あなたが直接依頼したタスクだけで動かすには、`condition` で `event.task.userRequested` を確かめます。

| 動かしたい場面 | `event` | `where` |
| --- | --- | --- |
| タスクが作成されたとき | `task.changed` | `{ type: 'created' }` |
| 最初に作業が始まったとき（1 回だけ） | `task.state_changed` | `{ from: 'todo', to: 'doing' }` |
| AI のターンが始まるたび | `run.state_changed` | `{ to: 'running', role: 'owner' }` |
| AI のターンが終わるたび | `run.state_changed` | `{ to: ['succeeded', 'failed', 'stopped'], role: 'owner' }` |
| AI があなたに質問したとき | `task.message` | `{ by: 'ai', type: 'question', askedTo: 'user' }` |
| 子タスクの AI が親タスクの AI に質問したとき | `task.message` | `{ by: 'ai', type: 'question', askedTo: 'task' }` |
| あなた（またはコーディネーター）が質問に回答したとき | `task.message` | `{ by: 'human', type: 'answer' }` |
| 親タスクの AI が質問に回答したとき | `task.message` | `{ by: 'ai', type: 'answer' }` |
| 質問が回答なしで終わったとき | `task.changed` | `{ type: 'question_closed' }` |
| AI が作業を報告したとき | `task.message` | `{ by: 'ai', type: 'report' }` |
| 確認待ちになったとき（質問でも成果の確認でも） | `task.state_changed` | `{ to: 'waiting' }` |
| 確認待ちの成果を差し戻したとき・受け入れたとき | `task.message` | `{ by: 'human', type: 'send_back' }`・`{ by: 'human', type: 'accept' }` |
| 保留にしたとき・解除したとき | `task.changed` | `{ type: 'held' }`・`{ type: 'released' }` |
| エラーになったとき | `task.state_changed` | `{ to: 'error' }` |
| 完了・中止になるたび | `task.state_changed` | `{ to: ['done', 'stopped'] }` |
| タスクが片付いた最後（アーカイブされたとき） | `task.changed` | `{ type: 'archived' }` |

- 完了や中止は 1 回とは限りません。追加の指示を送るとタスクは作業中に戻り、終わるたびに動きます。最後の後始末は `archived` で受けます。アーカイブしないタスクでは動きません。
- 復元したタスクを再びアーカイブすると、`archived` でもう一度動きます。1 つのタスクで必ず 1 回だけにするには、済んだタスクの ID を[記憶フォルダ](context.md#記憶フォルダfolder)に書き、次からは `run` の初めに読んで飛ばします。
- アーカイブで動くのは、そのタスク自身をアーカイブしたときです。プロジェクトをアーカイブしても、中のタスクごとには動きません。子タスクが残っているタスクは、子タスクを削除するまでアーカイブできません。

## 共通の型

### 共通の event 項目

すべてのトリガーの `event` に共通して含まれる項目です。時刻の項目はすべて ISO 8601（UTC）文字列です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `kind` | `AutomationEventKind` | トリガーの種類（`'schedule' \| 'task.state_changed' \| 'task.message' \| 'task.changed' \| 'run.state_changed' \| 'signal'`。`config.on.event` と同じ値） |
| `ref` | `string` | イベントを指す ID。プレビューでの対象指定に使う |
| `at` | `string` | 発生時刻（ISO 8601、UTC） |
| `manual` | `boolean` | 自動発生は `false`、テスト・手動実行・候補を選ぶプレビューは `true` |

### `EventTask`（`event.task`）

`task.state_changed`・`task.message`・`task.changed`・`run.state_changed` の `event.task` の構造です。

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

タスクの状態が変わると実行候補になります（子タスクを含む）。保留の切り替えだけでは発生しません（[タスクの変化](#タスクの変化taskchanged)で受け取れます）。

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
| `askedTo` | `'user' \| 'task'` | 絞らない | 質問とその回答を宛先で絞る。`user` はあなたあて、`task` は親タスクの AI あて（`event.question.askedTo` の値とは異なる）。指定すると質問と回答以外のメッセージでは動かない |
| `includeAutomated` | `boolean` | `false` | 自動化が作成したタスク上で人や AI が起こした対象メッセージも含めるか |

`by: 'human'` のときの `type`（`HumanMessageType`）と `role`（`HumanMessageRole`）です。

| 項目 | 値 | 意味 |
| --- | --- | --- |
| `type` | `answer` | 質問への回答（成果を受け入れるかを尋ねる質問への回答も含む） |
| `type` | `send_back` | 完了の報告を受けて確認待ちになった成果の差し戻し |
| `type` | `accept` | 完了の報告を受けて確認待ちになった成果の受け入れ |
| `type` | `instruction` | タスクへの指示 |
| `role` | `user` | あなた |
| `role` | `coordinator` | コーディネーター |

`by: 'ai'` のときの `type`（`AiMessageType`）と `role`（`AiRole`）です。

| 項目 | 値 | 意味 |
| --- | --- | --- |
| `type` | `report` | 作業の報告 |
| `type` | `question` | 質問 |
| `type` | `answer` | 子タスクの AI からの質問への回答 |
| `type` | `instruction` | 別の AI への指示 |
| `role` | `owner` | タスクの責任者 |
| `role` | `member` | 作業者の AI |

### `event`

[共通の event 項目](#共通の-event-項目)に加えて、次の項目があります。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `task` | [`EventTask`](#eventtaskeventtask) | メッセージのタスク |
| `title` | `string` | メッセージのタイトル。なければタスクのタイトル |
| `description` | `string` | メッセージの本文（`type: 'question'` では選択肢も含む。`type: 'answer'` の形は [`EventQuestion`](#eventquestioneventquestion) の節の最後にある） |
| `descriptionTruncated` | `boolean` | `description` を 64 KiB で切り詰めたか |
| `question` | [`EventQuestion`](#eventquestioneventquestion) | 質問の設問・選択肢と回答。`type` が `question` か `answer` のときだけある |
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
  "description": "The sign-in form needs one message.\n\n### 1 Choose the copy for invalid passwords.\n#### Short\n#### Detailed\nSays how to reset it\nRecommended: Fewer support requests\n\nQuestion kind: choose",
  "descriptionTruncated": false,
  "by": "ai",
  "type": "question",
  "role": "owner",
  "question": {
    "id": "7b1f0c52-3f0e-4a57-9a53-0c1d5f7e2a10",
    "title": "Which error message should we show?",
    "askedTo": null,
    "state": "open",
    "items": [
      {
        "kind": "choose",
        "text": "Choose the copy for invalid passwords.",
        "note": null,
        "choices": [
          { "name": "Short", "description": null, "recommended": null },
          { "name": "Detailed", "description": "Says how to reset it", "recommended": "Fewer support requests" }
        ],
        "stop": null,
        "answer": null
      }
    ]
  }
}
```

### `EventQuestion`（`event.question`）

質問したとき・回答したとき・回答なしで終わったときの `event.question` の構造です。同じ質問なら `id` はどのイベントでも同じです。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | 質問の ID（`aw.tasks.get` の `task.question.id` と同じ） |
| `title` | `string` | 質問のタイトル |
| `askedTo` | `string \| null` | あなたあてなら `null`、親タスクの AI あてならそのタスクの ID（例 `'T10'`） |
| `state` | `'open' \| 'answered' \| 'withdrawn' \| 'expired'` | このイベントの時点の質問の状態。`withdrawn` は取り下げ、`expired` はタスクの中止や移動による失効 |
| `items` | `EventQuestionItem[]` | 設問（聞いた順） |

`EventQuestionItem` の項目です。`answer` 以外は `aw.tasks.get` の `task.question.items`（`QuestionItem`）と同じです。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `kind` | `'accept' \| 'choose'` | `accept` は成果をそのまま受け入れるかを尋ねる設問、`choose` はそれ以外の判断を尋ねる設問。どちらに答えても `type: 'answer'` のメッセージになる |
| `text` | `string` | 設問の文 |
| `note` | `string \| null` | 補足。なければ `null` |
| `choices` | `QuestionChoice[]` | 選択肢（`name`、説明の `description`、おすすめの理由の `recommended`。説明がない・おすすめでない場合は `null`）。自由に答える設問では空 |
| `stop` | `string \| null` | 「中止する」を選べる設問で、中止すると何が起きるかの説明。選べなければ `null` |
| `answer` | `QuestionAnswer \| null` | 回答。`state` が `answered` 以外なら `null` |

`QuestionAnswer` の `kind` です。`kind` が `choice` のときは、`choice` に選ばれた選択肢の名前が入ります（ほかは `null`）。

| 値 | 意味 |
| --- | --- |
| `choice` | 選択肢から選んだ |
| `other` | 選択肢にない答えとして「その他」を選んだ |
| `stop` | 中止を選んだ |
| `unmatched` | 選択肢も「その他」も選ばず、文章だけで答えたなど、どれを選んだか読み取れなかった |

回答の文章は、設問ごとに分けず全体が `event.description` に入ります。画面で選択肢を選んだ回答は、行の先頭に `設問の番号-選択肢の最初の語` が付きます（選ばれた選択肢は `answer.choice` で取れるので、読み解く必要はありません）。設問 1 で `Detailed` を選び、設問 2 で「その他」を選んで文章を書いた例です。

```text
1-Detailed
2-other Use the brand color.
```

`other` や `unmatched` のときは、この文章を読んで処理を決めます。質問に回答せず、タスクに新しい指示を送った場合は `answer` ではなく `instruction` になり、質問は回答なしで終わります（[タスクの変化](#タスクの変化taskchanged)の `question_closed`）。

---

## タスクの変化（`task.changed`）

[状態](#taskbasestate)の変化やメッセージではない、タスクの作成・保留・アーカイブなどで実行候補になります（子タスクを含む）。

```ts
export const config = {
  on: { event: 'task.changed', where: { type: 'archived' } },
  limits: { perDay: 20 },
} satisfies Config;
```

### `where`

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `type` | `TaskChange \| TaskChange[]` | 必須 | 変化の種類（下表） |
| `includeAutomated` | `boolean` | `false` | 自動化が作成したタスクの変化や、自動化が起こした変化も含めるか |

`TaskChange` の値です。

| 値 | 発生するとき |
| --- | --- |
| `created` | タスクが作成された |
| `held` | 保留になった |
| `released` | 保留だけが解除された。保留中のまま中止・受け入れをしたときは、保留も解けるが `released` は発生せず、`task.state_changed` で受け取る（完了・中止済みのタスクを保留のまま中止したときは、状態が変わらないためどちらも発生しない） |
| `archived` | アーカイブされた |
| `restored` | アーカイブや削除から復元された |
| `question_closed` | 質問が回答なしで終わった。AI による取り下げのほか、質問中のタスクに新しい指示が届いた、AI が新しい質問をした、AI が作業を再開・完了した、タスクが中止・移動された場合を含む |

### `event`

[共通の event 項目](#共通の-event-項目)に加えて、次の項目があります。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `task` | [`EventTask`](#eventtaskeventtask) | 変化したタスク |
| `title` | `string` | 変化を起こした操作のタイトル。なければタスクのタイトル |
| `description` | `string` | 変化を起こした操作の本文。なければ空文字 |
| `descriptionTruncated` | `boolean` | `description` を 64 KiB で切り詰めたか |
| `type` | `TaskChange` | 変化の種類 |
| `question` | [`EventQuestion`](#eventquestioneventquestion) | 終わった質問。`type` が `question_closed` のときだけある |

```json
{
  "kind": "task.changed",
  "ref": "L4c3d2e1f-6a5b-4c7d-8e9f-0a1b2c3d4e5f",
  "at": "2026-12-13T05:00:00.000Z",
  "manual": false,
  "task": {
    "id": "T12",
    "title": "Fix the login form",
    "state": "done",
    "userRequested": true,
    "origin": null
  },
  "title": "Fix the login form",
  "description": "",
  "descriptionTruncated": false,
  "type": "archived"
}
```

---

## AI の実行（`run.state_changed`）

タスクの AI の実行が開始されたとき、または成功・失敗・停止で終了したときに実行候補になります。確認待ち（`needs_review`）になった時点では発生せず、その後に成功・失敗・停止のどれかに決まったときに発生します。

失敗時に[予備の AI](../../projects.md#モデルを選ぶ)へ自動で引き継いだ場合、引き継ぎ前の失敗と引き継いだ実行の開始では発生せず、引き継いだ実行が成功・失敗・停止で終わったときに発生します。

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
