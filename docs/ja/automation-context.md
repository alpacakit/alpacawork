# context の操作

`trigger` と `run` の関数は、2つめの引数 `context` で操作をします。タスクを読む・作る、AI に聞く、送信先へ送る、などです。どの操作も `await` で結果を待ちます。

## 操作の一覧

| 操作 | すること | `trigger` | `run` |
| --- | --- | --- | --- |
| [`tasks.get`](#tasksget) | タスクと最近の記録を読む | 使える | 使える |
| [`tasks.list`](#taskslist) | 条件に合うタスクを探す | 使える | 使える |
| [`ai.ask`](#aiask) | AI に問い合わせる | 使える | 使える |
| [`destinations.get`](#destinationsget) | 送信先から読む | 使える | 使える |
| [`tasks.create`](#taskscreate) | タスクを作り、AI に頼む | 使えない | 使える |
| [`tasks.comment`](#taskscomment) | タスクにコメントを書く | 使えない | 使える |
| [`destinations.send`](#destinationssend) | 送信先へ JSON を送る | 使えない | 使える |
| [`automation.disable`](#automationdisable) | この自動化を無効にする | 使えない | 使える |

時刻の項目はすべて ISO 8601（UTC）の文字列です。

## context のほかの項目

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `preview` | `boolean` | プレビューの中なら `true` |
| `triggerData` | [`Json`](automations.md#json) | `trigger` が返した `data`。無ければ `null`（`run` だけ） |
| `abortSignal` | `AbortSignal` | 止められたか時間切れのときに中止を知らせる |
| `z` | `typeof z` | `ai.ask` の答えの形を書くための Zod |

## 操作のエラー

操作が失敗すると、`AlpacaworkError` が投げられます。`code` で種類を、`operation` で失敗した操作を見分けます。

| `code` | 意味 | catch しなかったとき |
| --- | --- | --- |
| `limit` | 上限に達した | `trigger` はスキップ、`run` は中止になる |
| `forbidden` | 許されていない相手や操作 | 失敗になる |
| `invalid` | 入力が正しくない | 失敗になる |
| `temporary` | 一時的に使えない | 失敗になる |
| `unknown_result` | 送信時に HTTP ステータスを受け取れず、届いたか確認できない | 失敗になる |

`limit` で中止になっても、[自動無効になる失敗](automations.md#動いた後に確かめる)には数えません。実行が中止されたときは、`AbortError` が投げられることもあります。

429 や 500 番台など、やり直せる通信の失敗は、初回を含め最大3回・全体で60秒まで自動でやり直します。`destinations.send` で届いたか確認できないときは、やり直さず `unknown_result` を投げます。

`AlpacaworkError` は型だけなので、`import type` で取り込みます。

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

自動化のプロジェクト内のタスクと最近の記録を読みます。プロジェクトに属さない自動化では、タスクのイベントならそのタスクのプロジェクト、それ以外は全体が対象です。`trigger` でも `run` でも使えます。

### 呼び出しの例

```ts
const task = await context.tasks.get({ taskId: event.task.id });
```

### 入力

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `taskId` | `string` | 必須 | 読むタスクの ID（例 `T12`） |

### 戻り値

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | タスクの ID。プレビューで作ったものは `preview-1` など |
| `title` | `string` | タスクの題 |
| `state` | [`TaskState`](automation-triggers.md#taskstate) | 今のタスクの状態 |
| `userRequested` | `boolean` | あなたが直接頼んだタスクか |
| `origin` | [`AutomationOrigin`](automation-triggers.md#eventtask-の中身) \| `null` | 作った自動化。自動化以外なら `null` |
| `records` | `TaskRecord[]` | 最近の記録（新しい順に50件まで） |
| `skills` | `TaskSkills \| null` | 使ったスキル。未集計なら `null` |
| `preview` | `boolean` | プレビューで作った仮のタスクなら `true` |

`records` の各要素（`TaskRecord`）の項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `at` | `string` | 記録された時刻 |
| `by` | `'human' \| 'ai' \| 'automation'` | 記録を書いた相手 |
| `kind` | `string` | 記録の種類 |
| `title` | `string` | 記録の題。無ければ空文字 |
| `description` | `string` | 記録の本文（16 KiB まで） |
| `truncated` | `boolean` | `description` を 16 KiB で切ったか |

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
| `complete` | `boolean` | すべての実行の集計が終わっているか |

### エラー

| `code` | 起きるとき |
| --- | --- |
| `forbidden` | タスクが無い、または範囲外のプロジェクト |
| `invalid` | 入力の形が正しくない |

## tasks.list

アーカイブしていないタスクから、条件に合うものを新しい順に探します。対象範囲は `tasks.get` と同じで、引数なしでも呼べます。`trigger` でも `run` でも使えます。

### 呼び出しの例

```ts
const { tasks } = await context.tasks.list({ state: 'waiting', limit: 10 });
```

### 入力

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `createdByThis` | `boolean` | `false` | この自動化が作ったタスクだけにするか |
| `title` | `string` | 絞らない | 完全一致で探すタスクの題 |
| `state` | [`TaskState`](automation-triggers.md#taskstate) か配列 | すべての状態 | 絞り込むタスクの状態 |
| `since` | `string` | 絞らない | この時刻より後のタスク（ISO 8601、UTC） |
| `createdToday` | `boolean` | `false` | 今日作られたタスクだけ（`config.timezone` 基準） |
| `limit` | `number` | `20` | 返す件数の上限（1〜100） |

### 戻り値

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `tasks` | `TaskListItem[]` | 条件に合うタスクの一覧（新しい順） |

`tasks` の各要素（`TaskListItem`）の項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | タスクの ID（例 `T12`） |
| `title` | `string` | タスクの題 |
| `state` | [`TaskState`](automation-triggers.md#taskstate) | 今のタスクの状態 |
| `origin` | [`AutomationOrigin`](automation-triggers.md#eventtask-の中身) \| `null` | 作った自動化。自動化以外なら `null` |

### エラー

| `code` | 起きるとき |
| --- | --- |
| `invalid` | `limit` の範囲外など、入力が正しくない |

## ai.ask

`config.uses.ai` に書いた AI に、ツールなしで問い合わせます。1回の呼び出しの上限は30秒です。`trigger` でも `run` でも使えます。

### 呼び出しの例

```ts
const answer = await context.ai.ask({
  ai: 'investigator',
  prompt: 'Is this failure caused by a network timeout?',
  data: { description: event.description },
  schema: context.z.object({ isTimeout: context.z.boolean() }),
});
```

### 入力

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `ai` | `string` | 必須 | `uses.ai` に書いた AI の名前 |
| `prompt` | `string` | 必須 | AI への指示（4 KiB まで） |
| `data` | [`Json`](automations.md#json) | なし | 指示ではなく参考として渡す JSON |
| `schema` | `z.ZodType` | 文字列で受ける | JSON Schema に変換できる `context.z` のスキーマ |

- `uses.ai` で Claude を選び、`model` と `effort` を指定する必要があります。
- `prompt` と `data` を合わせた JSON は 16 KiB までです。

### 戻り値

AI の答えそのものを返します。`schema` が無ければ文字列、あれば `schema` に沿った検証済みの値です。

### エラー

| `code` | 起きるとき |
| --- | --- |
| `forbidden` | `uses.ai` に無い名前を指した |
| `invalid` | 16 KiB 超、設定・スキーマ不正、返答が形に合わない |
| `limit` | `aiCallsPerDay` など1日の上限に達した |
| `temporary` | AI が使えない、または30秒で時間切れ |

## destinations.get

`config.uses.destinations` に書いた送信先へ HTTP GET で読み込みます。`trigger` でも `run` でも使えます。

### 呼び出しの例

```ts
const response = await context.destinations.get({
  to: 'statusApi',
  path: 'v1/health',
});
```

### 入力

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `to` | `string` | 必須 | `uses.destinations` に書いた名前 |
| `path` | `string` | 送信先の URL のまま | URL の後ろに足す相対パス |

`path` は相対パスだけです。`..` と `#` は使えません。

### 戻り値

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `status` | `number` | HTTP ステータスコード |
| `body` | `string \| null` | 応答の本文（64 KiB まで）。空・超過・中断なら `null` |

429 を除く 400 番台は、エラーにならず `status` で返ります。

### エラー

| `code` | 起きるとき |
| --- | --- |
| `invalid` | `path` が決まりに合わない |
| `forbidden` | `uses.destinations` に無い名前を指した |
| `temporary` | 送信先が未設定、または 429・500 番台・通信失敗が続いた |

## tasks.create

タスクを1件作り、必要なら AI に仕事を頼みます。`run` でだけ使えます。

使うには `config.limits.tasksPerRun` に1以上を書きます。`includeAutomated: true` とは併用できません。

### 呼び出しの例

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
| `title` | `string` | 必須 | 新しいタスクの題 |
| `instruction` | `string` | `request: false` だけ任意 | AI への依頼の本文（160 KiB まで、依頼時は空白不可） |
| `ai` | `string` | `request: false` だけ任意 | `uses.ai` に書いた AI の名前 |
| `request` | `boolean` | `true` | 作ってすぐ AI に頼むか |
| `awaitReview` | `boolean` | `false` | 終わったら確認待ちにするか |
| `urgent` | `boolean` | `false` | 急ぎの依頼にするか（テストでは無視） |
| `data` | [`Json`](automations.md#json) | なし | タスクに添える参考の JSON（64 KiB まで） |

`request: false` にすると、AI を置かずにタスクだけ作ります。プロジェクトに属さない自動化の `schedule`・`signal` では作れません。

### 戻り値

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | 作ったタスクの ID。プレビューでは `preview-1` など |
| `preview` | `boolean` | プレビューなら `true`、本当に作ったら `false` |

### エラー

| `code` | 起きるとき |
| --- | --- |
| `limit` | `tasksPerRun` の上限に達した |
| `forbidden` | `uses.ai` に無い名前を指した |
| `invalid` | プロジェクトが無い、または入力が上限や決まりに合わない |
| `temporary` | 指定した AI が使えない |

## tasks.comment

きっかけのタスク、またはこの自動化が作ったタスクにコメントを書きます。`run` でだけ使えます。

### 呼び出しの例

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
| `taskId` | `string` | 必須 | コメントを書くタスクの ID |
| `title` | `string` | 必須 | コメントの題 |
| `description` | `string` | 必須 | コメントの本文（16 KiB まで） |

### 戻り値

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `at` | `string` | 記録した時刻 |
| `preview` | `boolean` | プレビューなら `true`、本当に書いたら `false` |

### エラー

| `code` | 起きるとき |
| --- | --- |
| `forbidden` | 対象のタスクが無い、または関係のないタスク |
| `invalid` | 入力が上限や決まりに合わない |

## destinations.send

`config.uses.destinations` に書いた送信先へ、JSON を送ります。`run` でだけ使えます。署名鍵を付けない送信先は、画面でも登録できます（[作ってから有効にするまで](automations.md#作ってから有効にするまで)）。署名鍵付きの登録と、送信先の条件・署名の仕組みは [外から呼ぶ・外へ送る](automation-integrations.md#自動化から外へ送る) にあります。

### 呼び出しの例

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
| `to` | `string` | 必須 | `uses.destinations` に書いた名前 |
| `path` | `string` | 送信先の URL のまま | URL の後ろに足す相対パス |
| `method` | `'POST' \| 'PUT' \| 'PATCH'` | `'POST'` | HTTP のメソッド |
| `body` | [`Json`](automations.md#json) | 空の本文 | 送る JSON（64 KiB まで） |

`path` は相対パスだけです。`..` と `#` は使えません。

### 戻り値

送ったときと、プレビューのときで形が違います。`preview` で見分けます。

| 項目 | 送ったとき | プレビューのとき |
| --- | --- | --- |
| `preview` | `false` | `true` |
| `status` | HTTP ステータスコード | `null` |
| `body` | 応答の本文か `null` | `null` |

- `if (response.preview) return ...` の後は、実送信の戻り値として型が絞られます。
- 429 を除く 400 番台は、エラーにならず `status` で返ります。成功したかは `status` で確かめます。
- `body` は、応答が空・64 KiB 超・途中で中断したときは `null` です。

### エラー

| `code` | 起きるとき |
| --- | --- |
| `invalid` | `path` 不正、または `body` が 64 KiB 超（プレビューも） |
| `forbidden` | `uses.destinations` に無い名前を指した |
| `temporary` | 実送信で未設定、または 429・500 番台・通信失敗が続いた |
| `unknown_result` | 送信時に HTTP ステータスを受け取れず、届いたか確認できない |

`unknown_result` のときは、相手側で届いたかを確かめてから送り直します。

## automation.disable

この自動化を無効にし、進行中の実行も止めます。テストからでも本当に無効になります。`run` でだけ使えます。

### 呼び出しの例

```ts
await context.automation.disable();
```

### 入力

引数なしで呼びます。

### 戻り値

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `preview` | `boolean` | プレビューなら `true`、本当に無効にしたら `false` |

### エラー

| `code` | 起きるとき |
| --- | --- |
| `forbidden` | 実行が止められた |
