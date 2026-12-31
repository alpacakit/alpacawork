# トリガーと event

自動化を動かすきっかけ（トリガー）の書き方と、`condition`・`run` に渡る `event` の全項目のリファレンスです。

タスクのトリガーは、次の 3 つを決めて書きます。

- 何の出来事か（`event`）: 依頼・質問・報告・コメント・返事・AI の実行・タスク
- どうなったか（`where.action`）: 例えば質問なら、聞いた・答えた・回答なしで終わった
- だれが起こしたか（`where.by`）: あなた・コーディネーター・AI・自動化

起きた後に動かすときは `event`、相手に渡る前の文を変えるときは [`before`](#渡る前の値before) と書きます。

```ts
export const config = {
  // AI があなたに質問したら動かす
  on: { event: 'question', where: { action: 'asked', askedTo: 'user' } },
  limits: { perDay: 20 },
} satisfies Config;
```

## トリガー一覧

「だれが」は、その出来事を起こし得る者です。起こり得ない組み合わせは、保存時に理由と使える値を添えて `invalid_input` で拒否されます。

| `event` | `action` | だれが（`by`） | この行だけの絞り込み |
| --- | --- | --- | --- |
| [`request`](#依頼request) 依頼 | `sent` | `user` `coordinator` `ai` `automation` | `to` |
| [`question`](#質問question) 質問 | `asked` 聞いた | `ai` | `askedTo` |
| | `answered` 答えた | `user` `coordinator` `ai` | `askedTo` |
| | `closed` 回答なしで終わった | `user` `coordinator` `ai` `automation` | `askedTo` |
| [`report`](#報告report) 報告 | `progress` 途中の報告・`done` 完了の報告 | `ai` | — |
| | `accepted` 受け入れた・`sent_back` 差し戻した | `user` `coordinator` | — |
| [`comment`](#コメントcomment) コメント | `added` | `user` `coordinator` `ai` `automation` | `role` |
| [`reply`](#返事reply) 返事 | `sent` | `coordinator` `ai` | `role` |
| [`run`](#ai-の実行run) AI の実行 | `started` `succeeded` `failed` `stopped` | `ai` | `role` |
| [`task`](#タスクtask) タスク | `created` 作成された | `user` `coordinator` `ai` `automation` | — |
| | `doing` `stopped` | `user` `coordinator` `ai` `automation` | `from` `skills` |
| | `waiting` `done` | `user` `coordinator` `ai` | `from` `skills` |
| | `error` | `ai` | `from` `skills` |
| | `held` 保留・`archived`・`restored` | `user` `coordinator` | — |
| | `unheld` 保留の解除 | `user` `coordinator` `ai` | — |
| [`schedule`](#定期実行schedule) 定期実行 | — | — | `cron`（必須） |
| [`signal`](#外部呼び出しsignal) 外部呼び出し | — | — | なし |

- `action` は必須です。1 つしかない `request`・`comment`・`reply` だけは省略でき、`where` ごと省略できます。
- `action`・`by`・`to`・`askedTo`・`role`・`from` は、値を 1 つでも配列でも書けます。配列は「どれか」の意味で、空の配列と重複は書けません。
- プロジェクトに属する自動化は、そのプロジェクトの出来事だけで動きます（`where` にプロジェクト ID を書く必要はありません）。全プロジェクト向けの自動化（CLI で `--under` なし）は、全プロジェクトの出来事が対象です。
- タスクのトリガーは、AI が作った子タスクでも発生します。

### 共通の絞り込み

`request`〜`task` のどのトリガーでも使えます。

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `by` | 値 \| 配列 | 自動化以外のだれでも | 出来事を起こした者。`run` だけは、人が止めたときも実行していた AI |
| `userRequestedOnly` | `boolean` | `false` | あなたが依頼したタスクだけに絞る。コーディネーターに頼んで作ったタスクも含み、AI が作った子タスクは含まない |
| `includeAutomated` | `boolean` | `false` | 自動化が起こした出来事と、自動化が作ったタスクの出来事も含める。`by` を省略すると自動化も含む「だれでも」になる |
| `contains` | `string` | 絞らない | タイトルか、切り詰める前の本文に含む文字列（大文字・小文字を区別、最大 500 文字、空白のみ不可） |

- `by: 'automation'` は、`includeAutomated: true` と一緒に書きます。
- `includeAutomated: true` の自動化は、動き続けるのを防ぐため、タスクを作れません（`limits.tasksPerRun` は既定の `0` のままにします）。`comment` に書いた場合は、コメントも書けません。

### 複数のトリガー

タスクのトリガーは配列で並べられ、どれかに当たれば動きます。`schedule` と `signal` は配列に入れられません。

```ts
export const config = {
  // あなたの出番になったら動かす
  on: [
    { event: 'question', where: { action: 'asked', askedTo: 'user' } },
    { event: 'task', where: { action: 'waiting' } },
  ],
  limits: { perDay: 20 },
} satisfies Config;
```

- 1 つの操作で複数に当たっても、動くのは 1 回です。先に書いたトリガーの `event` が届きます（例: AI の完了の報告は、`report` の `done` と `task` の `waiting` の両方に当たる）。
- 同じ `event` を、絞り込みを変えて複数書けます。
- `event.kind` で分岐すると、項目の型が絞り込まれます。

## 動かしたい場面から選ぶ

| 動かしたい場面 | `event` | `where` |
| --- | --- | --- |
| タスクが作られた | `task` | `{ action: 'created' }` |
| 最初に作業が始まった | `task` | `{ action: 'doing', from: 'todo' }` |
| 確認待ち・完了・中止・エラーから再開した | `task` | `{ action: 'doing', from: ['waiting', 'done', 'stopped', 'error'] }` |
| あなたかコーディネーターが依頼した | `request` | `{ by: ['user', 'coordinator'] }` |
| AI が別の AI に依頼した | `request` | `{ by: 'ai' }` |
| 責任者の AI の実行が始まるたび | `run` | `{ action: 'started', role: 'owner' }` |
| 責任者の AI の実行が終わるたび | `run` | `{ action: ['succeeded', 'failed', 'stopped'], role: 'owner' }` |
| 作業者の AI の結果が返った（失敗でも動かすなら `action` に `'failed'` も並べる） | `run` | `{ action: 'succeeded', role: 'member' }` |
| AI があなたに質問した | `question` | `{ action: 'asked', askedTo: 'user' }` |
| あなたあての質問に答えが出た | `question` | `{ action: 'answered', askedTo: 'user' }` |
| 質問が回答なしで終わった | `question` | `{ action: 'closed' }` |
| AI が途中の報告をした | `report` | `{ action: 'progress' }` |
| AI が完了を報告した | `report` | `{ action: 'done' }` |
| 成果が確認待ちになった | `task` | `{ action: 'waiting' }` |
| 確認待ちの成果を受け入れた・差し戻した | `report` | `{ action: 'accepted' }`・`{ action: 'sent_back' }` |
| コメントが書かれた | `comment` | 省略できる |
| コーディネーターが返事した | `reply` | `{ role: 'coordinator' }` |
| エラーになった | `task` | `{ action: 'error' }` |
| 完了・中止になるたび | `task` | `{ action: ['done', 'stopped'] }` |
| 保留にした・解除した | `task` | `{ action: 'held' }`・`{ action: 'unheld' }` |
| 片付いた最後（アーカイブされた） | `task` | `{ action: 'archived' }` |

- コーディネーターに頼んでタスクを始めた場合、依頼を起こしたのは `coordinator` です。`by: 'user'` だけでは動きません。だれが依頼を送ったかではなく、あなたの頼んだタスクかどうかで絞るときは `userRequestedOnly` を使います。
- 質問では、タスクは確認待ちになりません。質問と成果の確認の両方で動かすには、[複数のトリガー](#複数のトリガー)を並べます。
- 質問の形で成果の受け入れを尋ねられて答えた場合は、`report` ではなく `question` の `answered` になります。判断は `event.question.decision` で読めます。
- 作業者の AI は報告をしないため、結果は `run` で受け取ります。子や作業者の結果を受けて責任者の作業が自動で続くときは、`request` は発生せず `run` の `started` が発生します。
- 最初に作業が始まったときに動かすには、`task` の `{ action: 'doing', from: 'todo' }` を使います。タスクは未着手に戻らないので、1 つのタスクで多くても 1 回です。作業中にならずに終わったタスクでは動きません。
- 1 つのタスクで必ず 1 回だけ起こるのは `created` です。完了や中止は、追加の指示で再開すると、終わるたびに動きます。`archived` も、復元して再びアーカイブするともう一度動きます。1 回だけにするには、済んだタスクの ID を[記憶フォルダ](context.md#記憶フォルダfolder)に書き、次からは `run` の初めに読んで飛ばします。
- `archived` で動くのは、そのタスク自身をアーカイブしたときです。プロジェクトをアーカイブしても、中のタスクごとには動きません。子タスクが残っているタスクは、子タスクを削除するまでアーカイブできません。

## 共通の型

### 共通の event 項目

すべてのトリガーの `event` に含まれる項目です。時刻の項目はすべて ISO 8601（UTC）文字列です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `kind` | `AutomationEventKind` | トリガーの種類（`config.on` に書いた `event` と同じ値） |
| `ref` | `string` | イベントを指す ID。プレビューでの対象指定に使う |
| `at` | `string` | 発生時刻 |
| `manual` | `boolean` | 自動発生は `false`、テスト・手動実行・候補を選ぶプレビューは `true` |

`request`〜`task` には、次の項目もあります。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `action` | `string` | どうなったか（[トリガー一覧](#トリガー一覧)の値） |
| `by` | [`EventActor`](#eventactoreventby) | 起こした者 |
| `task` | [`EventTask`](#eventtaskeventtask) | 出来事があったタスク |
| `title` | `string` | 記録のタイトル。なければタスクのタイトル（`run` は[別の決め方](#ai-の実行run)） |
| `description` | `string` | 記録の本文。なければ空文字 |
| `descriptionTruncated` | `boolean` | `description` を 64 KiB で切り詰めたか |

### `EventActor`（`event.by`）

| `by.kind` | 意味 | 追加項目 |
| --- | --- | --- |
| `user` | あなた（画面・通常の端末での操作） | なし |
| `coordinator` | コーディネーター | なし |
| `ai` | タスクの AI | `role`（`AiRole`: `'owner'` は責任者、`'member'` は作業者）、`taskId`（その AI が属するタスクの ID。出来事のあったタスクとは別のことがある） |
| `automation` | 自動化 | `automationId`（自動化の ID） |

- `role` は、出来事があった時点の、その AI 自身のタスクでの役割です。後で作業者が責任者になっても変わりません。

### `EventTask`（`event.task`）

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | タスク ID（例 `'T12'`） |
| `title` | `string` | タスクの現在のタイトル |
| `state` | [`TaskBaseState`](#taskbasestate) | 発生時のタスクの状態（履歴から当時の状態を取れない場合は現在の状態） |
| `userRequested` | `boolean` | あなたが依頼したタスクか。コーディネーターに頼んで作ったタスクと、`awaitReview: true` で自動化が作ったタスクも `true` |
| `origin` | `AutomationOrigin \| null` | 作成した自動化。自動化以外なら `null` |
| `projectId` | `string` | タスクのプロジェクトの ID（例 `'P1'`） |
| `parentId` | `string \| null` | 親タスクの ID。プロジェクト直下なら `null` |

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

## 依頼（`request`）

タスクの AI に依頼が届くと実行候補になります。最初の依頼も追加の指示も含みます。alpacawork が自動で始める続きと、成果の差し戻し（[報告](#報告report)の `sent_back`）は含みません。

```ts
export const config = {
  on: { event: 'request', where: { by: ['user', 'coordinator'] } },
  limits: { perDay: 40 },
} satisfies Config;
```

| `where` の項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `action` | `'sent'` | `'sent'` | 省略できる |
| `to` | `AiRole` \| 配列 | どちらも | 届いた AI の役割。責任者（`owner`）か作業者（`member`）か |

`description` は依頼の本文です。[共通の event 項目](#共通の-event-項目)に加えて、次の項目があります。

| `event` の項目 | 型 | 説明 |
| --- | --- | --- |
| `request` | `{ to: AiRole }` | 届いた AI の、その時点の役割 |

```json
{
  "kind": "request",
  "ref": "L9f8e7d6c-5b4a-4321-89ab-cdef01234567",
  "at": "2026-12-13T03:00:00.000Z",
  "manual": false,
  "action": "sent",
  "by": { "kind": "coordinator" },
  "task": {
    "id": "T12",
    "title": "Fix the login form",
    "state": "doing",
    "userRequested": true,
    "origin": null,
    "projectId": "P1",
    "parentId": null
  },
  "title": "Fix the login form",
  "description": "Show a clear message when the password is wrong.",
  "descriptionTruncated": false,
  "request": { "to": "owner" }
}
```

---

## 質問（`question`）

AI が質問したとき、質問に答えが出たとき、回答なしで終わったときに実行候補になります。

```ts
export const config = {
  on: { event: 'question', where: { action: 'asked', askedTo: 'user' } },
  limits: { perDay: 20 },
} satisfies Config;
```

| `action` | 発生するとき | `description` |
| --- | --- | --- |
| `asked` | AI が質問した | 質問の本文と選択肢 |
| `answered` | 質問に答えが出た | 回答の文章（全設問分） |
| `closed` | 回答なしで終わった。AI による取り下げのほか、質問中のタスクに新しい指示が届いた、AI が新しい質問をした、AI が作業を再開・完了した、タスクが中止・移動された場合を含む | 終わらせた操作の本文 |

| `where` の項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `action` | 上の値 \| 配列 | 必須 | どうなったか |
| `askedTo` | `'user' \| 'task'` \| 配列 | どちらも | 質問の宛先。`user` はあなたあて、`task` は別のタスク（親など）の責任者の AI あて |

[共通の event 項目](#共通の-event-項目)に加えて、次の項目があります。

| `event` の項目 | 型 | 説明 |
| --- | --- | --- |
| `question` | [`EventQuestion`](#eventquestioneventquestion) | 質問の設問・選択肢と回答 |

```json
{
  "kind": "question",
  "ref": "7b1f0c52-3f0e-4a57-9a53-0c1d5f7e2a10",
  "at": "2026-12-13T03:20:00.000Z",
  "manual": false,
  "action": "asked",
  "by": { "kind": "ai", "role": "owner", "taskId": "T12" },
  "task": {
    "id": "T12",
    "title": "Fix the login form",
    "state": "doing",
    "userRequested": true,
    "origin": null,
    "projectId": "P1",
    "parentId": null
  },
  "title": "Which error message should we show?",
  "description": "The sign-in form needs one message.\n\n### 1 Choose the copy for invalid passwords.\n#### Short\n#### Detailed\nSays how to reset it\nRecommended: Fewer support requests\n\nQuestion kind: choose",
  "descriptionTruncated": false,
  "question": {
    "id": "7b1f0c52-3f0e-4a57-9a53-0c1d5f7e2a10",
    "title": "Which error message should we show?",
    "askedTo": { "kind": "user" },
    "state": "open",
    "decision": null,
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

同じ質問なら `id` はどのイベントでも同じです。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | 質問の ID（`aw.tasks.get` の `task.question.id` と同じ） |
| `title` | `string` | 質問のタイトル |
| `askedTo` | `{ kind: 'user' } \| { kind: 'task'; taskId: string }` | 宛先。別のタスクの AI あてなら、そのタスクの ID が付く |
| `state` | `'open' \| 'answered' \| 'withdrawn' \| 'expired'` | このイベントの時点の質問の状態。`withdrawn` は取り下げ、`expired` はタスクの中止や移動による失効 |
| `decision` | `'adopted' \| 'fix' \| 'redo' \| 'dropped' \| 'later' \| null` | 成果の受け入れを尋ねた質問への判断。受け入れ・修正の依頼・やり直し・不採用・保留の順。判断が記録されていなければ `null` なので、`items[].answer` を読む |
| `items` | `EventQuestionItem[]` | 設問（聞いた順） |

`EventQuestionItem` の項目です。`answer` 以外は `aw.tasks.get` の `task.question.items`（`QuestionItem`）と同じです。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `kind` | `'accept' \| 'choose'` | `accept` は成果をそのまま受け入れるかを尋ねる設問、`choose` はそれ以外の判断を尋ねる設問。どちらに答えても `answered` になる |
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

`other` や `unmatched` のときは、この文章を読んで処理を決めます。質問に回答せず、タスクに新しい指示を送った場合は `answered` ではなく、[依頼](#依頼request)と質問の `closed` が発生します。

---

## 報告（`report`）

責任者の AI が報告したときと、その成果を受け入れた・差し戻したときに実行候補になります。

```ts
export const config = {
  on: { event: 'report', where: { action: 'done', userRequestedOnly: true } },
  limits: { perDay: 20 },
} satisfies Config;
```

| `action` | 発生するとき | `description` |
| --- | --- | --- |
| `progress` | AI が途中の報告をした（親タスクの AI が子タスクを作業中に戻したときも） | 報告の本文 |
| `done` | AI が完了を報告した | 報告の本文 |
| `accepted` | 確認待ちの成果を受け入れた（確認待ちでないタスクを人が完了にしたときも） | 受け入れのコメント（なければ空文字） |
| `sent_back` | 確認待ちの成果を差し戻した | 差し戻しの指示 |

`where.action` は必須です。`event` は[共通の event 項目](#共通の-event-項目)だけです。

```json
{
  "kind": "report",
  "ref": "L2a1b3c4d-5e6f-47a8-9b0c-1d2e3f4a5b6c",
  "at": "2026-12-13T03:15:00.000Z",
  "manual": false,
  "action": "done",
  "by": { "kind": "ai", "role": "owner", "taskId": "T12" },
  "task": {
    "id": "T12",
    "title": "Fix the login form",
    "state": "waiting",
    "userRequested": true,
    "origin": null,
    "projectId": "P1",
    "parentId": null
  },
  "title": "The form says why sign-in failed",
  "description": "All checks passed.",
  "descriptionTruncated": false
}
```

---

## コメント（`comment`）

タスクにコメントが書かれると実行候補になります。

```ts
export const config = {
  on: { event: 'comment', where: { by: 'user', contains: '#report' } },
  limits: { perDay: 20 },
} satisfies Config;
```

| `where` の項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `action` | `'added'` | `'added'` | 省略できる |
| `role` | `AiRole` \| 配列 | 絞らない | 書いた AI の役割。書くと AI のコメントだけに当たる |

`description` はコメントの本文です。`event` は[共通の event 項目](#共通の-event-項目)だけです。

```json
{
  "kind": "comment",
  "ref": "L1d2c3b4a-5f6e-4a7b-8c9d-0e1f2a3b4c5d",
  "at": "2026-12-13T03:30:00.000Z",
  "manual": false,
  "action": "added",
  "by": { "kind": "user" },
  "task": {
    "id": "T12",
    "title": "Fix the login form",
    "state": "doing",
    "userRequested": true,
    "origin": null,
    "projectId": "P1",
    "parentId": null
  },
  "title": "Copy checked",
  "description": "#report The wording is fine.",
  "descriptionTruncated": false
}
```

---

## 返事（`reply`）

コーディネーターがチャットで返事したときと、作業者の結果が責任者に届いたときに実行候補になります。`event` のうち、コーディネーターとのチャットで動くのはこのトリガーだけです。

```ts
export const config = {
  on: { event: 'reply', where: { role: 'coordinator' } },
  limits: { perDay: 40 },
} satisfies Config;
```

| `where` の項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `action` | `'sent'` | `'sent'` | 省略できる |
| `role` | `'coordinator' \| 'member'` \| 配列 | どちらも | コーディネーターの返事か、作業者の結果か |

[共通の event 項目](#共通の-event-項目)のうち、次の項目が違います。`title` はありません。

| `event` の項目 | 型 | 説明 |
| --- | --- | --- |
| `ref` | `string` | 返事をした AI の実行の ID（例 `'R1'`） |
| `task` | [`EventTask`](#eventtaskeventtask)` \| null` | 作業者のタスク。コーディネーターの返事では `null` |
| `description` | `string` | 届いた返事。`before` の自動化が変えた場合は、変えた後の文 |

- コーディネーターの返事はどのプロジェクトのものでもないため、動くのは全プロジェクト向けの自動化だけです。
- 失敗や停止で返事が無かった回では動きません。終わり方も受け取るときは [`run`](#ai-の実行run) を使います。

```json
{
  "kind": "reply",
  "ref": "R52",
  "at": "2026-12-29T03:00:00.000Z",
  "manual": false,
  "action": "sent",
  "by": { "kind": "coordinator" },
  "task": null,
  "description": "Two tasks are waiting for your review.",
  "descriptionTruncated": false
}
```

---

## AI の実行（`run`）

タスクの AI の実行が始まったとき、または成功・失敗・停止で終わったときに実行候補になります。終わり方をまだ確かめられない実行では発生せず、成功・失敗・停止のどれかに決まったときに発生します。

失敗時に[次の AI](../../projects.md#モデルを選ぶ)へ自動で引き継いだ場合、引き継ぎ前の失敗と引き継いだ実行の開始では発生せず、引き継いだ実行が成功・失敗・停止で終わったときに発生します。

```ts
export const config = {
  on: { event: 'run', where: { action: 'failed', role: 'owner' } },
  limits: { perDay: 10 },
} satisfies Config;
```

| `where` の項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `action` | `'started' \| 'succeeded' \| 'failed' \| 'stopped'` \| 配列 | 必須 | 始まった・成功した・失敗した・停止された |
| `role` | `AiRole` \| 配列 | どちらも | 責任者（`owner`）か作業者（`member`）か |

[共通の event 項目](#共通の-event-項目)のうち、次の項目は中身の決め方が違います。

| `event` の項目 | 型 | 説明 |
| --- | --- | --- |
| `title` | `string` | 開始時は依頼のタイトル（なければ依頼本文の 1 行目を 120 文字まで）、終了時は AI の最後の返答の 1 行目（120 文字まで）。返答がなければ空文字 |
| `description` | `string` | 開始時は依頼本文、終了時は AI の最後の返答本文。返答がなければ空文字 |
| `run` | `TaskRun` | 実行の詳細情報（下表） |

`event.run`（`TaskRun`）の項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | 実行の ID（例 `'R1'`）。次の AI へ引き継いだ場合も最初の ID のまま |
| `role` | `'owner' \| 'member'` | 責任者か作業者か |
| `agent` | `string` | AI エージェント名（例 `'claude'`） |
| `model` | `string \| null` | 起動時に決まったモデル名（例 `'opus'`）。モデル名なしで起動した場合は `null` |
| `effort` | `string \| null` | 推論の強さ。未指定なら `null` |
| `reason` | `RunFailureReason \| null` | 失敗理由。実際の失敗では必ず入り、失敗以外は `null`（手動入力で `null` もあり得るため型は常に `null` を含む） |
| `startedAt` | `string \| null` | 開始時刻。開始しなかった場合は `null` |
| `endedAt` | `string \| null` | 終了時刻。`started` では `null` |

`RunFailureReason` の値です。

| 値 | 意味 |
| --- | --- |
| `exit` | AI の処理が異常終了した |
| `output` | AI の出力を読み取れなかった |
| `timeout` | AI の作業が時間切れになった |
| `launch` | AI を起動できなかった |
| `conversation_busy` | 続けようとした AI との会話が別の実行で使用中だった |
| `attachment_save` | 添付ファイルを保存できなかった |
| `unconfirmed` | 作業中の AI に渡したが、届いたか確認できないまま終わった（実行された可能性がある） |

```json
{
  "kind": "run",
  "ref": "R41.failed",
  "at": "2026-12-13T02:10:00.000Z",
  "manual": false,
  "action": "failed",
  "by": { "kind": "ai", "role": "owner", "taskId": "T12" },
  "task": {
    "id": "T12",
    "title": "Fix the login form",
    "state": "doing",
    "userRequested": true,
    "origin": null,
    "projectId": "P1",
    "parentId": null
  },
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

## タスク（`task`）

タスクが作られたとき、状態が変わったとき、保留・アーカイブなどをしたときに実行候補になります。

```ts
export const config = {
  on: { event: 'task', where: { action: 'done', userRequestedOnly: true } },
  limits: { perDay: 20 },
} satisfies Config;
```

| `action` | 発生するとき |
| --- | --- |
| `created` | 作成された |
| `doing` `waiting` `done` `error` `stopped` | その[状態](#taskbasestate)に変わった |
| `held` | 保留になった |
| `unheld` | 保留だけが解除された。保留中のまま中止・受け入れをしたときは、`unheld` ではなく `stopped`・`done` が発生する（完了・中止済みのタスクを保留のまま中止したときは、状態が変わらないためどちらも発生しない） |
| `archived` | アーカイブされた |
| `restored` | アーカイブや削除から復元された |

| `where` の項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `action` | 上の値 \| 配列 | 必須 | どうなったか |
| `from` | [`TaskBaseState`](#taskbasestate) \| 配列 | すべての状態 | 変わる前の状態。状態が変わる `action` だけで使える。起こり得ない変化は保存時に拒否される |
| `skills` | `string[]` | 絞らない | いずれかのスキルを使ったタスクに絞る。状態が変わる `action` だけで使える（各名前は 1〜160 文字で、英数字と `_ . : / @ + -`・半角スペースのみ） |

- `skills` を指定した場合は、AI が使ったスキルを発生から 60 秒以内に集計できた場合のみ実行候補になります。複数のトリガーを並べたときは、集計が終わるまで後ろのトリガーでも動きません。
- `doing` の `by` は、作業中に変えた者です。依頼で再開したときは依頼した者、AI が始めたときはその AI です。

[共通の event 項目](#共通の-event-項目)に加えて、次の項目があります。

| `event` の項目 | 型 | 説明 |
| --- | --- | --- |
| `change` | `{ from: TaskBaseState; to: TaskBaseState } \| null` | 状態の変化。状態が変わらない `created`・`held`・`unheld`・`archived`・`restored` では `null` |

`description` は変えた操作の本文です。責任者の完了の報告で `waiting` になった場合は、その報告の本文になります。確認待ちを受け入れて `done` にした場合は受け入れ時のコメントになります。責任者の最後の報告を読むときは、`aw.tasks.get` の `task.report` を使います。

```json
{
  "kind": "task",
  "ref": "L2a1b3c4d-5e6f-47a8-9b0c-1d2e3f4a5b6c",
  "at": "2026-12-13T03:15:00.000Z",
  "manual": false,
  "action": "done",
  "by": { "kind": "user" },
  "task": {
    "id": "T12",
    "title": "Fix the login form",
    "state": "done",
    "userRequested": true,
    "origin": null,
    "projectId": "P1",
    "parentId": null
  },
  "title": "Accepted the result",
  "description": "Looks good.",
  "descriptionTruncated": false,
  "change": { "from": "waiting", "to": "done" }
}
```

---

## 定期実行（`schedule`）

指定した曜日・時刻になると実行候補になります。時刻は `config.timezone`、省略時は設定画面の「タイムゾーン」を基準に計算します。予定の時刻に PC や alpacawork が止まっていたときは、再開時に未処理の予定を 1 回分だけ扱い、次の予定へ進みます。実行制限に当たればスキップになります。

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
| `by` | `SignalSender` | 呼び出し元。[`EventActor`](#eventactoreventby) のうち `automation` を除いたものと、HTTP の受信 URL で呼ばれた `{ kind: 'webhook' }` |
| `key` | `string \| null` | 重複防止キー。なければ `null` |
| `data` | [`Json`](program.md#json) | 渡された JSON（外部からの受付時は 64 KiB・入れ子 8 段まで。CLI の `--event-file` や画面から手動で渡すイベントの `items[].data` は 64 KiB・入れ子 64 段まで） |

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
      "by": { "kind": "user" },
      "key": "build-42",
      "data": { "status": "failed" }
    }
  ]
}
```

---

## 渡る前の値（`before`）

`on` に `event` の代わりに `before` と書くと、文が相手に渡る前に動きます。`run` には渡る値が `event.value` として届き、`run` が返した値が代わりに渡ります。`event.value` をそのまま返せば、何も変わりません。

```ts
export const config = {
  on: { before: 'request', where: { to: 'owner', by: ['user', 'coordinator'] } },
  limits: { perDay: 500 },
} satisfies Config;

/** 依頼の後ろに、今日の日付を足します。 */
export const run: RunHandler<typeof config> = event =>
  `${event.value}\n\n今日は ${event.at.slice(0, 10)} です。`;
```

### 変えられる値

| 渡る値 | `before` | `where` | `event.value` |
| --- | --- | --- | --- |
| あなたの言葉 → コーディネーター | `request` | `{ to: 'coordinator' }` | `string` |
| 依頼 → 責任者・作業者 | `request` | `{ to: 'owner' }`・`{ to: 'member' }` | `string` |
| 質問への回答 → AI | `question` | `{ action: 'answered' }` | `string` |
| 差し戻しの指示 → AI | `report` | `{ action: 'sent_back' }` | `string` |
| コーディネーターの返事 → チャット | `reply` | `{ role: 'coordinator' }` | `string` |
| 作業者の結果 → 責任者 | `reply` | `{ role: 'member' }` | `string` |
| AI の報告 → タスクの記録 | `report` | `{ action: 'progress' }`・`{ action: 'done' }` | `{ title, description }` |
| AI の質問 → あなた・親の AI | `question` | `{ action: 'asked' }` | `{ title, description, items }` |
| コメント → タスクの記録 | `comment` | 省略できる | `{ title, description }` |

- 絞り込みは `event` と同じ書き方です。`request` の `to` には `'coordinator'` も書けます。`before` も配列で並べられますが、`event` とは混ぜられません。
- コーディネーターとのチャットの言葉と返事を変えられるのは、全プロジェクト向けの自動化だけです。
- 質問は文だけを変えられます。設問の数、選択肢の名前と順番を変えると失敗になります。
- 自動化が書いた依頼とコメントには、`includeAutomated: true` を書いたときだけ掛かります。自分が書いたものには掛かりません。
- alpacawork が自動で送る続き、責任者の最後の返答、alpacawork の外で開いた会話には掛かりません。

`event` の項目は、`kind`・`ref`・`at`・`manual`・`action`・`by`・`task`（チャットでは `null`）・`value` です。依頼には `request.to`、質問には `question` が付きます。`title` と `description` はなく、本文は `value` だけにあります。

### 渡り方

- 同じ値に複数の自動化が掛かるときは、全プロジェクト向け、プロジェクトの順に、それぞれ番号（`A12` など）の順で 1 つずつ通します。前の自動化が返した値が、次の `event.value` です。通すのは、元の文が `where` に合う自動化だけです。そのうち、前の自動化が変えたために合わなくなったものは飛ばします。
- あなたの言葉は、書いたままの文が画面に残ります。返事・報告・質問・コメントは、変えた後の文が出ます。どちらも、下の印を押すと前後の違いを見られます。
- AI には、変えた自動化の名前と、元の文の読み方を付けて渡します。AI があなたの承認として扱えるのは、元の文だけです。

### うまく返らなかったとき

失敗・時間切れ・上限などで値が返らなければ、その自動化だけを飛ばし、受け取った値をそのまま次へ渡します。飛ばしたことは、その文の下に出ます。

- `valueWithinSeconds`（既定 30 秒）を過ぎると時間切れです。1 つの値の待ちは、自動化がいくつあっても、AI に渡す文と返事は合計 5 分、AI の報告・質問・コメントは合計 60 秒までです。
- 待っている間、画面には自動化の名前と「元のまま渡す」が出ます。押すと、残りも含めて自動化を通さず、書いたままの文が渡ります。
- `condition` が `run: false` を返したときも飛ばしますが、対象外と決めたことなので画面には出ません。

### AI に送り返す

AI の報告・質問・コメントでは、[`aw.reject('理由')`](context.md#reject) を返すと、記録せずに理由を AI に伝え、書き直させます。

```ts
export const config = {
  on: { before: 'report', where: { action: 'done' } },
  limits: { perDay: 200 },
} satisfies Config;

/** 完了の報告に PR の番号が無ければ、AI に書き直してもらいます。 */
export const run: RunHandler<typeof config> = (event, aw) =>
  /#\d+/.test(event.value.description) ? event.value : aw.reject('PR の番号を書いてください。');
```

- 同じ AI の実行で 3 回送り返すと、次は印を付けてそのまま通します。
- 検査する自動化が失敗したときも、報告はそのまま通ります。必ず守らせる条件は、タスクのチェックリストに書きます。

---

## `--event-file` と画面の手動入力の形式

CLI の `--event-file`（`preview`・`try`・`run now`）と、画面のテスト実行にある「JSON を手動入力」では、入力する JSON の形が異なります。

| 入力元 | 書く JSON の形 | 補足 |
| --- | --- | --- |
| CLI の `--event-file` | 各トリガーの `event` 節にある JSON 例と同じオブジェクト（`manual` のみ省略可） | `kind` は `config.on` の `event`（`before` なら `before`）と一致させる。`ref` は任意の識別文字列（1〜256 文字、例 `'manual-1'`）、`at` は ISO 8601（UTC）。受け取るイベントでは `manual` は必須だが、`--event-file` では省略でき、省略しても指定しても読み込み時に `true` が入る（候補を選ぶプレビューでも `manual: true` になる）。タスクに関するイベント（`task`・`question`・`report` など）では `task.id` に実在するタスク ID（プロジェクトに属する自動化なら同プロジェクトのタスク）が必要で、`task.title` などの他項目は型に合えばテスト用の値でよい |
| 画面の「JSON を手動入力」 | 画面があらかじめ補う項目を除いたデータ | `kind`・`ref`・`at`・`manual` は画面が自動で補う。定期実行（`schedule`）は現在時刻で直接テストするため手動入力はなく、初期ひな形を書き換えられるのは `signal` とタスクに関するトリガーのみ（`signal` では渡す `data` そのもの、タスクのトリガーでは実在する `task.id` などを書き換える） |
