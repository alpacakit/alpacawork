# context の操作

`trigger` と `run` は、第2引数の `context` を通じてタスクの参照・作成、AI への問い合わせ、送信先への送信などを行います。いずれの操作も `await` で完了を待ちます。

## 操作一覧

| 操作 | 概要 | `trigger` | `run` |
| --- | --- | --- | --- |
| [`tasks.get`](#tasksget) | タスクと最近の記録を取得する | 可 | 可 |
| [`tasks.list`](#taskslist) | 条件に合うタスクを検索する | 可 | 可 |
| [`agent.run`](#agentrun) | 設定済みエージェントを実行して返答を得る | 可 | 可 |
| [`destinations.get`](#destinationsget) | 送信先から HTTP GET で取得する | 可 | 可 |
| [`tasks.create`](#taskscreate) | タスクを作成し、AI に依頼する（作成のみも可） | 不可 | 可 |
| [`tasks.comment`](#taskscomment) | タスクにコメントを記録する | 不可 | 可 |
| [`destinations.send`](#destinationssend) | 送信先へ JSON を送信する | 不可 | 可 |
| [`automation.disable`](#automationdisable) | この自動化を無効にする | 不可 | 可 |

時刻の項目はすべて ISO 8601（UTC）の文字列です。

## context のプロパティ

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `preview` | `boolean` | プレビュー実行中なら `true` |
| `triggerData` | [`Json`](README.md#json) | `trigger` が返した `data`。なければ `null`（`run` のみ） |
| `abortSignal` | `AbortSignal` | 中止または時間切れを通知するシグナル |
| `z` | `typeof z` | `agent.run` の応答スキーマを定義するための Zod |

## 操作のエラー

操作が失敗すると `AlpacaworkError` が投げられます。`code` で種別を、`operation` で失敗した操作を判別できます。

| `code` | 意味 | catch しなかった場合 |
| --- | --- | --- |
| `limit` | 上限に達した | `trigger` はスキップ、`run` は中止 |
| `forbidden` | 許可されていない対象または操作 | 失敗 |
| `invalid` | 入力が不正 | 失敗 |
| `temporary` | 一時的に利用できない | 失敗 |
| `unknown_result` | 送信時に HTTP ステータスを受け取れず、届いたか確認できない | 失敗 |

`limit` で中止になっても、[自動無効になる失敗](README.md#実行履歴の確認)には数えません。実行が中止された場合は、`AbortError` が投げられることもあります。

429 や 500 番台など再送可能な通信エラーは、初回を含め最大3回、全体で60秒まで自動で再送します。`destinations.send` で届いたか確認できない場合は、再送せず `unknown_result` を投げます。

`AlpacaworkError` は型定義のみのため、`import type` で取り込みます。

```ts
import type { AlpacaworkError } from 'alpacawork';

try {
  const response = await context.destinations.send({ to: 'slack', body: { text: 'Done' } });
  if (response.preview) return { summary: 'Prepared the Slack message.' };
  if (response.status < 200 || response.status >= 300) throw new Error(`Slack returned ${response.status}`);
  return { summary: 'Sent to Slack.' };
} catch (error) {
  if ((error as AlpacaworkError).code !== 'temporary') throw error;
  return { summary: 'Slack was unavailable. Will try next time.' };
}
```

## tasks.get

自動化のプロジェクト内のタスクと最近の記録を取得します。プロジェクトに属さない自動化では、タスクのイベントならそのタスクのプロジェクト、それ以外は全体が対象です。`trigger` と `run` の両方で使えます。

### 呼び出し例

```ts
const task = await context.tasks.get({ taskId: event.task.id });
```

### 入力

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `taskId` | `string` | 必須 | 取得するタスクの ID（例 `T12`） |

### 戻り値

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | タスクの ID。プレビューで作成したものは `preview-1` など |
| `title` | `string` | タスクのタイトル |
| `state` | [`TaskBaseState`](triggers.md#taskbasestate) | 現在のタスクの状態 |
| `userRequested` | `boolean` | あなたが直接依頼したタスクか |
| `origin` | [`AutomationOrigin`](triggers.md#eventtask-の構造) \| `null` | 作成した自動化。自動化以外なら `null` |
| `records` | `TaskRecord[]` | 最近の記録（新しい順に50件まで） |
| `skills` | `TaskSkills \| null` | 使ったスキル。未集計なら `null` |
| `preview` | `boolean` | プレビューで作成した仮のタスクなら `true` |

`records` の各要素（`TaskRecord`）の項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `at` | `string` | 記録時刻 |
| `by` | `'human' \| 'ai' \| 'automation'` | 記録の作成元 |
| `kind` | `string` | 記録の種類 |
| `title` | `string` | 記録のタイトル。なければ空文字 |
| `description` | `string` | 記録の本文（16 KiB まで） |
| `truncated` | `boolean` | `description` を 16 KiB で切り詰めたか |

`kind` の値です。

| 値 | 意味 |
| --- | --- |
| `report` | 作業の報告 |
| `question` | 質問 |
| `answer` | 質問への回答 |
| `send_back` | 成果の差し戻し |
| `accept` | 成果の受け入れ |
| `instruction` | 指示 |
| `comment` | コメント |

`skills`（`TaskSkills`）の項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `names` | `string[]` | 使ったスキル名の一覧（重複なし） |
| `complete` | `boolean` | すべての実行の集計が完了しているか |

### エラー

| `code` | 発生条件 |
| --- | --- |
| `forbidden` | タスクが存在しない、または対象外のプロジェクト |
| `invalid` | 入力形式が不正 |

## tasks.list

アーカイブされていないタスクから、条件に合うものを新しい順に検索します。対象範囲は `tasks.get` と同じで、引数なしでも呼び出せます。`trigger` と `run` の両方で使えます。

### 呼び出し例

```ts
const { tasks } = await context.tasks.list({ state: 'waiting', limit: 10 });
```

### 入力

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `createdByThis` | `boolean` | `false` | この自動化が作成したタスクのみに限定するか |
| `title` | `string` | 絞らない | 完全一致で検索するタスクのタイトル |
| `state` | [`TaskBaseState`](triggers.md#taskbasestate) か配列 | すべての状態 | 絞り込むタスクの状態 |
| `since` | `string` | 絞らない | この時刻より後に作成されたタスク（ISO 8601、UTC） |
| `createdToday` | `boolean` | `false` | 当日に作成されたタスクのみ（`config.timezone` 基準） |
| `limit` | `number` | `20` | 返す件数の上限（1〜100） |

### 戻り値

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `tasks` | `TaskListItem[]` | 条件に合うタスクの一覧（新しい順） |

`tasks` の各要素（`TaskListItem`）の項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | タスクの ID（例 `T12`） |
| `title` | `string` | タスクのタイトル |
| `state` | [`TaskBaseState`](triggers.md#taskbasestate) | 現在のタスクの状態 |
| `origin` | [`AutomationOrigin`](triggers.md#eventtask-の構造) \| `null` | 作成した自動化。自動化以外なら `null` |

### エラー

| `code` | 発生条件 |
| --- | --- |
| `invalid` | `limit` の範囲外など、入力が不正 |

## agent.run

設定画面で有効にしたエージェントを通常の起動で実行し、返答を受け取ります（alpacawork への書き込み操作はできません）。自動化の AI 実行枠（ワークスペース全体で同時 4 つ、同じ回の中では 2 つずつ）で動きます。空きを待つ時間は最大 60 秒で、Trigger の 60 秒や Run の実行時間には数えません（`timeoutMs` を指定した場合は待ち時間も含めます。`timeoutMs` を省いた場合は AI が動き始めた後、その場所の残り時間の 5 秒前で時間切れになります）。`trigger` と `run` の両方で使えます。

### 呼び出し例

```ts
const { reply, runId } = await context.agent.run({
  ai: 'investigator',
  prompt: 'Is this failure caused by a network timeout?',
  data: { description: event.description },
  schema: context.z.object({ isTimeout: context.z.boolean() }),
});
```

### 入力

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `prompt` | `string` | 必須 | AI への指示 |
| `data` | [`Json`](README.md#json) | なし | 指示ではなく参考情報として渡す JSON |
| `schema` | `z.ZodType` | 文字列で受ける | JSON Schema に変換できる `context.z` のスキーマ |
| `ai` | `string` | 設定の既定 AI | `uses.ai` に定義した AI の名前 |
| `projectId` | `string` | 自動化のプロジェクト（またはイベントのタスクのプロジェクト） | 実行に紐づけるプロジェクト ID |

- `prompt` と `data` を合わせた JSON は 128 KiB までです。
- 第2引数で `{ timeoutMs, abortSignal }` を指定できます。時間切れや中止時は AI の実行も停止します。

### 戻り値

`{ reply, runId }` を返します。`schema` を省略した場合の `reply` は文字列、指定した場合は `schema` で検証済みの値です。`runId` は起動された実行の ID です。

### エラー

| `code` | 発生条件 |
| --- | --- |
| `forbidden` | `uses.ai` に定義のない名前、または対象外のプロジェクトを指定した |
| `invalid` | 128 KiB 超過・設定やスキーマ不正（`detail.phase === 'input'`）、または応答がスキーマに一致しない（`detail.phase === 'output'`、`detail.runId` 付き） |
| `limit` | `aiCallsPerDay` など1日の上限に達した |
| `timeout` | `timeoutMs` や実行時間の上限で時間切れになった |
| `aborted` | `abortSignal` または自動化の停止で中断された |
| `temporary` | AI が利用できない（`detail.reason === 'no_ai'`）、または実行に失敗した |

## destinations.get

`config.uses.destinations` に定義した送信先から HTTP GET でデータを取得します。`trigger` と `run` の両方で使えます。

### 呼び出し例

```ts
const response = await context.destinations.get({
  to: 'statusApi',
  path: 'v1/health',
});
```

### 入力

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `to` | `string` | 必須 | `uses.destinations` に定義した名前 |
| `path` | `string` | 送信先の URL のまま | URL の末尾に追加する相対パス |

`path` には相対パスのみ指定できます。`..` と `#` は使えません。

### 戻り値

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `status` | `number` | HTTP ステータスコード |
| `body` | `string \| null` | 応答本文（64 KiB まで）。空・超過・中断の場合は `null` |

429 を除く 400 番台は、エラーにならず `status` として返ります。

### エラー

| `code` | 発生条件 |
| --- | --- |
| `invalid` | `path` が仕様に合わない |
| `forbidden` | `uses.destinations` に定義のない名前を指定した |
| `temporary` | 送信先が未設定、または 429・500 番台・通信エラーが続いた |

## tasks.create

タスクを1件作成し、AI に作業を依頼します（`request: false` で作成のみも可）。`run` のみで使えます。

使うには `config.limits.tasksPerRun` に1以上を指定します。`includeAutomated: true` とは併用できません。

### 呼び出し例

```ts
const created = await context.tasks.create({
  title: 'Investigate CI failure',
  ai: 'investigator',
  instruction: 'Find why the latest CI run failed.',
  data: { ref: event.ref },
});
```

### 入力

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `title` | `string` | 必須 | 新しいタスクのタイトル |
| `instruction` | `string` | `request: false` のみ任意 | AI への依頼本文（160 KiB まで、依頼時は空白不可） |
| `ai` | `string` | `request: false` のみ任意 | `uses.ai` に定義した AI の名前 |
| `request` | `boolean` | `true` | 作成直後に AI へ依頼するか |
| `awaitReview` | `boolean` | `false` | 完了後に確認待ちにするか |
| `urgent` | `boolean` | `false` | 急ぎの依頼にするか（テスト時は無視） |
| `data` | [`Json`](README.md#json) | なし | タスクに添える参考の JSON（64 KiB まで） |

`request: false` を指定すると、AI を割り当てずにタスクのみ作成します。プロジェクトに属さない自動化の `schedule`・`signal` では作成できません。

### 戻り値

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | 作成したタスクの ID。プレビューでは `preview-1` など |
| `preview` | `boolean` | プレビューなら `true`、実際に作成した場合は `false` |

### エラー

| `code` | 発生条件 |
| --- | --- |
| `limit` | `tasksPerRun` の上限に達した |
| `forbidden` | `uses.ai` に定義のない名前を指定した |
| `invalid` | プロジェクトが存在しない、または入力が上限や仕様に合わない |
| `temporary` | 指定した AI が利用できない |

## tasks.comment

トリガーとなったタスク、またはこの自動化が作成したタスクにコメントを記録します。`run` のみで使えます。

### 呼び出し例

```ts
await context.tasks.comment({
  taskId: event.task.id,
  title: 'AI run failed',
  description: `Run ${event.run.id} failed.`,
});
```

### 入力

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `taskId` | `string` | 必須 | コメントを記録するタスクの ID |
| `title` | `string` | 必須 | コメントのタイトル |
| `description` | `string` | 必須 | コメントの本文（16 KiB まで） |

### 戻り値

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `at` | `string` | 記録時刻 |
| `preview` | `boolean` | プレビューなら `true`、実際に記録した場合は `false` |

### エラー

| `code` | 発生条件 |
| --- | --- |
| `forbidden` | 対象のタスクが存在しない、または対象外のタスク |
| `invalid` | 入力が上限や仕様に合わない |

## destinations.send

`config.uses.destinations` に定義した送信先へ JSON を送信します。`run` のみで使えます。署名鍵を付けない送信先は、画面からも登録できます（[作成から有効化までの手順](README.md#作成から有効化までの手順)）。署名鍵付きの登録と、送信先の条件・署名の仕組みは [送信 Webhook（外部への送信）](outgoing-webhook.md) にあります。

### 呼び出し例

```ts
const response = await context.destinations.send({
  to: 'slack',
  body: { text: `Completed ${event.task.id}` },
});
if (response.preview) return { summary: 'Prepared the Slack message.' };
if (response.status < 200 || response.status >= 300) throw new Error(`Slack returned ${response.status}`);
return { summary: 'Sent to Slack.' };
```

### 入力

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `to` | `string` | 必須 | `uses.destinations` に定義した名前 |
| `path` | `string` | 送信先の URL のまま | URL の末尾に追加する相対パス |
| `method` | `'POST' \| 'PUT' \| 'PATCH'` | `'POST'` | HTTP メソッド |
| `body` | [`Json`](README.md#json) | 空の本文 | 送信する JSON（64 KiB まで） |

`path` には相対パスのみ指定できます。`..` と `#` は使えません。

### 戻り値

実送信時とプレビュー時で構造が異なります。`preview` で判別します。

| 項目 | 実送信時 | プレビュー時 |
| --- | --- | --- |
| `preview` | `false` | `true` |
| `status` | HTTP ステータスコード | `null` |
| `body` | 応答本文または `null` | `null` |

- `if (response.preview) return ...` の後は、実送信の戻り値として型が絞り込まれます。
- 429 を除く 400 番台は、エラーにならず `status` として返ります。成功したかは `status` で確認します。
- `body` は、応答が空・64 KiB 超過・途中で中断した場合は `null` です。

### エラー

| `code` | 発生条件 |
| --- | --- |
| `invalid` | `path` 不正、または `body` が 64 KiB 超過（プレビュー時も対象） |
| `forbidden` | `uses.destinations` に定義のない名前を指定した |
| `temporary` | 実送信時に送信先が未設定、または 429・500 番台・通信エラーが続いた |
| `unknown_result` | 送信時に HTTP ステータスを受け取れず、届いたか確認できない |

`unknown_result` の場合、alpacawork は自動で再送しません。手動で再送する前に受信側を確認し、届いていないと確認できた場合だけ再送します。

## automation.disable

この自動化を無効にし、進行中の実行も停止します。テスト実行時でも実際に無効になります。`run` のみで使えます。

### 呼び出し例

```ts
await context.automation.disable();
```

### 入力

引数なしで呼び出します。

### 戻り値

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `preview` | `boolean` | プレビューなら `true`、実際に無効にした場合は `false` |

### エラー

| `code` | 発生条件 |
| --- | --- |
| `forbidden` | 実行が中止された |
