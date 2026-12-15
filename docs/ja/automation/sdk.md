# SDK（ベータ）

Node.js の外部プログラムや CI のスクリプトから alpacawork サーバーへ接続し、タスクの作成・依頼・待機・質問への回答・コメント・停止・参照、AI の実行（Run）とコーディネーターのコンテキストの参照、外部呼び出し（`signal`）の自動化の実行・履歴の読み取り・中止、受信 URL への送信を行うための SDK（`@alpacakit/alpacawork-sdk`）の使い方と仕様です。

このパッケージはベータ版です。公開する関数や型の形は今後変わりえます。

## 使う場所と権限

接続の入口は2つあります。

| 入口 | 使う場所 | 必要な情報 | できること |
| --- | --- | --- | --- |
| `new AlpacaworkClient({ server })` | 手元のツールや信頼できる環境 | サーバーの URL（オリジン） | タスク操作・Run 参照・コーディネーター参照・自動化の呼び出し・一覧・詳細・履歴の読み取り・実行の中止 |
| `sendHook({ url, key, data })` | CI や外部スクリプト | 発行済みの受信 URL | 発行先の1つの自動化を呼び出すだけ |

alpacawork サーバーには認証機能がなく、受信 URL（`/hooks/...`）とすべての API を同じ HTTPS の入口で受けています。そのため、Tailscale のネットワーク（tailnet）に参加させた CI ランナーなど、サーバーの URL に届く環境からは、タスクや設定の変更を含めすべての API を呼び出せます（CLI に `--server` を付けて使う場合と同じです）。`sendHook` を使うことで CI 側へ渡す設定を受信 URL だけに絞れますが、ネットワーク上でサーバーへ届く範囲（権限そのもの）を絞る手段は現時点ではありません。

### 実行環境による権限の違い

SDK がサーバーへ送る実行元の印は、alpacawork の環境変数（`ALPACAWORK_PROGRAM_TOKEN`・`ALPACAWORK_RUN`）の2つだけです。Claude Code や Codex の会話の印は拾いません（その端末から起動したアプリの権限が変わらないようにするため）。

| 環境 | 誰として扱うか | できること |
| --- | --- | --- |
| 印なし（通常のスクリプト・アプリ） | 人 | このページの全操作をどのタスクにも呼べる。`tasks.request` は画面や CLI と同じく、開いている問いや確認待ちを閉じて仕事を再開させる |
| タスクの Run 内（`ALPACAWORK_RUN` あり） | その Run | 自分のプロジェクトを読む操作と `tasks.comment` のみ。ほかは `forbidden` |

自動化プログラム（`main.ts`）の中では `@alpacakit/alpacawork-sdk` を `import` せず、`trigger`・`run` の第2引数（[context の操作](context.md)）を使います。タスク・Run・コーディネーターの共通操作は、自動化の中と外で同じ名前・引数・戻り値です。

`AlpacaworkClient` と `sendHook` はどちらも、alpacawork と同じ PC か、非公開の HTTPS 接続を用意した別の PC から使えます。別の PC から接続する準備は [ネットワーク要件とリモート接続手順](external-calls.md#ネットワーク要件とリモート接続手順) にあります。

## インストール

```sh
npm install @alpacakit/alpacawork-sdk@beta
```

型定義を含んでおり、本体の `alpacawork` パッケージは不要です（対応する Node.js の版は [対応する環境](#対応する環境)）。

## ID の渡し方

すべてのメソッドで、ID の扱い方は次の3つで統一されています。

| 決まり | 例 |
| --- | --- |
| 引数の ID は `〜Id`（自動化の回番号は `runNumber`） | `taskId`・`runId`・`projectId`・`questionId`・`automationId`・`runNumber` |
| 書く操作は ID を返す | `const { taskId, runId } = await aw.tasks.createAndRequest(...)` |
| 読む操作はオブジェクトを返す | `const { task } = await aw.tasks.get({ taskId })`（ID は `task.id`） |

`automations.runs.*` は自動化の実行回（`automationId` と `runNumber` で指定。`task.origin` の値をそのまま渡せます）、`runs.get` は AI の Run（`runId`、例 `R41`）です。別の対象です。

## サーバーを指定する

`new AlpacaworkClient(options)` でクライアントを作ります。

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `server` | `string \| URL` | 必須 | サーバーのオリジン（スキーム・ホスト・必要ならポート） |
| `timeoutMs` | `number` | `65000` | 1回のメソッド呼び出しの制限時間（正の整数、ミリ秒） |
| `fetch` | `typeof globalThis.fetch` | グローバルの `fetch` | 通信に使う `fetch` 実装 |

- 同じ PC では `http://127.0.0.1:5499`（ポートを変更していればそのポート）を指定します。ループバック（`localhost`・`127.0.0.0/8`・`[::1]`）のみ `http:` を許可します。
- 別の PC から接続する場合は、`https://work.example.ts.net` のように `https:` のオリジンを指定します。ループバック以外の `http:` や、パス・クエリ・フラグメント・認証情報を含む URL は受け付けません。
- 環境変数 `ALPACAWORK_SERVER` は自動では読みません。環境変数から渡す場合は `server` に明示して渡します。
- リダイレクト（HTTP 3xx）は追いかけず、`AlpacaworkError`（`code: 'invalid'`）になります。

### 第2引数（`RequestOptions`・`WriteOptions`・`WaitOptions`）

`AlpacaworkClient` の各メソッドと `sendHook` の第2引数には、その呼び出しだけに効くオプションを渡せます。読む操作は `RequestOptions`、書く操作は `WriteOptions`（`opId` を含む）、`tasks.wait` は `WaitOptions`（`timeoutMs` 必須）です。

```ts
await aw.tasks.wait({ taskId }, { timeoutMs: 30 * 60_000, abortSignal });
await aw.tasks.createAndRequest(input, { opId });
```

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `timeoutMs` | `number` | クライアントの `timeoutMs`（`sendHook` は `65000`）。**`tasks.wait` のみ必須** | 呼び出しの制限時間（正の整数、ミリ秒）。過ぎると `timeout` |
| `abortSignal` | `AbortSignal` | なし | 呼び出しを中断するシグナル。中断すると `aborted`（書く操作を送った後の場合は `unknown_result`） |
| `opId` | `string` | SDK が1回ごとに UUID を生成 | 書く操作の送り直しに使う識別子（1〜256文字の可視 ASCII 文字列、ヘッダー `X-Alpacawork-Op-Id` で送信）。同じ `opId` と同じ引数で送り直すと前の結果が返る（書く操作のみ、`sendHook` にはなし） |

## タスクの操作と Run・コーディネーターの参照

### 操作一覧

| メソッド | 引数 | 戻り値 | 待つ範囲 |
| --- | --- | --- | --- |
| `tasks.create` | `projectId`・`title`・`awaitReview?` | `{ taskId, preview }` | 待たない |
| `tasks.request` | `taskId`・`instruction`・`data?`・`ai?` | `{ taskId, runId, preview }` | 受付まで |
| `tasks.createAndRequest` | `projectId`・`title`・`awaitReview?`・`instruction`・`data?`・`ai?` | `{ taskId, runId, preview }` | 受付まで |
| `tasks.wait` | `taskId`（第2引数の `timeoutMs` 必須） | `{ task }`（`TaskDetail`） | `waitingFor !== 'ai'` まで |
| `tasks.answer` | `questionId`・`answer` | `{ taskId }` | 受付まで |
| `tasks.comment` | `taskId`・`title`・`description` | `{ taskId, at, preview }` | 待たない |
| `tasks.stop` | `taskId` | `{ taskId, preview }` | 待たない |
| `tasks.get` | `taskId` | `{ task }`（`TaskDetail`） | 待たない |
| `tasks.list` | `projectId?`・`state?`・`title?`・`since?`・`limit?`・`cursor?`・`automationId?` | `{ tasks, nextCursor }`（`Task[]`） | 待たない |
| `runs.get` | `runId` | `{ run }`（`RunDetail`） | 待たない |
| `coordinator.getContext` | なし | `{ memo, messages, truncated }` | 待たない |

- 外部 SDK では `preview` は常に `false` です。
- `tasks.create`・`tasks.createAndRequest` では `projectId` が必須です。`tasks.list` で `projectId` を省略すると全プロジェクトが対象です。存在しない `projectId` を指定すると `not_found` になります。
- `tasks.createAndRequest` は1回の保存です。拒否された場合はタスクも責任者も依頼も残りません。
- `ai` の型は `Ai | Ai[]`（`type Ai = { agent: string; model?: string; effort?: string }`）です。配列にすると、上限に当たったとき次へ移り、配列の末尾で止まります（設定画面の並びへは移りません）。責任者がいないタスクで `ai` を省略すると、設定画面のタスク用「AI の並び」が使われます。すでに責任者がいるタスクへの `tasks.request` では `ai` を指定しません（指定すると `invalid`）。
- `awaitReview` を省略すると `false`（完了するとそのまま `done`）です。`true` にすると完了後に利用者の確認待ち（`waitingFor: 'review'`）になります。確認待ちの結果の受け入れ・差し戻しは画面か CLI で行います（初版 SDK にはありません）。確認待ちのタスクへ外部から `tasks.request` で追加依頼すると、確認待ちは閉じて仕事が再開します。
- `tasks.answer` は利用者あての問いに利用者として答えます。答えた時点では Run はまだ作られていないため、回答後に起きる Run は `task.lastRun` で読みます。
- `tasks.stop` はタスクと、配下の子タスク・実行中 Run を止めます。
- `tasks.list` の `title` は完全一致、`since` はその時刻（ISO 8601、UTC）より後に作成されたタスク、`state` は1つか配列、`limit` は既定 20（最大 100、新しい順）、`automationId` はその自動化が直接作ったタスクのみ（子タスクは含まない）です。次ページは `nextCursor` を `cursor` に渡します。
- `coordinator.getContext` は開いている画面のコーディネーター会話のメモと、その後の利用者の発言を返します（会話がない場合は `{ memo: null, messages: [], truncated: false }`）。
- サイズ上限と `data`: `title` は 200 字、`instruction`・`answer` は 160 KiB（`data` を付けたときの案内1行を含む）、`data` は 64 KiB、`tasks.comment` の `description` は 16 KiB までです。`tasks.request`・`tasks.createAndRequest` の `data` は依頼ごとに保存され、責任者は `alpacawork automation input --task <taskId> --request <requestId>` で読みます（依頼文の末尾に読み方の 1 行が自動で付きます）。
- 自動化専用の操作（`agent.run`・`coordinator.run`・`folder.*`・`destinations.*`・`automation.*`）と `urgent` オプションは外部 SDK にはありません。

### 戻り値の形と `waitingFor` の読み方

`Task`・`TaskDetail`・`Run`・`RunDetail`・`CoordinatorContext` の各項目は自動化の中と共通です（[戻り値の共通型](context.md#戻り値の共通型)）。

- **`task.waitingFor`**: `'ai'`（AI の番: 実行中・順番待ち・担当 AI や子タスクの返り待ち）、`'answer'`（利用者あての問いが開いている → `task.question` と `tasks.answer`）、`'review'`（利用者の確認待ち → `task.report`）、`null`（完了・中止・失敗・保留・未着手・人の対応待ち・Run の確認待ち → `task.state`・`task.held`・`task.lastRun` で判別）。
- **`tasks.wait`**: `task.waitingFor` が `'ai'` でなくなったら返ります（すでに `'ai'` でなければすぐ返ります）。`timeout` や `aborted` になっても AI の仕事は継続します。
- **`task.lastRun` と `runs.get`**: `task.lastRun` は責任者の最新 Run（回答や担当・子タスクからの返りで起きた Run も含み、担当の Run は含まない）です。タスクの最終的な返答は `runs.get({ runId: task.lastRun.id })` で読み、`run.replyStatus === 'present'` なら `run.reply` に返答が入ります。合流・引き継ぎが起きた場合も、`runs.get` は行き着いた先の Run の状態と返答を返します（`run.id` は渡した ID、`run.actualRunId` が実際に動いた ID）。

### 例 1: 作って依頼し、待ち、質問に答えて結果を読む

タスクを作成して依頼し、AI の番が終わるまで待ち、質問があれば回答して結果（`report` と `lastRun` の返答）を読み、さらに追加で依頼する例です。

```ts
import { AlpacaworkClient } from '@alpacakit/alpacawork-sdk';

const aw = new AlpacaworkClient({ server: 'http://127.0.0.1:5499' });

// AI の番でなくなるまで待つ。問いなら答えて、また待つ
async function settle(taskId: string) {
  for (;;) {
    const { task } = await aw.tasks.wait({ taskId }, { timeoutMs: 30 * 60_000 });
    if (task.waitingFor !== 'answer' || task.question === null) return task;
    console.log('Question:', task.question.title);
    await aw.tasks.answer({
      questionId: task.question.id,
      answer: 'Decide yourself and go on. Do not ask again.',
    });
  }
}

// 先に状態で分けてから結果を読む（前の報告を今回の結果と取り違えないため）
async function show(taskId: string) {
  const task = await settle(taskId);
  if (task.state !== 'done' && task.waitingFor !== 'review') {
    throw new Error(`${task.id} did not finish: ${task.state}, held=${task.held}, ` +
      `run=${task.lastRun?.state} ${task.lastRun?.reason ?? ''}`);
  }
  console.log(task.report?.title, task.report?.description);
  if (task.lastRun === null) return;
  const { run } = await aw.runs.get({ runId: task.lastRun.id });
  if (run.replyStatus === 'present') console.log(run.reply);
}

// 1. 作って依頼する
const { taskId, runId } = await aw.tasks.createAndRequest({
  projectId: 'P1',
  title: 'Explain the failing tests on main',
  instruction: 'Run the quick tests on main and report which fail and why.',
  ai: { agent: 'claude', model: 'sonnet', effort: 'high' },
});
console.log(`Asked in ${taskId} (${runId})`);
await show(taskId);

// 2. 同じタスクへ追加で依頼する（責任者がいるので ai は書かない）
await aw.tasks.request({
  taskId,
  instruction: 'Also fix the flaky one named in the reference data.',
  data: { test: 'retry.spec.ts' },
});
await show(taskId);
```

`tasks.wait` の代わりに基本 API（`tasks.get`）で待つ場合は、`settle` の待ち部分を次のように書けます。

```ts
const deadline = Date.now() + 30 * 60_000;
let { task } = await aw.tasks.get({ taskId });
while (task.waitingFor === 'ai') {
  if (Date.now() > deadline) throw new Error('Timed out');
  await new Promise(resolve => setTimeout(resolve, 5000));
  ({ task } = await aw.tasks.get({ taskId }));
}
```

### 例 2: 長く動くアプリ（中断と `opId` による送り直し）

送信前に `opId` を自前の保存先へ記録しておき、`unknown_result` や `temporary` では同じ `opId` と同じ引数で送り直します。終了シグナル時は `abortSignal` で待ちだけをやめ（AI の仕事は続きます）、次回の起動時に再開します。

```ts
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { AlpacaworkClient, AlpacaworkError } from '@alpacakit/alpacawork-sdk';

const aw = new AlpacaworkClient({ server: 'https://work.example.ts.net' });
const stopping = new AbortController();
process.on('SIGTERM', () => stopping.abort());

// db はアプリの保存先。Job = { id, opId, input, taskId, runId, result, error }
// askAppUser は、アプリの利用者に問いを見せて答えを待つ関数

// 1. 送る前に opId を保存する
async function start(input: Job['input']) {
  const job = await db.jobs.insert({ opId: randomUUID(), input, taskId: null, runId: null, result: null, error: null });
  void resume(job);
}

// 2. 結果が分からないとき・届かないときは、同じ opId と同じ引数で送り直す（二重作成しない）
async function send(job: Job): Promise<Job> {
  for (let attempt = 1; ; attempt++) {
    try {
      const { taskId, runId } = await aw.tasks.createAndRequest(job.input, { opId: job.opId });
      return await db.jobs.update(job.id, { taskId, runId });
    } catch (error) {
      const again = error instanceof AlpacaworkError &&
        (error.code === 'unknown_result' || error.code === 'temporary');
      if (!again || attempt === 5) throw error;
      await sleep(attempt * 2000);
    }
  }
}

// 3. 待つ。時間切れならもう一度待つ。アプリ停止時は待ちだけをやめる
async function watch(job: Job) {
  if (job.taskId === null) return;
  for (;;) {
    try {
      const { task } = await aw.tasks.wait(
        { taskId: job.taskId }, { timeoutMs: 60 * 60_000, abortSignal: stopping.signal });
      if (task.waitingFor === 'answer' && task.question !== null) {
        const answer = await askAppUser(job, task.question, stopping.signal);
        await aw.tasks.answer({ questionId: task.question.id, answer });
        continue;
      }
      await db.jobs.update(job.id, {
        result: {
          state: task.state,
          waitingFor: task.waitingFor,
          held: task.held,
          report: task.report?.description ?? null,
          failure: task.lastRun?.reason ?? null,
        },
      });
      return;
    } catch (error) {
      if (!(error instanceof AlpacaworkError)) throw error;
      if (error.code === 'aborted') return;        // 記録が残っているので次回起動で再開できる
      if (error.code === 'conflict') continue;     // 問いが画面などで既に閉じていた
      if (error.code !== 'timeout') throw error;   // 時間切れ: 仕事は続いているので待ち直す
    }
  }
}

// 4. 1件ずつ再開する
async function resume(job: Job) {
  try {
    await watch(job.taskId === null ? await send(job) : job);
  } catch (error) {
    if (stopping.signal.aborted) return;
    await db.jobs.update(job.id, { error: String(error) });
  }
}

// 5. 起動時に終わっていない仕事をすべて再開する
for (const job of await db.jobs.unfinished()) void resume(job);
```

## 自動化を呼び出す

`aw.automations.signal(input, options?)` で、有効な外部呼び出し（`signal`）の自動化へ呼び出しを送信します。`alpacawork automation signal` と同じ操作です。事前に自動化を作成して有効にし（[作成から有効化までの手順](README.md#作成から有効化までの手順)）、ID は画面または `aw.automations.list()` で確認します。

```ts
import { AlpacaworkClient } from '@alpacakit/alpacawork-sdk';

const aw = new AlpacaworkClient({ server: 'http://127.0.0.1:5499' });

// 1. 自動化を呼び出す（同じ出来事を送り直すときも同じ key を使う）
const key = 'build-42';
const sent = await aw.automations.signal({
  automationId: 'A1',
  key,
  data: { status: 'failed' },
});

if (sent.receipt.status === 'skipped') {
  console.error('受付時にスキップ:', sent.receipt.reasonKind);
  process.exit(1);
}

// 2. 対応する回を探す
const { runs } = await aw.automations.runs.list({ automationId: 'A1', limit: 20 });
let runNumber: number | null = null;

if (sent.receipt.status === 'accepted') {
  runNumber = runs.find(row => row.event.ref === sent.receipt.id)?.number ?? null;
} else {
  for (const row of runs) {
    if (row.event.kind !== 'signal') continue;
    const detail = await aw.automations.runs.get({ automationId: 'A1', runNumber: row.number });
    if (detail.event?.kind === 'signal' && detail.event.items.some(item => item.key === key)) {
      runNumber = row.number;
      break;
    }
  }
}

if (runNumber === null) {
  console.error('履歴に対応する回が見つかりませんでした');
  process.exit(1);
}

// 3. 終了するまで待ち、結果を読む
for (;;) {
  const { run } = await aw.automations.runs.get({ automationId: 'A1', runNumber });
  if (run.finishedAt !== null) {
    console.log({
      state: run.state, summary: run.summary, report: run.report,
      reasonKind: run.reasonKind, reason: run.reason, error: run.error,
    });
    break;
  }
  await new Promise(resolve => setTimeout(resolve, 2000));
}
```

### 入力（`AutomationSignalInput`）

| 項目 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `automationId` | `string` | 必須 | 自動化の ID（例 `A1`） |
| `key` | `string` | 任意 | 重複防止キー（1〜512文字）。自動化側では `event.items[].key` に渡る |
| `data` | [`Json`](README.md#json) | 任意 | 自動化へ渡す JSON（64 KiB まで、入れ子8段まで）。省略時は `null`。自動化側では `event.items[].data` に渡る |

### 戻り値（`AutomationSignalResult`）

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `automation` | `{ id: string; project: string \| null }` | 対象の自動化 ID とプロジェクト ID |
| `receipt.id` | `string` | 今回の呼び出しの UUID。`accepted` では開始された回の `event.ref` と一致する |
| `receipt.at` | `string` | 受付時刻（ISO 8601、UTC） |
| `receipt.status` | `'accepted' \| 'coalesced' \| 'skipped'` | 受付結果 |
| `receipt.reasonKind` | `string \| null` | `skipped` のときの理由。それ以外は `null` |
| `duplicate` | `boolean` | 同じキーの受付記録と一致して前の結果を返したとき `true` |

`receipt.status` ごとの見方と対応する回の探し方の詳細は [受付結果](incoming-webhook.md#受付結果) および [呼び出しに対応する回の検索](external-calls.md#呼び出しに対応する回の検索) にあります。新しく実行したいときは別の `key` を使います。

## 受信 URL へ送る

`sendHook(input, options?)` は、`AlpacaworkClient` を作らずに発行済みの受信 URL へ JSON を送信する関数です。CI などで、渡す設定を1つの自動化の受信 URL だけに絞りたい場合に使います。受信 URL の作成・再発行手順は [受信 Webhook（HTTP 受信 URL）](incoming-webhook.md) にあります。

サーバーに `--public-host` を設定していないと `alpacawork automation hook get` は `http://127.0.0.1:…` を返し別の PC から使えないため、別の PC や CI から呼ぶ前に [ネットワーク要件とリモート接続手順](external-calls.md#ネットワーク要件とリモート接続手順) で公開ホストを設定します。

```ts
import { sendHook } from '@alpacakit/alpacawork-sdk';

const delivered = await sendHook({
  url: process.env.ALPACAWORK_HOOK_URL!,
  key: `deploy-${process.env.GITHUB_SHA!}`,
  data: { status: 'failed' },
});

if (!delivered.automationEnabled) {
  console.log('自動化は無効です');
} else {
  console.log(delivered.result.receipt.status, delivered.result.duplicate);
}
```

### 入力（`SendHookInput`）

| 項目 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `url` | `string \| URL` | 必須 | 発行済みの受信 URL（`<オリジン>/hooks/<トークン>`） |
| `key` | `string` | 必須 | 重複防止キー（印刷可能な ASCII 1〜512文字、前後の空白なし）。`Idempotency-Key` ヘッダーで送信する |
| `data` | [`Json`](README.md#json) | 必須 | 自動化へ渡す JSON（64 KiB まで、入れ子8段まで）。自動化側では `event.items[].data` に渡る |

第2引数 `options`（`SendHookOptions`）には、`abortSignal`・`timeoutMs` に加えて `fetch` を指定できます。

### 戻り値（`SendHookResult`）

- 自動化が有効で受け付けた場合（HTTP `202`、再送の重複は `200`）: `{ automationEnabled: true, result: AutomationSignalResult }`
- 自動化が無効な場合（HTTP `204`）: `{ automationEnabled: false, result: null }`

サーバーのリストア（バックアップからの復元）後は受信 URL のトークンが変わり、古い URL は `404` になります。HTTP ステータスの詳細は [HTTP ステータスコード](incoming-webhook.md#http-ステータスコード) にあります。

## 自動化の一覧と詳細を読む

`aw.automations.list(input?, options?)` で一覧、`aw.automations.get(input, options?)` で1件の詳細を取得します。

```ts
const { automations } = await aw.automations.list({ projectId: 'P1' });
const { automation } = await aw.automations.get({ automationId: 'A1' });
```

- `automations.list`: `projectId?: string` を渡すとそのプロジェクトに絞ります。省略すると全自動化を `{ automations: AutomationListEntry[] }` で返します。
- `automations.get`: `automationId: string`（必須）を指定し、`{ automation: Automation }` を返します。

`AutomationListEntry` と `Automation` の主な項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id`・`project`・`name` | `string` / `string \| null` / `string` | 自動化の ID、プロジェクト ID、名前 |
| `enabled`・`disabledReason` | `boolean` / `string \| null` | 有効か、無効になった理由 |
| `awaitingEnable`・`everEnabled` | `boolean` | 未有効の新しい版があるか、一度でも有効になったことがあるか |
| `nextAt` | `string \| null` | 次の予定時刻 |
| `hook` | `{ exists: boolean }` | 受信 URL が作成済みか |
| `pendingSignal` | `{ count: number; firstAt: string; lastAt: string } \| null` | 待機中の外部呼び出しのまとめ情報 |
| `lastRun` | `AutomationLastRun \| null` | 最後の実行の要約（`number`・`state`・`at`・`lastAt`・`httpStatus`・`tasks`。`get` では `event` も含む） |
| `latest`・`live` | `list` はトリガーとタイムゾーン、`get` は `digest`・`savedAt`・`facts` も含む | 保存した最新の版と有効な版（未有効なら `live` は `null`） |

## 実行の履歴と結果を読む

`aw.automations.runs.list(input?, options?)` で新しい順に履歴一覧を取得し、`aw.automations.runs.get(input, options?)` で1回分の詳細とイベントを取得します。

```ts
const page = await aw.automations.runs.list({ automationId: 'A1', limit: 20 });
if (page.nextCursor !== null) {
  const nextPage = await aw.automations.runs.list({
    automationId: 'A1',
    limit: 20,
    cursor: page.nextCursor,
  });
}

const { run, event } = await aw.automations.runs.get({ automationId: 'A1', runNumber: 1 });
```

### `automations.runs.list` の入力（`AutomationRunListInput`）

| 項目 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `automationId` | `string` | 任意 | 自動化 ID で絞り込む |
| `taskId` | `string` | 任意 | 作成したタスク ID で絞り込む |
| `projectId` | `string` | 任意 | プロジェクト ID で絞り込む |
| `limit` | `number` | 任意 | 取得件数（1〜200、既定 `50`） |
| `cursor` | `string` | 任意 | 前ページの `nextCursor` |

戻り値（`AutomationRunListResult`）は `{ runs: AutomationRunSummary[], nextCursor: string | null }` です。

### `automations.runs.get` の入力と戻り値

入力（`AutomationRunGetInput`）は `{ automationId: string, runNumber: number }`（どちらも必須）です。戻り値（`AutomationRunGetResult`）は `{ run: AutomationRun, event: AutomationEvent | null }` で、保持されているイベントがない場合 `event` は `null` になります。`event` のトリガーごとの項目は [トリガーと event](triggers.md) にあります。

`AutomationRun` の主な項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `number`・`version` | `number` | 実行番号と版番号（`automations.runs.stop` の `expectedRunVersion` に渡す） |
| `state`・`phase` | `AutomationRunState` / `'trigger' \| 'run' \| 'stopping' \| null` | 実行の状態と現在の段階 |
| `finishedAt` | `string \| null` | 終了時刻。終了していなければ `null` |
| `summary`・`report` | `string \| null` | `done` のときに `run` が返した要約と詳細な報告 |
| `reasonKind`・`reason` | `string \| null` | `skipped`・`stopped` の理由の種類と説明（`failed` 時も入る） |
| `trigger` | `{ run: boolean; reason: string } \| null` | `trigger` 関数の判定結果 |
| `error` | `AutomationRunError \| null` | `failed` のときの詳細（`code`・`message`・`file`・`line`） |
| `operations` | `AutomationRunOperation[]` | 各操作の記録 |
| `output` | `{ stream: 'stdout' \| 'stderr'; text: string }[]` | プログラムの標準出力・標準エラー |

### 実行の状態

`run.state`（`AutomationRunState`）の値です。`finishedAt` が `null` でなければ、その回は終了しています。

| `state` | 意味 |
| --- | --- |
| `waiting` | 待機中 |
| `running` | 実行中 |
| `done` | 完了（`run` が正常に終了した。自動化が作成したタスクの成否は含まない） |
| `skipped` | スキップ（`trigger` が `run: false` を返した、上限に該当した、または動き出す前に中止した） |
| `failed` | 失敗（プログラムの例外、操作エラー、起動失敗、時間切れなどで終了した） |
| `stopped` | 中止（`run` の実行中に中止した、または操作上限に達した） |

## 実行を止める

`aw.automations.runs.stop(input, options?)` で、待機中（`waiting`）または実行中（`running`）の自動化の回を中止します。

```ts
const { run } = await aw.automations.runs.get({ automationId: 'A1', runNumber: 1 });
if (run.state === 'waiting' || run.state === 'running') {
  const stopped = await aw.automations.runs.stop({
    automationId: 'A1',
    runNumber: run.number,
    expectedRunVersion: run.version,
  });
  console.log(stopped.run.state, stopped.run.phase);
}
```

入力（`AutomationRunStopInput`）は `automationId`・`runNumber`・`expectedRunVersion` の3つ（すべて必須）です。`expectedRunVersion` には事前に読んだ `run.version` を渡します。サーバー側の `version` が変わっていた場合は `AlpacaworkError`（`code: 'conflict'`）で拒否されます。

## 失敗したとき

呼び出し中の失敗は、単一のクラス `AlpacaworkError` として投げられます（`error instanceof AlpacaworkError` で判別します）。`new AlpacaworkClient` の引数（`options`・`server`・`timeoutMs`）や `sendHook` の `input`・`url` の形式不正は `TypeError` になり、各メソッド呼び出し時の引数・`options`・`opId`・`ai` 形式・`sendHook` の `key`・`data` 不正やリダイレクト（HTTP 3xx）は `AlpacaworkError`（`code: 'invalid'`）になります。

```ts
class AlpacaworkError extends Error {
  code: 'invalid' | 'not_found' | 'forbidden' | 'conflict' | 'limit'
      | 'temporary' | 'unknown_result' | 'timeout' | 'aborted';
  operation: string;       // 例 'tasks.request'
  opId: string | null;     // 書く操作の送り直し用 ID（X-Alpacawork-Op-Id）
  detail: Json | null;     // サーバーの補足情報
}
```

| `code` | 意味 | 次にする事 |
| --- | --- | --- |
| `invalid` | 引数・形式・URL が合わない | 引数や設定を直す |
| `not_found` | その ID の対象がない、または見えない | ID を確かめる |
| `forbidden` | 見えるが、その操作は許されていない | 実行環境や権限を見直す |
| `conflict` | 今の状態ではできない（問いが既に閉じた、`expectedRunVersion` 不一致、重複キーに別本文など） | 読み直して決め直す |
| `limit` | 上限に達した | 上限を確認し、時間をおく |
| `temporary` | 今は使えない（`detail.reason`: `'unreachable'`・`'no_ai'` など） | 時間をおいてやり直す |
| `unknown_result` | 書く操作を送ったが結果が分からない（送信後の時間切れ・中断・切断を含む） | 同じ `opId` と同じ引数で送り直す（下を参照） |
| `timeout` | `timeoutMs` が過ぎた | `tasks.wait` なら仕事は継続中。待ち直すか `tasks.stop` |
| `aborted` | `abortSignal` で中断した | 何もしない（`tasks.wait` なら仕事は継続中） |

```ts
import { AlpacaworkError } from '@alpacakit/alpacawork-sdk';

try {
  await aw.tasks.request({ taskId, instruction: 'Continue with step 2.' }, { opId });
} catch (error) {
  if (error instanceof AlpacaworkError) {
    console.error(error.operation, error.code, error.opId, error.detail);
  } else {
    throw error;
  }
}
```

### 送り直しと重複

- **SDK の自動再送**: 書く操作（`tasks.*` の書込み・`automations.signal`・`automations.runs.stop`・`sendHook`）で送信後に応答が途切れるなど結果が確定しなかった場合、SDK は同じ `opId`（`sendHook` は同じ `Idempotency-Key`）のまま `timeoutMs` の範囲内で初回を含め最大 3 回（250 ms・1,000 ms 待機）自動で再送します。それでも確定しない場合に `unknown_result` を投げます。読む操作は自動再送しません。
- **タスクの書く操作（`tasks.create`・`tasks.request`・`tasks.createAndRequest`・`tasks.answer`・`tasks.comment`・`tasks.stop`）**: 呼び出し前に識別子（1〜256文字の可視 ASCII 文字列。例: UUID）を作って保存し、第2引数の `{ opId }` に渡します。`unknown_result` や `temporary` が出たら、同じ `opId` と同じ引数で送り直せば前の結果が返り、二重に作成・依頼されません。`error.opId` からも送信に使った ID を確認できます（CLI の `alpacawork --server <server> operation get --op-id <opId>` でも確認可能です）。
- **`automations.signal`・`sendHook`**: 受付記録が残っている間（対応する回の終了から7日以内、かつリストア前）に同じ `key` と同じ `data` で送り直せば前の受付結果が返り（`duplicate: true`）、二重に実行されません。`key` を省略した場合やリストア後・保持期間経過後は、先に `automations.runs.list` で実行履歴を確認します。
- **`automations.runs.stop`**: `automations.runs.get` で最新の状態を読み、まだ止まっていなければ新しい `run.version` で呼び直します。

## 関数と型の一覧

公開する値（クラスと関数）は `AlpacaworkClient`、`sendHook`、`AlpacaworkError` の3つです。

| 関数 | 用途 |
| --- | --- |
| `aw.tasks.create` | タスクを作成する（依頼しない） |
| `aw.tasks.request` | タスクへ作業を依頼する |
| `aw.tasks.createAndRequest` | タスクを作成してすぐ依頼する（1回の保存） |
| `aw.tasks.wait` | `task.waitingFor` が `'ai'` でなくなるまで待つ |
| `aw.tasks.answer` | 利用者あての問いに答える |
| `aw.tasks.comment` | タスクにコメントを記録する |
| `aw.tasks.stop` | タスクと配下の子タスク・実行中 Run を止める |
| `aw.tasks.get` | タスクの詳細を取得する |
| `aw.tasks.list` | 条件に合うタスク一覧を取得する |
| `aw.runs.get` | AI の実行（Run）の状態と最後の返答を取得する |
| `aw.coordinator.getContext` | コーディネーターのメモとその後の発言を読む |
| `aw.automations.list` | 自動化の一覧を取得する |
| `aw.automations.get` | 自動化の詳細を取得する |
| `aw.automations.signal` | 外部呼び出しの自動化を呼ぶ |
| `aw.automations.runs.list` | 自動化の実行履歴一覧を取得する |
| `aw.automations.runs.get` | 自動化の実行詳細とイベントを取得する |
| `aw.automations.runs.stop` | 待機中・実行中の自動化の回を止める |
| `sendHook` | 発行済みの受信 URL へ送信する |

すべての入力・出力・イベント・エラーの型定義はパッケージの型宣言ファイル（`dist/index.d.ts`）に含まれます。自動化の作成・有効化や、確認待ちタスクの受け入れ・差し戻しは画面または CLI を使います。

## 対応する環境

- Node.js 22 以上（`>=22`）、ESM（`import`）専用です。CommonJS の `require` は対応の範囲外です。
- ブラウザからは使えません。alpacawork サーバーは異なる `Origin` からのリクエストを拒否します。
