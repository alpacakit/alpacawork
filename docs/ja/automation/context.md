# context の操作

`condition` と `run` は、第2引数のコンテキスト（このページの例では `aw` と表記。型は `ConditionContext`・`RunContext`）を通じてタスクの参照・作成・依頼、AI の実行、記憶フォルダの読み書き、送信先への送信などを行います。いずれの操作も `await` で完了を待ちます。

タスク・Run・コーディネーターの操作は、外部プログラム向け [SDK（`AlpacaworkClient`）](sdk.md) と基本の名前・戻り値が共通です（一部の引数の違いは [自動化の中（context）との違い](sdk.md#自動化の中contextとの違い)）。

## ID の渡し方

すべての操作で、ID の扱い方は次の3つで統一されています。

| 決まり | 例 |
| --- | --- |
| 引数の ID は `〜Id` | `taskId`・`runId`・`projectId` |
| 書く操作は ID を返す | `const { taskId, runId } = await aw.tasks.createAndRequest(...)` |
| 読む操作はオブジェクトを返す | `const { task } = await aw.tasks.get({ taskId })`（ID は `task.id`） |

`event.task.id` と `event.run.id` は、そのまま `taskId`・`runId` に渡せます。時刻の項目はすべて ISO 8601（UTC）の文字列です。

## 操作一覧

「条件つき」の対象範囲や必要な設定は、[権限と上限](#権限と上限) と各操作の節にあります。

| 操作 | 概要 | `condition` | `run` | 待つ範囲 |
| --- | --- | --- | --- | --- |
| [`tasks.create`](#taskscreate) | タスクを作成する（依頼しない） | 不可 | 可 | 待たない |
| [`tasks.request`](#tasksrequest) | タスクへ作業を依頼する | 不可 | 条件つき | 受付まで |
| [`tasks.createAndRequest`](#taskscreateandrequest) | タスクを作成してすぐ依頼する（1回の保存） | 不可 | 可 | 受付まで |
| [`tasks.wait`](#taskswait) | `task.waitingFor` が `'ai'` でなくなるまで待つ | 可 | 可 | AI の番が終わるまで |
| [`tasks.comment`](#taskscomment) | タスクにコメントを記録する | 不可 | 条件つき | 待たない |
| [`tasks.stop`](#tasksstop) | タスクと配下の子タスク・実行中 Run を止める | 不可 | 条件つき | 待たない |
| [`tasks.get`](#tasksget) | タスクの詳細を取得する | 可 | 可 | 待たない |
| [`tasks.list`](#taskslist) | 条件に合うタスクを一覧取得する | 可 | 可 | 待たない |
| [`runs.get`](#runsget) | AI の実行（Run）の状態と最後の返答を取得する | 可 | 可 | 待たない |
| [`agent.run`](#agentrun) | タスクを作らずに AI を動かし、返答を待つ | 可 | 可 | AI の返答まで |
| [`coordinator.getContext`](#coordinatorgetcontext) | コーディネーターのメモとその後の発言を読む | 条件つき | 条件つき | 待たない |
| [`coordinator.run`](#coordinatorrun) | コーディネーターとして AI を動かし、要ればタスクを作って依頼する | 不可 | 条件つき | コーディネーター役の返答まで |
| [`folder.list`](#folderlist) | 記憶フォルダのファイル一覧を取得する | 可 | 可 | 待たない |
| [`folder.get`](#folderget) | 記憶フォルダのテキストファイルを読む | 可 | 可 | 待たない |
| [`folder.put`](#folderput) | 記憶フォルダのファイルを照合つきで保存する | 可 | 可 | 待たない |
| [`folder.edit`](#folderedit) | 記憶フォルダのファイルを照合つきで部分編集する | 可 | 可 | 待たない |
| [`destinations.get`](#destinationsget) | 送信先から HTTP GET で取得する | 可 | 可 | HTTP 応答まで（60秒まで） |
| [`destinations.send`](#destinationssend) | 送信先へ JSON を送信する | 不可 | 可 | HTTP 応答まで（60秒まで） |
| [`automation.get`](#automationget) | 当日の実行回数・タスク作成数・AI 呼び出し数を取得する | 可 | 可 | 待たない |
| [`automation.disable`](#automationdisable) | この自動化を無効にする | 不可 | 可 | 待たない |

利用者あての問いに答える `tasks.answer` は人の判断操作のため自動化からは呼べず、外部 SDK のみにあります（[SDK（ベータ）](sdk.md)）。

## agent.run と coordinator.run の使い分け

自動化から AI を直接動かす口は2つあります。用途が異なるため、目的に合わせて選びます。

| 点 | `agent.run` | `coordinator.run` |
| --- | --- | --- |
| 目的 | **AI に答えさせるだけ**（抽出・分類・判定・要約）。タスク作成や記憶の保存は自動化のコードが行う | **画面のコーディネーターと同じ指示とプロジェクト方針で判断し、必要なら AI 自身がタスクを作って依頼する** |
| AI が読むもの | `prompt` と `data` のみ（`coordinator.md` やプロジェクト方針は読まない） | 画面のコーディネーターと同じ起動指示（`coordinator.md`・メモとその後の利用者発言）・プロジェクト方針・`prompt`・`data` |
| AI ができる操作 | alpacawork の参照のみ（書く操作はすべて拒否） | 対象プロジェクト直下のタスク作成・依頼・コメントのみ（詳しくは [`coordinator.run`](#coordinatorrun)） |
| 呼べる場所 | `condition`・`run` | `run` のみ |
| 必要な設定 | なし（`ai` を指定する場合は `config.uses.ai`） | `config.uses.coordinator: true` と `config.limits.tasksPerRun`（1以上） |
| 構造化出力（`schema`） | 対応（`aw.z` で型付き JSON を受ける） | なし（`reply` と `taskIds`・`refusedByLimit` が返る） |
| 画面の会話への影響 | **画面のコーディネーターの会話には入らない** | **画面のコーディネーターの会話には入らない**（作ったタスクはプロジェクト直下に通常どおり表示される） |
| プレビューでの動き | 実際に AI が動く | AI は動かず仮の結果を返す |
| 軽さ | 軽い（定型の判定に向く） | 毎回新しい会話で `coordinator.md` と方針を読む |

- 「コーディネーターのメモや最近の利用者の発言を踏まえて判断したいが、タスクの作成条件や担当 AI はコードで決めたい」場合は、`coordinator.getContext()` で読んだ内容を `agent.run` の `data` に渡し、返答を見てコードから `tasks.createAndRequest` を呼びます（[見本 2](#見本-2-知らせを仕分けして必要なときだけタスクにする)）。
- どちらもタスクの Run とは別の、ワークスペース全体で同時 4 つの AI 実行枠を分け合います。同じ回の中では、`agent.run` は同時 2 つずつ、`coordinator.run` は 1 つずつ順番に動きます（枠待ち時間と `timeoutMs` の扱いは [第2引数（オプション）](#第2引数オプション)）。どちらの Run もタスクの Run 欄には出ず、実行中のみ Run 一覧に表示されます。返答は `runs.get` で読めます。

## context のプロパティと第2引数

### プロパティ

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `preview` | `boolean` | プレビュー実行中なら `true` |
| `conditionData` | [`Json`](README.md#json) | `condition` が返した `data`。なければ `null`（`run` のみ） |
| `abortSignal` | `AbortSignal` | 中止または時間切れを通知するシグナル |
| `z` | `typeof z` | `agent.run` の `schema` を定義するための Zod（Zod v4） |

### 第2引数（オプション）

すべての操作の第2引数に、その呼び出しに効くオプションを渡せます。

```ts
await aw.tasks.wait({ taskId }, { timeoutMs: 5 * 60_000, abortSignal });
```

| 項目 | 型 | 省略時 | 説明 |
| --- | --- | --- | --- |
| `timeoutMs` | `number` | その場所の残り時間（**`tasks.wait` のみ必須**） | 呼び出しの制限時間（ミリ秒）。過ぎると `timeout` |
| `abortSignal` | `AbortSignal` | 自動化が止められたときに自動中断 | 途中でやめると `aborted` |

- `tasks.wait`・`agent.run`・`coordinator.run` で指定した `timeoutMs` がその場所の残り時間より長い場合や、`agent.run`・`coordinator.run` で `timeoutMs` を省略した場合は、残り時間の 5 秒前に `timeout` になります（catch して結果を返して終了できます）。
- `agent.run`・`coordinator.run` で AI 実行枠の空きを待つ時間は、1 回の呼び出し全体で合計最大 60 秒です（`coordinator.run` で次の AI へ移った場合も合算し、超えると `timeout` になります）。
  - `timeoutMs` を省略した場合: 枠待ち時間はその場所の残り時間に数えず、AI が動き出してから残り時間の 5 秒前まで待ちます。
  - `timeoutMs` を明示した場合: 枠待ち時間も含めて `timeoutMs` で打ち切ります。

## 権限と上限

### タスクに対する権限

| 相手のタスク | 読む（`get`・`list`・`wait`・`runs.get`） | `tasks.comment` | `tasks.request`・`tasks.stop` |
| --- | --- | --- | --- |
| この自動化が直接作ったタスク（プロジェクト直下） | 可 | 可 | 可（下の状態を除く） |
| その下の子タスク・イベントの元になったタスク | 可 | 可 | 不可（`forbidden`） |
| 同じプロジェクトのほかのタスク | 可 | 不可（`forbidden`） | 不可（`forbidden`） |
| ほかのプロジェクトのタスク | 不可（`not_found`。全プロジェクト向けの自動化は可） | 不可 | 不可 |

次の状態のタスクには自動化から `tasks.request` を送れず `conflict` になります（事前に `task.canRequest` で確認できます）。

- 利用者あての問いが開いている、または利用者の確認待ち（人の判断待ちを自動化が閉じないため）
- 保留中、中止済み、またはアーカイブ済み
- 責任者の会話（Run）が人の確認待ち（`needs_review`）
- `awaitReview: true` で作ったタスクが失敗した状態（やり直すかは利用者が決めるため）

確認待ち・`awaitReview: true` の失敗・アーカイブ済みでは、`tasks.stop` も `conflict` になります。

プレビュー時の読み込み範囲や仮の結果の扱いは [プレビューとテストの違い](README.md#プレビューとテストの違い) を参照してください。

### projectId・ai などを省略したときの決まり

| 引数 | 省略したとき |
| --- | --- |
| `projectId`（プロジェクトに属する自動化） | その自動化のプロジェクト。別のプロジェクトを指定すると `forbidden` |
| `projectId`（全プロジェクト向けの自動化、タスクのイベント） | イベントのタスクのプロジェクト |
| `projectId`（全プロジェクト向けの自動化、`schedule`・`signal`） | `tasks.list` は全プロジェクト。`tasks.create`・`tasks.createAndRequest`・`agent.run`・`coordinator.run`・`folder.*` は省略不可（`invalid`） |
| `ai`（責任者がいないタスクへの依頼・`agent.run`） | 設定画面のタスク用「AI の並び」 |
| `ai`（`coordinator.run`） | 画面のコーディネーターと同じ AI の並び |
| `ai`（責任者がいるタスクへの `tasks.request`） | 書かない（その責任者の AI のまま動く。指定すると `invalid`） |
| `awaitReview` | `false`（終わったらそのまま `done`。`true` で利用者の確認待ちになる） |
| `urgent` | `false`（`true` で空きが少ないときも予備の枠で先に動く。テスト時は無視） |
| `data` | 資料なし |

- 自動化の中で指定する `ai` は、`config.uses.ai` に定義した名前です。`tasks.request`・`tasks.createAndRequest`・`coordinator.run` では配列（例 `['worker', 'backup']`）も渡せ、上限に当たると次へ移り、配列の末尾で止まります（設定画面の並びへは移りません）。`agent.run` は 1 つのみです。
- `data` は指示ではなく参考資料として渡ります。タスクの依頼に付けた `data` は依頼ごとに保存され、責任者は `alpacawork automation input` コマンドで読みます（依頼文の末尾に `alpacawork automation input --task <taskId> --request <requestId>` の案内 1 行が自動で付き、160 KiB の上限に数えます）。

## 操作のエラー

操作が失敗すると `AlpacaworkError` が投げられます。自動化の中では型定義のみのため、`import type` で取り込みます。

```ts
import type { AlpacaworkError } from 'alpacawork';
```

| プロパティ | 型 | 説明 |
| --- | --- | --- |
| `code` | `string` | 下表の9種類のエラー種別 |
| `operation` | `string` | 失敗した操作名（例 `'tasks.request'`） |
| `opId` | `string \| null` | 自動化の中では常に `null` |
| `detail` | [`Json`](README.md#json) \| `null` | サーバーや実行時の補足情報（例 `{ reason: 'task_held' }`） |

| `code` | 意味 | catch しなかった場合と次の一手 |
| --- | --- | --- |
| `invalid` | 引数・形式・応答スキーマが合わない | 失敗。`agent.run` は `detail.phase`（`'input'` か `'output'`）を見る |
| `not_found` | その ID の対象が存在しない、または見えない | 失敗。ID と対象範囲を確認する |
| `forbidden` | 見えるが、その操作は許されていない | 失敗。呼ぶ場所（`condition`/`run`）・相手・`config.uses` を見直す |
| `conflict` | 今の状態ではできない、または読んだ後に変わった | 失敗。`tasks.get` や `folder.get` で読み直して決め直す |
| `limit` | 自動化の上限（`tasksPerRun`・`aiCallsPerDay` など）に達した | `condition` はスキップ、`run` は中止（[自動無効になる失敗](README.md#実行履歴の確認)に数えない） |
| `temporary` | 一時的に利用できない（`detail.reason`: `'unreachable'`・`'no_ai'`・`'ai_limit_after_write'` など） | 失敗。後でやり直す。`coordinator.run` は `detail.taskIds` を確認する |
| `unknown_result` | 書く操作を送ったが結果が分からない | 失敗。作り直さず・`tasks.stop` せず、読んで確認する（下を参照） |
| `timeout` | `timeoutMs` または残り時間に達した | 失敗。`tasks.wait` なら仕事は継続中。`agent.run`・`coordinator.run` は AI が停止済み |
| `aborted` | `abortSignal` または手動中止でやめた | 中止。`tasks.wait` なら仕事は継続中 |

- **`agent.run` の `invalid`**: `detail.phase === 'input'` なら AI は動いていません。`detail.phase === 'output'` なら AI が動いた後に返答が `schema` に合わず失敗しています（`detail.runId` で返答を読めます。ツールを使った後の可能性があるため、やり直す前に確認します）。
- **`coordinator.run` で動き始めた後の失敗**: どの `code` でも `detail.runId` と `detail.taskIds`（それまでに作成・依頼されたタスク）が入ります。作成済みのタスクは残るため、やり直す前に `detail.taskIds` を確認します。動く前の失敗には入りません。
- **`unknown_result` の確認**: タスク作成時は `tasks.list({ createdByThis: true, title })`、既存タスクへの依頼時は `tasks.get` の `lastRun` で確認してから判断します。`destinations.send` は送信先側で確認します（自動再送しません）。
- `destinations.get`・`destinations.send` の 429 や 500 番台など再送可能な通信エラーは、初回を含め最大3回、全体で60秒まで自動で再送します。

## 戻り値の共通型

### Task と TaskDetail

`tasks.list` は `Task` の配列を、`tasks.get` と `tasks.wait` は `TaskDetail` を返します。

```ts
type Task = {
  id: string;                 // 'T12'。プレビューでは 'preview-1'
  projectId: string;          // 'P1'
  parentId: string | null;    // 親タスク ID。プロジェクト直下は null
  title: string;
  state: 'todo' | 'doing' | 'waiting' | 'done' | 'error' | 'stopped'; // waiting は確認待ち
  held: boolean;              // 人が保留にしているか
  waitingFor: 'ai' | 'answer' | 'review' | null; // 今だれの番か（下表）
  userRequested: boolean;     // awaitReview: true で作ったタスクも true
  origin: { automationId: string; name: string; runNumber: number } | null; // 子タスクにも引き継がれる
  createdAt: string;
  updatedAt: string;          // 記録のほか、タイトル・親・値の変更でも更新
  preview: boolean;           // プレビューの仮タスクか
};

type TaskDetail = Task & {
  owner: { agent: string; model: string | null; effort: string | null } | null;
  lastRun: Run | null;        // 責任者の最新 Run（担当の Run は含まない）
  canRequest: boolean;        // この呼び手が今 tasks.request を送れるか
  report: { at: string; title: string; description: string } | null; // 責任者の最後の報告（切らない）
  question: { id: string; title: string; description: string } | null; // 利用者あての開いた問い
  values: Record<string, Json>;
  records: TaskRecord[];      // 新しい順に50件まで（1件 16 KiB で切り詰め）
  skills: { names: string[]; complete: boolean } | null;
};
```

#### waitingFor の読み方

`tasks.wait` は `task.waitingFor` が `'ai'` でなくなったときに返ります。

| `waitingFor` | 意味 | 次に見る項目 |
| --- | --- | --- |
| `'ai'` | AI の番。責任者の Run が実行中・順番待ち（依頼直後や回答直後も含む）、または担当 AI・子タスク・親タスクあての問いの返りを待っている | 待つ |
| `'answer'` | 利用者あての問いが開いている | `task.question` |
| `'review'` | 利用者の確認待ち（`awaitReview: true` のタスクが完了した） | `task.report`（受け入れ・差し戻しは画面か CLI） |
| `null` | どれでもない（完了・中止・失敗・保留・未着手・人の対応待ち・Run の確認待ちなど） | `task.state`・`task.held`・`task.lastRun` |

- `tasks.wait` が返った時点では、責任者の Run はすでに終わっています（問いや報告を出した Run が最後の返事を書き終えてから返ります。保留中でも実行中の責任者 Run が終わるまでは `'ai'` です）。
- 担当の AI や子タスクが動いている間は `'ai'` ですが、その間に利用者あての問いが開けば `'answer'` になります。
- 責任者の Run が失敗・報告なしで終了・開始後に停止された場合、タスクが `error` に切り替わるまでの間は `'ai'` のまま返りません。開始前に止めた Run や責任者の交代で止まった Run はタスクを失敗にしないため、`waitingFor: null`（`state: 'doing'`）になります。
- `waitingFor: null` かつ `state: 'doing'` のときは、`task.held` が `true` なら保留、`task.lastRun?.state === 'needs_review'` なら Run の確認待ち、それ以外は人の対応待ちとして画面で確認します。

### Run と RunDetail

`TaskDetail.lastRun` は `Run`、`runs.get` は `RunDetail` を返します。

```ts
type Run = {
  id: string;                 // 渡した runId と同じ（例 'R41'）
  actualRunId: string;        // 実際に動いた Run。合流・引き継ぎがなければ id と同じ
  taskId: string | null;      // agent.run・coordinator.run の Run は null
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'stopped' | 'needs_review';
  reason: string | null;      // 失敗の理由
  agent: string;
  model: string | null;
  effort: string | null;
  startedAt: string | null;
  endedAt: string | null;
  preview: boolean;
};

type RunDetail = Run & {
  automation: { automationId: string | null; runNumber: number | null; kind: 'agent' | 'coordinator' } | null;
  reply: string | null;       // AI の最後の返答
  replyStatus: 'present' | 'pending' | 'missing' | 'too_large' | 'unreadable';
};
```

- **`lastRun` と依頼時の `runId` の違い**: `tasks.request` が返す `runId` は、その依頼で起きた Run（担当へ任せて終えたなら「任せました」まで、問いを出したなら問いまで）を指します。責任者は回答や担当・子タスクからの返りでも新しい Run で起きるため、タスクの最終的な返答や失敗理由は `task.lastRun.id` を `runs.get` に渡して読みます。
- **合流・引き継ぎの追跡**: 別の Run へ合流した場合や、上限で予備の AI へ引き継がれた場合も、`runs.get` は行き着いた先の Run の状態と返答を返します（`id` は渡した ID のまま、`actualRunId` に実際に動いた Run の ID が入ります）。`lastRun` は行き着いた先の Run そのものを指します。
- `needs_review` は、結果を確認できず人が画面で確かめる必要がある状態です。

### TaskRecord・TaskSkills・CoordinatorContext

`TaskRecord` は `at`・`by`（`'human' | 'ai' | 'automation'`）・`kind`（`'report' | 'question' | 'answer' | 'send_back' | 'accept' | 'instruction' | 'comment'`）・`title`・`description`（16 KiB まで）・`truncated` を持ちます。`TaskSkills` は `names: string[]` と `complete: boolean` を持ちます。

```ts
type CoordinatorContext = {
  memo: { text: string; updatedAt: string } | null; // コーディネーターのメモ（2,000字まで）
  messages: { at: string; text: string }[];         // メモの後の利用者発言（古い順に8件・8 KiB まで）
  truncated: boolean;                               // 入りきらずに落とした発言があるか
};
```

---

## tasks.create

タスクを作成するだけ（AI への依頼は行わない）の操作です。`run` のみで使えます。`config.limits.tasksPerRun` に 1 以上が必要です（`includeAutomated: true` とは併用できません）。

- **入力**: `{ title: string, projectId?: string, awaitReview?: boolean }`（`title` は 200 字まで）
- **戻り値**: `{ taskId: string, preview: boolean }`（プレビューでは `taskId: 'preview-1'` 等、`preview: true`）
- **固有エラー**: `invalid`・`not_found`（存在しない `projectId`）・`limit`・`forbidden`・`unknown_result`

作成してすぐ依頼したい場合は、1回の保存で完了する [`tasks.createAndRequest`](#taskscreateandrequest) を使います。

## tasks.request

タスクへ作業を依頼します（受付まで待ちます）。責任者がまだいないタスクでは、`ai`（省略時は設定画面の並び）を責任者に置いてから依頼します。すでに責任者がいるタスクでは `ai` を書きません（その責任者の AI のまま動き、`ai` を書くと `invalid`）。`run` のみで使えます。

- **入力**: `{ taskId: string, instruction: string, data?: Json, ai?: string | string[], urgent?: boolean }`
  - `instruction` は 160 KiB まで（`data` を付けたときに自動で付く案内 1 行を含む）。`data` は 64 KiB まで。
- **戻り値**: `{ taskId: string, runId: string, preview: boolean }`（プレビューでは仮の `runId: 'preview-run-1'`）
- **固有エラー**: `invalid`・`not_found`・`forbidden`・`conflict`（頼めない状態）・`temporary`・`limit`・`unknown_result`

既存タスクへ依頼するだけの自動化でも、`config.limits.tasksPerRun` に 1 以上が必要です。

## tasks.createAndRequest

タスクの作成と依頼を 1 回の保存で行います。断られた場合はタスクも責任者も依頼も残りません。`run` のみで使えます。

- **入力**: `{ title: string, projectId?: string, awaitReview?: boolean, instruction: string, data?: Json, ai?: string | string[], urgent?: boolean }`
- **戻り値**: `{ taskId: string, runId: string, preview: boolean }`
- **固有エラー**: `tasks.create` と `tasks.request` のエラー

## tasks.wait

`task.waitingFor` が `'ai'` でなくなるまで待ち、最新の `TaskDetail` を返します。すでに AI の番でないタスクにはすぐ返ります。`condition`・`run` の両方で使えます。

```ts
const { task } = await aw.tasks.wait({ taskId }, { timeoutMs: 5 * 60_000 });
```

- **入力**: `{ taskId: string }`、**第2引数に `{ timeoutMs: number, abortSignal?: AbortSignal }` が必須**
- **戻り値**: `{ task: TaskDetail }`
- **固有エラー**: `not_found`・`timeout`・`aborted`
- `timeout` や `aborted` になっても、AI の仕事自体は続きます。
- プレビューで作成した仮の ID に呼ぶとすぐ返ります（`task.preview: true`・`waitingFor: null`・`report: null`）。プレビュー時の扱い方は [プレビューとテストの違い](README.md#プレビューとテストの違い) を参照してください。

## tasks.comment

イベントの元になったタスク、またはこの自動化が作ったタスク（その子タスクを含む）にコメントを記録します。`run` のみで使えます。

- **入力**: `{ taskId: string, title: string, description: string }`（`title` は 200 字まで、`description` は 16 KiB まで）
- **戻り値**: `{ taskId: string, at: string, preview: boolean }`
- **固有エラー**: `invalid`・`not_found`・`forbidden`・`unknown_result`

## tasks.stop

この自動化が直接作ったタスクと、その配下の子タスク・実行中の Run を止めます。`run` のみで使えます。失敗の後始末のために無条件で呼ぶ操作ではありません（[見本 1](#見本-1-利用者の指示から決まりを拾い記憶に書き足してタスクにする) のように、依頼が確実に拒否された場合のみ使います）。

- **入力**: `{ taskId: string }`
- **戻り値**: `{ taskId: string, preview: boolean }`
- **固有エラー**: `not_found`・`forbidden`・`conflict`（確認待ち・`awaitReview: true` の失敗・アーカイブ済み）・`unknown_result`

## tasks.get

対象範囲内のタスクの詳細を取得します。`condition`・`run` の両方で使えます。

```ts
const { task } = await aw.tasks.get({ taskId: event.task.id });
```

- **入力**: `{ taskId: string }`
- **戻り値**: `{ task: TaskDetail }`
- **固有エラー**: `not_found`

## tasks.list

アーカイブされていないタスクを新しく作った順に一覧取得します。引数なしでも呼べます。`condition`・`run` の両方で使えます。

- **入力**:
  - `projectId?: string` — プロジェクト ID（省略時の対象は[省略したときの決まり](#projectidai-などを省略したときの決まり)）
  - `state?: TaskBaseState | TaskBaseState[]` — 状態の絞り込み（省略時はすべて）
  - `title?: string` — タイトルの完全一致
  - `since?: string` — この時刻（ISO 8601、UTC）より後に作成されたタスク
  - `limit?: number` — 取得件数（1〜100、既定 `20`）
  - `cursor?: string` — 前ページの `nextCursor`
  - `createdByThis?: boolean` — この自動化が**直接**作ったタスクのみ（子タスクは含まない、既定 `false`）
  - `createdToday?: boolean` — 当日作成のタスクのみ（`config.timezone` 基準、既定 `false`）
- **戻り値**: `{ tasks: Task[], nextCursor: string | null }`
- **固有エラー**: `invalid`・`not_found`（存在しない `projectId`）・`forbidden`

## runs.get

AI の実行（Run）の状態と最後の返答を取得します。タスクの Run だけでなく、`agent.run`・`coordinator.run` が返した `runId` も読めます。`condition`・`run` の両方で使えます。

```ts
const { run } = await aw.runs.get({ runId: task.lastRun.id });
if (run.replyStatus === 'present') console.log(run.reply);
```

- **入力**: `{ runId: string }`
- **戻り値**: `{ run: RunDetail }`
- **固有エラー**: `not_found`
- プレビューの仮 ID（`'preview-run-1'` 等）に対しては、`state: 'queued'`・`reply: null`・`replyStatus: 'pending'`・`preview: true` の仮の Run を返します。

## agent.run

タスクを作らずに AI を 1 回動かし、最後の返答まで待ちます。設定画面で有効なエージェントを通常どおり起動しますが、alpacawork に対する操作は参照のみで、書く操作はすべて拒否されます。`coordinator.md` やプロジェクト方針は読みません。`condition`・`run` の両方で使えます。

- **入力**:
  - `prompt: string` — AI への指示
  - `data?: Json` — 指示ではなく資料として渡す JSON（`prompt` と `data` は合わせて 128 KiB まで）
  - `schema?: z.ZodType` — `aw.z` で定義した Zod スキーマ（省略時は文字列のまま `reply` が返る）
  - `ai?: string` — `config.uses.ai` に定義した名前（1つのみ。省略時は設定画面のタスク用「AI の並び」）
  - `projectId?: string` — 対象プロジェクト（省略時の決まりは [projectId・ai などを省略したときの決まり](#projectidai-などを省略したときの決まり)）
- **戻り値**: `{ reply: T, runId: string }`（`schema` 指定時は検証済みの値、省略時は `string`）
- **固有エラー**: `invalid`（`detail.phase` が `'input'` または `'output'`、`output` 時は `detail.runId` つき）・`not_found`（存在しない `projectId`）・`forbidden`・`limit`（`limits.aiCallsPerDay`）・`temporary`・`timeout`・`aborted`
- **上限・並び**: 呼び出し 1 回ごとに `config.limits.aiCallsPerDay`（既定 `20`、`coordinator.run` と合算）に 1 回数え、上限に達すると `limit` になります。実行枠と時間制限の扱いは [使い分け](#agentrun-と-coordinatorrun-の使い分け)・[第2引数（オプション）](#第2引数オプション) を参照してください。
- プレビューでも実際に AI が動きます（[プレビューとテストの違い](README.md#プレビューとテストの違い)）。

## coordinator.getContext

開いている画面のコーディネーター会話のメモと、その後の利用者の発言を読みます。`config.uses.coordinator: true` が必要です。`condition`・`run` の両方で使えます。

```ts
const coordinator = await aw.coordinator.getContext();
```

- **入力**: なし
- **戻り値**: `CoordinatorContext`（`{ memo, messages, truncated }`）。会話がない場合は `{ memo: null, messages: [], truncated: false }`
- **固有エラー**: `forbidden`（`uses.coordinator: true` がない）

## coordinator.run

画面のコーディネーターと同じ指示（`coordinator.md`、コーディネーターのメモとその後の利用者発言）とプロジェクト方針で AI を動かし、AI 自身に判断・タスク作成・依頼をさせます。`config.uses.coordinator: true` と `config.limits.tasksPerRun`（1以上）が必要です。`run` のみで使えます。

- **入力**:
  - `prompt: string` — 自動化からの指示（利用者の言葉としては扱われず、「User instructions」にも書かれない）
  - `data?: Json` — コーディネーター役の AI が読む資料（`prompt` と `data` は合わせて 128 KiB まで。AI が作ったタスクには自動で付かず、必要な内容は AI が依頼文に書く）
  - `ai?: string | string[]` — コーディネーター役の AI（`config.uses.ai` の名前を 1 つまたは配列。省略時は画面のコーディネーターと同じ並び）
  - `projectId?: string` — 対象プロジェクト（省略時の決まりは [projectId・ai などを省略したときの決まり](#projectidai-などを省略したときの決まり)）
  - `awaitReview?: boolean` — `true` にすると、この呼び出しで AI が作る全タスクが利用者の確認待ちになる（既定 `false`）
- **戻り値**: `{ reply: string, runId: string, taskIds: string[], refusedByLimit: number, preview: boolean }`
  - `taskIds`: この呼び出しで AI が新規作成または既存タスクへ追加依頼したタスクの ID 一覧（なければ `[]`）
  - `refusedByLimit`: 実行中に `limits.tasksPerRun` の上限でタスク作成・依頼を断った回数（断られても `coordinator.run` 自体はエラーにせず返し、0 より大きいかどうかで判定する）
- **待つ範囲**: コーディネーター役の AI が頼み終えて最後の返答を書くまで（依頼した先タスクの完了までは待たない。待つ場合は `tasks.wait` を使う）。
- **AI ができる操作とできない操作**:
  - できること: 対象プロジェクト直下へのタスク作成、設定画面で有効なエージェントからの責任者配置（プロジェクト方針に従って選ぶ。`uses.ai` では絞られない）、作ったタスクやこの自動化が直接作った既存タスクへの依頼（頼めない状態を除く）、それらのタスクやイベント元のタスクへのコメント記録、および対象プロジェクト内の参照（プロジェクト方針・`config get`・`field get`・`field list`・`snippet list`・`automation input` を含む）。
  - できないこと: 上記以外の書く操作すべて（問いへの回答・受け入れ・停止・責任者交代・値の書き換え・設定や自動化やスニペットやメモの変更、利用者の言葉としての引用 `--from-user` / `--quote`、別プロジェクトへの操作）と `settings get`/`set`（返答言語は起動時の指示に渡されます）。答える人がいないため、確認したいことは `reply` に書いて終える。
- **上限・並び・再試行**:
  - AI が作成・依頼したタスクも、コードが呼んだ分と合わせて `limits.tasksPerRun` に数えます（作成して依頼で 1 件）。呼び出し時点で残り枠が 0 なら起動前に `limit` になります。呼び出し自体は `limits.aiCallsPerDay`（既定 `20`、`agent.run` と合算）に 1 回数えます。実行枠と時間制限の扱いは [使い分け](#agentrun-と-coordinatorrun-の使い分け)・[第2引数（オプション）](#第2引数オプション) を参照してください。
  - `ai` に配列を渡した場合や省略して設定画面の並びを使う場合、AI の利用上限に当たったときだけ、まだ何も書き込んでいなければ次の AI で新しい Run を起こします（通常の失敗や時間切れでは移りません。返る `runId` は最後の Run）。すでに書き込み（タスク作成・責任者配置・依頼・コメント）を行っていた場合は次へ移らず、`temporary`（`detail.reason: 'ai_limit_after_write'`、`detail.runId`、`detail.taskIds`）で返ります。
- **プレビュー**: AI は動かず `{ reply: '(preview) The coordinator was not run.', runId: 'preview-run-1', taskIds: [], refusedByLimit: 0, preview: true }` を返し、実行予定の処理に `prompt`・`data` などの入力内容が表示されます（エラーの扱いは [プレビューとテストの違い](README.md#プレビューとテストの違い)）。
- **実行ディレクトリと画面の見え方**: AI の実行ディレクトリ（カレントディレクトリ）は Run ごとの空ディレクトリです（`folder.*` の記憶フォルダとは別です）。画面のコーディネーター会話やタスクの Run 欄には出ません。AI が作成・依頼したタスクはプロジェクト直下に出て、自動化の実行履歴（その回のタスク一覧）にも入り、依頼したタスクは `limits.waitForPrevious` の対象になります。
- **固有エラー**: `invalid`・`not_found`（存在しない `projectId`）・`forbidden`・`limit`・`temporary`・`timeout`・`aborted`

## 記憶フォルダ（folder.*）

この自動化専用の記憶フォルダ（プロジェクト内の `automations/<自動化ID>`）にテキストファイルを保存し、回をまたいで読み書きできます。

- **画面での確認**: 対象プロジェクトを開いて「ファイル」から `automations/<自動化ID>` を開きます。
- **書き込みの競合**: 同じ自動化の回は同時に 1 つずつ動くため、同じ自動化どうしでは競合しません。人・CLI・タスクの AI が同じ記憶フォルダを書き換えた場合は `expectedDigest` の照合で `conflict` になるため、必要に応じて読み直して書き直します。
- **パスの決まり**: `path` は相対パス（3階層まで、拡張子 `.md`・`.txt`・`.json`・`.jsonl`・`.csv`、英数字と `._-` のみ）です。
- **上限**: 1 ファイル 64 KiB、フォルダ全体で 50 ファイル・1 MiB です（超えると `limit`）。追記し続けるファイルは 64 KiB で `limit` になるため、古い記録を削るか月ごとのファイル（例 `log-2026-12.jsonl`）などに分けて保存します。

## folder.list

[記憶フォルダ（folder.*）](#記憶フォルダfolder) にあるテキストファイル一覧をパス順で取得します。`condition`・`run` の両方で使えます。

- **入力**: `{ projectId?: string }`（省略可）
- **戻り値**: `{ location: { projectId: string, path: string } | null, files: { path: string, bytes: number, digest: string, updatedAt: string }[] }`（保存前のプレビューでは `location: null`）
- **固有エラー**: `invalid`・`not_found`（存在しない `projectId`）・`forbidden`

## folder.get

[記憶フォルダ（folder.*）](#記憶フォルダfolder) のテキストファイルを 1 件読み込みます。`condition`・`run` の両方で使えます。

- **入力**: `{ path: string, projectId?: string }`
- **戻り値**: `{ path: string, content: string | null, digest: string | null }`（ファイルがない場合は `content`・`digest` ともに `null`）
- **固有エラー**: `invalid`・`not_found`（存在しない `projectId`）・`forbidden`

## folder.put

[記憶フォルダ（folder.*）](#記憶フォルダfolder) のテキストファイルを照合つきで保存します。`condition`・`run` の両方で使えます。

- **入力**: `{ path: string, content: string, expectedDigest: string | null, projectId?: string }`
  - `expectedDigest`: 直前に `folder.get` 等で読んだ `digest`。新規作成時は `null`。
- **戻り値**: `{ path: string, bytes: number, digest: string, preview: boolean }`
- **固有エラー**: `conflict`（読んだ後にファイルが変わった）・`invalid`・`not_found`（存在しない `projectId`）・`forbidden`・`limit`
- プレビュー時は `preview: true` を返し、実際の記憶フォルダは変わりません（[プレビューとテストの違い](README.md#プレビューとテストの違い)）。

## folder.edit

[記憶フォルダ（folder.*）](#記憶フォルダfolder) の既存テキストファイルを照合つきで部分編集し、1回の保存で確定します。`condition`・`run` の両方で使えます。

- **入力**: `{ path: string, expectedDigest: string, edits: { oldText: string, newText: string }[], projectId?: string }`
  - `edits` は 1〜20 件を順に適用します。`oldText` が空文字なら末尾に追記します。空でない `oldText` はファイル内にちょうど 1 か所だけ存在する必要があります。
- **戻り値**: `{ path: string, bytes: number, digest: string, preview: boolean }`
- **固有エラー**: `conflict`・`invalid`（`oldText` がちょうど 1 か所にない等）・`not_found`（存在しない `projectId`）・`forbidden`・`limit`（`edits` の合計や結果が 64 KiB 超え等）

## destinations.get

`config.uses.destinations` に定義した送信先から HTTP GET でデータを取得します。`condition`・`run` の両方で使えます。

- **入力**: `{ to: string, path?: string }`（`path` は相対パスのみ、`..` と `#` は不可）
- **戻り値**: `{ status: number, body: string | null }`（`body` は 64 KiB まで。空・超過・中断は `null`。429 を除く 400 番台はエラーにならず `status` に返る）
- **固有エラー**: `invalid`・`forbidden`・`temporary`

## destinations.send

`config.uses.destinations` に定義した送信先へ JSON を送信します。`run` のみで使えます。署名鍵付きの登録と署名検証は [送信 Webhook（外部への送信）](outgoing-webhook.md) にあります。

- **入力**: `{ to: string, path?: string, method?: 'POST' | 'PUT' | 'PATCH', body?: Json }`（`method` 既定 `'POST'`、`body` は 64 KiB まで）
- **戻り値**: 実送信時は `{ preview: false, status: number, body: string | null }`、プレビュー時は `{ preview: true, status: null, body: null }`
- **固有エラー**: `invalid`・`forbidden`・`temporary`・`unknown_result`（自動再送しない。受信側を確認してから再送する）

## automation.get

この自動化の当日分（`config.timezone` 基準）の実行数・タスク作成数・AI 呼び出し数を取得します。`condition`・`run` の両方で使えます。

- **入力**: なし
- **戻り値**: `{ today: { runs: number, tasksCreated: number, aiCalls: number } }`

## automation.disable

この自動化を無効にし、進行中の実行も停止します。テスト実行時でも実際に無効になります。`run` のみで使えます。

- **入力**: なし
- **戻り値**: `{ preview: boolean }`
- **固有エラー**: `forbidden`

---

## プログラムの見本

### 見本 1: 利用者の指示から決まりを拾い、記憶に書き足してタスクにする

`agent.run` で答えるだけにし、記憶フォルダ（`folder.get`・`folder.put`）への集計とタスク作成（`tasks.createAndRequest`）をプログラムが行う例です。

```ts
import type { Config, RunHandler, ConditionHandler } from 'alpacawork';

export const config = {
  on: { event: 'task.message', where: { by: 'human', type: 'instruction', role: 'user' } },
  // 前に頼んだタスクが動いている間・失敗している間に来た指示も数える
  limits: { perDay: 40, aiCallsPerDay: 40, tasksPerRun: 1, waitForPrevious: false },
  uses: {
    ai: {
      reader: { agent: 'claude', model: 'haiku', effort: 'low' },
      worker: { agent: 'claude', model: 'opus', effort: 'medium' },
    },
  },
} satisfies Config;

/** Ignore short or truncated instructions before running AI. */
export const condition: ConditionHandler<typeof config> = async event => ({
  run: event.description.length >= 40 && !event.descriptionTruncated,
  reason: 'Long enough to hold a rule',
});

type Rule = { rule: string; count: number; tasks: string[]; askedIn: string | null };
const PATH = 'rules.json';

/** Extract recurring rules into folder memory and open a task at 3 occurrences. */
export const run: RunHandler<typeof config> = async (event, aw) => {
  const { z } = aw;

  // 1. 記憶を読む（なければ空）
  const file = await aw.folder.get({ path: PATH });
  const rules: Rule[] = JSON.parse(file.content ?? '[]');

  // 2. AI は答えるだけ。記憶の保存やタスク作成はさせない
  const { reply } = await aw.agent.run({
    ai: 'reader',
    prompt: 'Pick the rules in data.instruction that should hold for later work. ' +
      'For each, give the index of the same rule in data.known, or null if it is new. ' +
      'Answer only. Do not edit files and do not create tasks.',
    data: { instruction: event.description, known: rules.map(r => r.rule) },
    schema: z.object({
      found: z.array(z.object({ rule: z.string(), known: z.number().int().nullable() })),
    }),
  });
  if (reply.found.length === 0) return { summary: 'No rule in this instruction.' };

  // 3. プログラムが数えて照合つきで保存する
  for (const { rule, known } of reply.found) {
    const hit = known === null ? undefined : rules[known];
    if (!hit) rules.push({ rule, count: 1, tasks: [event.task.id], askedIn: null });
    else {
      hit.count += 1;
      // 出たタスクは直近5件だけ残す
      hit.tasks = [...hit.tasks.filter(id => id !== event.task.id), event.task.id].slice(-5);
    }
  }
  const saved = await aw.folder.put({
    path: PATH, content: JSON.stringify(rules, null, 2), expectedDigest: file.digest,
  });

  // 4. 3回に達して、まだ頼んでいない決まりだけをタスクにする
  const ripe = rules.filter(r => r.count >= 3 && r.askedIn === null);
  if (ripe.length === 0) return { summary: `Counted ${reply.found.length} rule(s).` };
  const { taskId } = await aw.tasks.createAndRequest({
    title: 'Propose project rules from repeated instructions',
    instruction: 'The rules in the reference data were given 3 times or more. Propose where each belongs.',
    data: { rules: ripe.map(({ rule, count, tasks }) => ({ rule, count, tasks })) },
    ai: 'worker',
    awaitReview: true,
  });

  // 5. タスクができた後で「頼んだ」の印を書く
  for (const r of ripe) r.askedIn = taskId;
  await aw.folder.put({
    path: PATH, content: JSON.stringify(rules, null, 2), expectedDigest: saved.digest,
  });
  return { summary: `Asked in ${taskId}.`, notify: true };
};
```

- 人・CLI・タスクの AI が同じファイルを同時に書き換えると `folder.put` は `conflict` になるため、必要に応じて読み直して数え直します。
- 5 の保存だけが失敗すると次の回で同じタスクがもう1つできることがあります。防ぎたい場合は 4 の前に `tasks.list({ createdByThis: true, title })` で確認します。

手順 4 を基本 API（`tasks.create`・`tasks.request`・`tasks.stop`）で書く場合は、依頼が確実に拒否されたときだけタスクを止めます（`unknown_result` のときは止めません）。

```ts
import type { AlpacaworkError } from 'alpacawork';

const { taskId } = await aw.tasks.create({
  title: 'Propose project rules from repeated instructions',
  awaitReview: true,
});
try {
  await aw.tasks.request({
    taskId,
    ai: 'worker',
    instruction: 'The rules in the reference data were given 3 times or more. Propose where each belongs.',
    data: { rules: ripe.map(({ rule, count, tasks }) => ({ rule, count, tasks })) },
  });
} catch (error) {
  const refused = ['invalid', 'forbidden', 'conflict', 'limit', 'temporary'];
  if (refused.includes((error as AlpacaworkError).code)) await aw.tasks.stop({ taskId });
  throw error;
}
```

### 見本 2: 知らせを仕分けして必要なときだけタスクにする

`coordinator.getContext()` で直近の決定を読み、`agent.run` に仕分けだけをさせ、タイトルや担当 AI をコードで検証してからタスクを作る例です。

```ts
import type { Config, RunHandler } from 'alpacawork';

export const config = {
  on: { event: 'signal' },
  limits: { perDay: 30, tasksPerRun: 1 },
  uses: {
    coordinator: true,
    ai: {
      sorter: { agent: 'claude', model: 'sonnet', effort: 'high' },
      worker: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
      writer: { agent: 'agy', model: 'gemini-4-neon', effort: 'high' },
    },
  },
} satisfies Config;

/** Triage incoming notices with coordinator context and create a task when needed. */
export const run: RunHandler<typeof config> = async (event, aw) => {
  const { z } = aw;
  const notices = event.items.map(item => item.data);
  const coordinator = await aw.coordinator.getContext();

  const { reply } = await aw.agent.run({
    ai: 'sorter',
    prompt: 'Decide whether the notices in data.notices need a task. A task is only for something that must be acted on. ' +
      'data.coordinator is what the user recently decided with the coordinator; follow it. ' +
      'Test failures go to worker, wording to writer. ' +
      'Answer only. Do not create tasks yourself.',
    data: { notices, coordinator },
    schema: z.object({
      reason: z.string(),
      task: z.object({
        title: z.string().max(200),
        instruction: z.string(),
        owner: z.enum(['worker', 'writer']),
      }).nullable(),
    }),
  });
  if (reply.task === null) return { summary: `No task: ${reply.reason}` };

  const { taskId } = await aw.tasks.createAndRequest({
    title: reply.task.title,
    instruction: reply.task.instruction,
    data: { notices },
    ai: reply.task.owner,
  });
  return { summary: `Asked in ${taskId}: ${reply.reason}` };
};
```

コーディネーターのコンテキストを使わない場合は、`uses.coordinator`・`getContext` の行・`data.coordinator`・プロンプトの1文を省きます。

### 見本 3: コーディネーター役の AI に判断からタスク作成・依頼まで任せる

見本 2 とは異なり、プロジェクト方針に従った判断・タスク作成・責任者の選定と依頼までを画面のコーディネーターと同じように AI 自身に任せる例です。

```ts
import type { Config, RunHandler } from 'alpacawork';

export const config = {
  on: { event: 'signal' },
  limits: { perDay: 30, tasksPerRun: 2 },
  uses: { coordinator: true },
} satisfies Config;

/** Let the coordinator inspect notices and create tasks for items needing action. */
export const run: RunHandler<typeof config> = async (event, aw) => {
  const { reply, taskIds, refusedByLimit } = await aw.coordinator.run({
    prompt: 'Look at the notices in data.notices. Create and request a task only for those that need action.',
    data: { notices: event.items.map(item => item.data) },
  });
  const note = refusedByLimit > 0 ? ` (${refusedByLimit} refused by the limit)` : '';
  return { summary: (taskIds.length > 0 ? `Tasks: ${taskIds.join(', ')}` : reply) + note };
};
```

### 見本 4: 朝の見回り（既存タスクを読み、必要なときだけ追加で依頼する）

`tasks.list` で2日以上利用者を待っているタスクをコードで絞り、見回り用タスクがあれば `canRequest` を確認して同じタスクへ追加依頼する例です。

```ts
import type { Config, RunHandler } from 'alpacawork';

export const config = {
  on: { event: 'schedule', where: { cron: '0 9 * * 1-5' } },
  limits: { perDay: 1, tasksPerRun: 1, waitForPrevious: false },
  uses: { ai: { worker: { agent: 'claude', model: 'sonnet', effort: 'high' } } },
} satisfies Config;

const TITLE = 'Morning patrol';
const INSTRUCTION =
  'The reference data lists tasks that have waited on the user for over 2 days. Say what each needs, shortest first.';

/** List tasks waiting on the user over 2 days and request a patrol summary. */
export const run: RunHandler<typeof config> = async (_event, aw) => {
  // 1. 2日以上利用者を待っているタスクを絞る（100件超は nextCursor で続きを読む）
  const twoDaysAgo = Date.now() - 2 * 24 * 60 * 60_000;
  const { tasks } = await aw.tasks.list({ state: ['doing', 'waiting'], limit: 100 });
  const stuck = tasks.filter(t =>
    (t.waitingFor === 'answer' || t.waitingFor === 'review') && Date.parse(t.updatedAt) < twoDaysAgo);
  if (stuck.length === 0) return { summary: 'Nothing has waited over 2 days.' };
  const data = {
    stuck: stuck.map(({ id, title, waitingFor, updatedAt }) => ({ id, title, waitingFor, updatedAt })),
  };

  // 2. 見回りタスクを探す（中止済みは除く）。なければ作成して依頼する
  const { tasks: mine } = await aw.tasks.list({
    createdByThis: true, title: TITLE, state: ['todo', 'doing', 'waiting', 'done', 'error'], limit: 1,
  });
  const first = mine[0];
  if (!first) {
    const { taskId } = await aw.tasks.createAndRequest({ title: TITLE, instruction: INSTRUCTION, data, ai: 'worker' });
    return { summary: `Started ${taskId} for ${stuck.length} task(s).` };
  }

  // 3. あれば状態を確認し、頼めるときだけ追加で依頼する（責任者がいるので ai は書かない）
  const { task } = await aw.tasks.get({ taskId: first.id });
  if (task.waitingFor === 'ai') return { summary: `${task.id} is still working.` };
  if (!task.canRequest) {
    return { summary: `${task.id} cannot take a request (${task.waitingFor ?? task.state}).`, notify: true };
  }
  const { runId } = await aw.tasks.request({ taskId: task.id, instruction: INSTRUCTION, data });
  return { summary: `Asked ${task.id} again (${runId}) for ${stuck.length} task(s).` };
};
```
