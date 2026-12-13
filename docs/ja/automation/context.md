# context の操作

`trigger` と `run` は、第2引数の `context` を通じてタスクの参照・作成、自動化のフォルダの読み書き、AI への問い合わせ、送信先への送信などを行います。いずれの操作も `await` で完了を待ちます。

## 操作一覧

| 操作 | 概要 | `trigger` | `run` |
| --- | --- | --- | --- |
| [`tasks.get`](#tasksget) | タスクと最近の記録を取得する | 可 | 可 |
| [`tasks.list`](#taskslist) | 条件に合うタスクを検索する | 可 | 可 |
| [`folder.list`](#folderlist) | 自動化のフォルダのファイル一覧を取得する | 可 | 可 |
| [`folder.get`](#folderget) | 自動化のフォルダのファイルを読む | 可 | 可 |
| [`folder.put`](#folderput) | 自動化のフォルダのファイルを作成・上書きする | 可 | 可 |
| [`folder.edit`](#folderedit) | 自動化のフォルダのファイルを部分編集する | 可 | 可 |
| [`ai.ask`](#aiask) | AI に問い合わせる | 可 | 可 |
| [`destinations.get`](#destinationsget) | 送信先から HTTP GET で取得する | 可 | 可 |
| [`automation.get`](#automationget) | 今日の本番の実行・タスク作成・AI 呼び出し回数を取得する | 可 | 可 |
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
| `z` | `typeof z` | `ai.ask` の応答スキーマを定義するための Zod |

## 操作のエラー

操作が失敗すると `AlpacaworkError` が投げられます。`code` で種別を、`operation` で失敗した操作を判別できます。

| `code` | 意味 | catch しなかった場合 |
| --- | --- | --- |
| `limit` | 上限に達した | `trigger` はスキップ、`run` は中止 |
| `forbidden` | 許可されていない対象または操作 | 失敗 |
| `invalid` | 入力が不正 | 失敗 |
| `conflict` | 書き込み対象が読み取り後に変更された（`expectedDigest` の不一致）、またはテスト実行のフォルダ書き込み時にプレビュー時と内容が変わっていた | 失敗（テスト実行の照合不一致はスキップ） |
| `temporary` | 一時的に利用できない | 失敗 |
| `unknown_result` | 送信時に HTTP ステータスを受け取れず、届いたか確認できない | 失敗 |

`limit` で中止になっても、[自動無効になる失敗](README.md#実行履歴の確認)には数えません。実行が中止された場合は、`AbortError` が投げられることもあります。テスト実行でプレビュー時に読んだフォルダの内容が変わっていた場合、最初のフォルダ書き込みが確定するまでの操作は拒否され（`folder.put`・`folder.edit` は `conflict`、それ以外の操作は `temporary`）、テスト実行はスキップで終わります。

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
| `state` | [`TaskState`](triggers.md#taskstate) | 現在のタスクの状態 |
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
| `state` | [`TaskState`](triggers.md#taskstate) か配列 | すべての状態 | 絞り込むタスクの状態 |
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
| `state` | [`TaskState`](triggers.md#taskstate) | 現在のタスクの状態 |
| `origin` | [`AutomationOrigin`](triggers.md#eventtask-の構造) \| `null` | 作成した自動化。自動化以外なら `null` |

### エラー

| `code` | 発生条件 |
| --- | --- |
| `invalid` | `limit` の範囲外など、入力が不正 |

## 自動化のフォルダ（folder）

実行対象のプロジェクトごとに、この自動化専用のテキストファイル置き場（`automations/<自動化の ID>/`）を読み書きします。実行対象のプロジェクトは、プロジェクトに属する自動化ならそのプロジェクト、どのプロジェクトにも属さない自動化ならイベントのタスクのプロジェクトです。プロジェクトが決まらない実行（プロジェクトに属さない自動化の `schedule`・`signal`）では、`folder.*` はすべて `forbidden` になります。

`folder.*` は `trigger` と `run` の両方で使えます。

- 対象ファイルは UTF-8 のテキストファイルのみです。
- `path` はフォルダからの相対パス（`/` 区切り、深さ3段まで）で指定します。各部分に使える文字は英数字と `.`・`_`・`-` で、`.`・`..` とシンボリックリンクは使えません。拡張子は `.md`・`.txt`・`.json`・`.jsonl`・`.csv` に限られます。
- 上限は1ファイル 64 KiB、1フォルダ 50ファイル・合計 1 MiB です。この制限は、`task file put` やプロジェクトのファイル画面から `automations/<自動化の ID>/` に書くときにも適用されます。
- 人は `task file get`・`task file put` や画面から読み書きできます。タスクの AI のうち書き込みできるのは、この自動化が `tasks.create` で作成したタスクの実行（Run）だけです。同じプロジェクトのほかのタスクの AI は読むだけです。
- プレビュー中の `folder.put`・`folder.edit` は実際のファイルに書かず、そのプレビュー内だけに一時的に反映されます。同じプレビュー内の後続の `folder.get`・`folder.list` からはその内容が読めます。
- `folder.put`・`folder.edit` で `conflict` になった場合は、`folder.get` で最新の状態を読み直してから書き直します。
- プログラムが Node.js の標準機能などで直接行う OS のファイル操作は、これらの制限やプレビュー隔離の対象外です。

### folder.list

自動化のフォルダにある対象テキストファイルの一覧をパス順で取得します。

#### 呼び出し例

```ts
const { location, files } = await context.folder.list();
```

#### 入力

引数なしで呼び出します。

#### 戻り値

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `location` | `FolderLocation \| null` | プロジェクト内のフォルダの場所。保存前の自動化のプレビューでは `null` |
| `files` | `FolderFile[]` | フォルダ内のテキストファイル一覧（パス順） |

`location`（`FolderLocation`）の項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `projectId` | `string` | 実行対象のプロジェクト ID（例 `P1`） |
| `path` | `string` | プロジェクト内のフォルダパス（例 `automations/A1`） |

`files` の各要素（`FolderFile`）の項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `path` | `string` | フォルダからの相対パス |
| `bytes` | `number` | ファイルサイズ（バイト） |
| `digest` | `string` | 内容の SHA-256 ダイジェスト |
| `updatedAt` | `string` | 最終更新時刻 |

#### エラー

| `code` | 発生条件 |
| --- | --- |
| `forbidden` | 実行対象のプロジェクトが決まらない、またはシンボリックリンクを含む |
| `temporary` | 別の書き込みが確定待ち、またはテスト実行でプレビュー時からフォルダが変わっていたなど、一時的に読めない |

### folder.get

自動化のフォルダ内のテキストファイルを1件読みます。

#### 呼び出し例

```ts
const file = await context.folder.get({ path: 'memory.md' });
```

#### 入力

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `path` | `string` | 必須 | フォルダからの相対パス |

#### 戻り値

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `path` | `string` | 指定した相対パス |
| `content` | `string \| null` | 本文。ファイルがなければ `null` |
| `digest` | `string \| null` | 内容の SHA-256 ダイジェスト。ファイルがなければ `null` |

#### エラー

| `code` | 発生条件 |
| --- | --- |
| `invalid` | `path` が規則に合わない、または UTF-8 テキストではない |
| `forbidden` | 実行対象のプロジェクトが決まらない、またはシンボリックリンクを含む |
| `limit` | ファイルが 64 KiB を超えている |
| `temporary` | 別の書き込みが確定待ち、またはテスト実行でプレビュー時からフォルダが変わっていたなど、一時的に読めない |

### folder.put

自動化のフォルダ内のテキストファイルを作成または上書き保存します。`expectedDigest` で現在の内容と照合して保存します。

#### 呼び出し例

```ts
const current = await context.folder.get({ path: 'notes.md' });
const saved = await context.folder.put({
  path: 'notes.md',
  content: '# Notes\n',
  expectedDigest: current.digest,
});
```

#### 入力

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `path` | `string` | 必須 | フォルダからの相対パス |
| `content` | `string` | 必須 | 保存する UTF-8 テキスト（64 KiB まで） |
| `expectedDigest` | `string \| null` | 必須 | 事前に読んだ `digest`。新規作成は `null`（省略不可） |

#### 戻り値

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `path` | `string` | 保存した相対パス |
| `bytes` | `number` | 保存したバイト数 |
| `digest` | `string` | 保存後の SHA-256 ダイジェスト |
| `preview` | `boolean` | プレビューなら `true`、実際に保存した場合は `false` |

#### エラー

| `code` | 発生条件 |
| --- | --- |
| `conflict` | `expectedDigest` が現在のファイルと一致しない（新規作成時にすでに存在する、または読み取り後に変更された）、またはテスト実行でプレビュー時からフォルダが変わっていた |
| `invalid` | `path` や入力が規則に合わない |
| `limit` | 1ファイル 64 KiB、1フォルダ 50ファイル、または合計 1 MiB を超える |
| `forbidden` | 実行対象のプロジェクトが決まらない、またはシンボリックリンクなど許可されないパス |
| `temporary` | 別の書き込みが確定待ちなど、一時的に保存できない |

### folder.edit

既存のテキストファイルに対して、複数の部分置換を上から順に適用し、すべて通ったときだけ1回で保存します。途中で失敗した場合は何も書き込みません。

#### 呼び出し例

```ts
const current = await context.folder.get({ path: 'notes.md' });
if (current.digest !== null) {
  await context.folder.edit({
    path: 'notes.md',
    expectedDigest: current.digest,
    edits: [
      { oldText: 'Status: open', newText: 'Status: done' },
      { oldText: '', newText: '\n- Checked\n' },
    ],
  });
}
```

#### 入力

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `path` | `string` | 必須 | フォルダからの相対パス |
| `expectedDigest` | `string` | 必須 | 事前に読んだ `digest`（`null` 不可。新規作成は `folder.put` を使う） |
| `edits` | `FolderEdit[]` | 必須 | 順番に適用する編集の配列（1〜20件、`oldText` と `newText` の合計 64 KiB まで） |

`edits` の各要素（`FolderEdit`）の項目です。

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `oldText` | `string` | 必須 | 前の編集を適用した後の本文に1回だけ現れる文字列。空文字 `""` なら末尾に追記する |
| `newText` | `string` | 必須 | 置換後の文字列、または末尾に追記する文字列 |

#### 戻り値

[`folder.put`](#folderput) と同じ `FolderWrite`（`path`・`bytes`・`digest`・`preview`）を返します。

#### エラー

| `code` | 発生条件 |
| --- | --- |
| `conflict` | `expectedDigest` が現在のファイルと一致しない（ファイルが存在しない場合も含む）、またはテスト実行でプレビュー時からフォルダが変わっていた |
| `invalid` | 空でない `oldText` が見つからない、または2回以上現れる。`path` や入力が規則に合わない |
| `limit` | 編集が20件超、`edits` 合計が 64 KiB 超、適用途中の本文が 64 KiB 超、またはフォルダ上限超過 |
| `forbidden` | 実行対象のプロジェクトが決まらない、またはシンボリックリンクなど許可されないパス |
| `temporary` | 別の書き込みが確定待ちなど、一時的に保存できない |

## ai.ask

`config.uses.ai` に定義した AI に問い合わせます。既定ではツールなしで、1回の上限は30秒です。`folder: true` を指定すると、この自動化のフォルダの4操作（`list`・`get`・`put`・`edit`）だけを AI に渡します。`trigger` と `run` の両方で使えます。

### 呼び出し例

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
| `ai` | `string` | 必須 | `uses.ai` に定義した AI の名前 |
| `prompt` | `string` | 必須 | AI への指示（4 KiB まで） |
| `data` | [`Json`](README.md#json) | なし | 指示ではなく参考情報として渡す JSON |
| `folder` | `boolean` | `false` | `true` にすると、この自動化のフォルダの4操作だけを AI に渡す |
| `schema` | `z.ZodType` | 文字列で受ける | JSON Schema に変換できる `context.z` のスキーマ |

- `uses.ai` で Claude を選び、`model` と `effort` を指定する必要があります。
- `prompt` と `data` を合わせた JSON は 16 KiB までです。
- `folder: true` の制限と挙動は次のとおりです。
  - ほかのファイル、コマンド、ネットワーク、ほかのタスクには触れられません。
  - 時間上限は、現在の段の残り時間から2秒を引いた値と45秒の短い方です。開始前に残り10秒未満となった場合は起動せず `temporary` になります。書き込み前に時間切れになった内容はフォルダに残りません。
  - 起動時の確認に無害な1往復を行い、その所要時間と費用も時間上限と AI の利用料に含まれます。
  - 1回の呼び出しの上限は、AI とのやり取り8往復、ツール呼び出し12回、出力 2 MiB までです。`aiCallsPerDay` では通常の呼び出しと同じく1回として数えます。
  - 二重書き込みを防ぐため、応答が `schema` に一致しなくても再質問せず `invalid` を投げます。
  - 実行対象のプロジェクトが決まらない実行では `forbidden` になります。
  - プレビュー中は、AI がツールで書いた内容もそのプレビュー内だけに一時的に反映されます。

### 戻り値

AI の応答そのものを返します。`schema` を省略した場合は文字列、指定した場合は `schema` で検証済みの値を返します。

### エラー

| `code` | 発生条件 |
| --- | --- |
| `forbidden` | `uses.ai` に定義のない名前を指定した、または `folder: true` で実行対象のプロジェクトが決まらない |
| `invalid` | 16 KiB 超過、設定・スキーマ不正、応答がスキーマに一致しない |
| `limit` | `aiCallsPerDay` など1日の上限に達した |
| `temporary` | AI が利用できない、時間切れ（通常30秒、`folder: true` は最大45秒または残り10秒未満）、または往復・出力上限の超過 |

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

## automation.get

この自動化の当日の本番利用回数（`config.timezone` 基準）を取得します。プレビューとテスト実行は数えません。重い処理や `run` へ進む前に、上限判定と同じ数で到達状況を確認できます。`trigger` と `run` の両方で使えます。

### 呼び出し例

```ts
const { today } = await context.automation.get();
if (today.tasksCreated >= 3) {
  return { run: false, reason: 'Daily task limit reached.' };
}
```

### 入力

引数なしで呼び出します。

### 戻り値

`today` オブジェクトを含む結果を返します。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `today.runs` | `number` | 当日に本番で `run` を開始した回数（`limits.perDay` と同じ数え方） |
| `today.tasksCreated` | `number` | 当日に実行対象のプロジェクトで本番の `tasks.create` が確定した件数（`limits.tasksPerDay` と同じ数え方） |
| `today.aiCalls` | `number` | 当日に本番で `ai.ask` を呼んだ回数（`limits.aiCallsPerDay` と同じ数え方） |

### エラー

| `code` | 発生条件 |
| --- | --- |
| `forbidden` | 実行が中止された |

## tasks.create

タスクを1件作成し、AI に作業を依頼します（`request: false` で作成のみも可）。`run` のみで使えます。

使うには `config.limits.tasksPerRun` に1以上を指定します（1日の上限を設ける場合は `config.limits.tasksPerDay` も指定します）。`includeAutomated: true` とは併用できません。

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
| `limit` | `tasksPerRun` または `tasksPerDay` の上限に達した |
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
