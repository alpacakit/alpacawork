# SDK のはじめ方（ベータ）

Node.js の外部プログラムや CI のスクリプトから alpacawork サーバーへ接続するための SDK（`@alpacakit/alpacawork-sdk`）の導入手順と利用例です。各関数・引数・戻り値・エラーの完全な仕様は [SDK リファレンス](reference.md) にあります。

このパッケージはベータ版です。公開する関数や型の形は今後変わりえます。自動化の作成・有効化や、確認待ちタスクの受け入れ・差し戻しは画面または CLI で行います。

## 対応する環境とインストール

- 動作環境は Node.js 22 以上（`>=22`）、ESM（`import`）専用です。CommonJS（`require`）とブラウザは対象外です（サーバーは異なる `Origin` を拒否します）。
- 本体の `alpacawork` パッケージは不要で、型定義もパッケージに含まれます。
- ベータ版のため `latest` タグがありません。`@beta` を付けてインストールします。

```sh
npm install @alpacakit/alpacawork-sdk@beta
```

## 接続の入口と権限

入口は 2 つあります。実行結果の読み取りやタスク操作も行うなら `AlpacaworkClient`、発行済みの受信 URL へ送るだけなら `sendHook` を選びます。

| 入口 | 使う場面 | 必要な情報 | できること |
| --- | --- | --- | --- |
| `new AlpacaworkClient({ server })` | 手元のツールや信頼できる環境 | サーバーの URL（オリジン） | タスク操作・Run 参照・コーディネーター参照・自動化の一覧/詳細/呼び出し/履歴取得/実行中止 |
| `sendHook({ url, key, data })` | CI や外部スクリプト | 発行済みの受信 URL | 発行先の 1 つの自動化を呼び出すだけ |

- alpacawork サーバーには認証機能がなく、受信 URL（`/hooks/...`）とすべての API を同じ入口で受けます。`sendHook` を使うと CI へ渡す設定を受信 URL だけに絞れますが、ネットワーク上でサーバーに接続できる環境からの権限そのものを絞る仕組みは現時点ではありません。
- 別の PC や CI から接続するネットワーク設定は [リモート接続の設定](../guides/remote-connection.md) にあります。

### 実行環境による権限の違い

SDK がサーバーへ送る実行元の印は、alpacawork が実行環境へ渡す専用トークン（タスク Run の `ALPACAWORK_RUN` + `ALPACAWORK_RUN_TOKEN`、または自動化プログラムの `ALPACAWORK_PROGRAM_TOKEN`）だけです。Claude Code や Codex などの会話の印は拾いません。

| 実行環境 | 誰として扱うか | できること |
| --- | --- | --- |
| 印なし（通常のスクリプト・アプリ） | あなた（人） | SDK の全操作をどのタスクにも呼べる。`tasks.request` は開いている問いや確認待ちを閉じて作業を再開する |
| タスクの Run 内（`ALPACAWORK_RUN` + `ALPACAWORK_RUN_TOKEN` あり） | その Run | 自分のプロジェクトの参照、`tasks.comment`、同じプロジェクトの `automations.signal`（自動化が作ったタスクの Run を除く）。ほかは `forbidden` |

### 自動化の中（`context`）との違い

自動化プログラム（`main.ts`）の中では `@alpacakit/alpacawork-sdk` を `import` せず、`condition`・`run` の第 2 引数（[context の操作](../reference/context.md)）を使います。タスク・Run・コーディネーターの操作は基本の名前と戻り値が共通ですが、次の点が異なります。

| 点 | 自動化の中（`context`） | 外部 SDK（`AlpacaworkClient`） |
| --- | --- | --- |
| 作成時の `projectId`（`tasks.create`・`tasks.createAndRequest`） | 省略可 | 必須 |
| `ai` の指定（`tasks.request`・`tasks.createAndRequest`） | `config.uses.ai` に定義した名前（`string \| string[]`） | `{ agent, model?, effort? }`（`Ai \| Ai[]`） |
| 自動化が作ったタスクの絞り込み（`tasks.list`） | `createdByThis: true`（ほかに `createdToday` あり） | `automationId`（`createdByThis`・`createdToday` はなし） |
| 書く操作の `urgent`・`opId` | `urgent` あり、`opId` なし | `urgent` なし、第 2 引数に `opId` あり |
| 片方にしかない操作 | `agent.run`・`coordinator.run`・`folder.*`・`destinations.*`・`automation.*`・`z` | `tasks.answer`・`automations.*`・`sendHook` |

## サーバーの向き先を調べる

- 同じ PC で動いているサーバーの URL（ポート含む）は `alpacawork status` で確認します（既定は `http://127.0.0.1:5499`）。
- プロジェクト ID（例 `P1`）は `alpacawork task list --kind project` で確認します。
- 別の PC からは `https://work.example.ts.net` のように `https:` のオリジンを指定します（`server` の形式ルールは [new AlpacaworkClient(options)](reference.md#new-alpacaworkclientoptions) にあります）。
- SDK は環境変数 `ALPACAWORK_SERVER` を自動では読みません。環境変数から渡す場合は `new AlpacaworkClient({ server: process.env.ALPACAWORK_SERVER! })` のように明示します。

## 例 1: タスクを作って依頼し、質問に答えて結果を読む

タスクを作成・依頼し、AI の番が終わるまで待ち、質問があれば答えて結果（`report` と `lastRun` の返答）を読み、さらに追加依頼する例です。

```ts
import { AlpacaworkClient } from '@alpacakit/alpacawork-sdk';

const aw = new AlpacaworkClient({ server: 'http://127.0.0.1:5499' });

// AI の番でなくなるまで待つ。問いが開いたら答えてまた待つ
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

// 先に状態で確認してから結果を読む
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

// 2. 同じタスクへ追加依頼する（責任者がいるので ai は書かない）
await aw.tasks.request({
  taskId,
  instruction: 'Also fix the flaky one named in the reference data.',
  data: { test: 'retry.spec.ts' },
});
await show(taskId);
```

`tasks.wait` の代わりに `tasks.get` でポーリングして待つ場合は次のように書けます。

```ts
const deadline = Date.now() + 30 * 60_000;
let { task } = await aw.tasks.get({ taskId });
while (task.waitingFor === 'ai') {
  if (Date.now() > deadline) throw new Error('Timed out');
  await new Promise(resolve => setTimeout(resolve, 5000));
  ({ task } = await aw.tasks.get({ taskId }));
}
```

## 例 2: 自動化を呼び出して結果を読む

有効な外部呼び出し（`signal`）の自動化へ送信し、対応する実行回を見つけて終了まで待つ例です。`AUTOMATION_ID` には画面または `aw.automations.list()` で確認した `signal` 自動化の ID（例 `A3`）を渡します。受付後の回の探し方と見つからない場合の条件は [受付結果と対応する回の追跡](../guides/external-calls.md#受付結果と対応する回の追跡) にあります。

```ts
import { AlpacaworkClient } from '@alpacakit/alpacawork-sdk';

const aw = new AlpacaworkClient({ server: 'http://127.0.0.1:5499' });
const automationId = process.env.AUTOMATION_ID ?? 'A3';

// 1. 自動化を呼び出す（同じ出来事を再送するときも同じ key を使う）
const key = 'build-42';
const sent = await aw.automations.signal({
  automationId,
  key,
  data: { status: 'failed' },
});

if (sent.receipt.status === 'skipped') {
  console.error('受付時にスキップ:', sent.receipt.reasonKind);
  process.exit(1);
}

// 2. 対応する回を探す（最大 5 ページまで新しい順にたどる）
let runNumber: number | null = null;
let cursor: string | undefined;

for (let page = 0; page < 5 && runNumber === null; page++) {
  const { runs, nextCursor } = await aw.automations.runs.list({
    automationId,
    limit: 50,
    ...(cursor ? { cursor } : {}),
  });

  if (sent.receipt.status === 'accepted') {
    runNumber = runs.find(row => row.event.ref === sent.receipt.id)?.number ?? null;
  } else {
    for (const row of runs) {
      if (row.event.kind !== 'signal') continue;
      const detail = await aw.automations.runs.get({ automationId, runNumber: row.number });
      if (detail.event?.kind === 'signal' && detail.event.items.some(item => item.key === key)) {
        runNumber = row.number;
        break;
      }
    }
  }

  if (nextCursor === null) break;
  cursor = nextCursor;
}

if (runNumber === null) {
  console.error('履歴に対応する回が見つかりませんでした（スキップまとめや 20 件超過の可能性）');
  process.exit(1);
}

// 3. 終了するまで待ち、結果を読む
for (;;) {
  const { run } = await aw.automations.runs.get({ automationId, runNumber });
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

## 例 3: 受信 URL へ送る（`sendHook`）

`AlpacaworkClient` を作らず、発行済みの受信 URL（[受信 Webhook](../guides/incoming-webhook.md)）へ JSON を送る例です。別の PC や CI から呼ぶ前にサーバーへ `--public-host` を設定してください（[リモート接続の設定](../guides/remote-connection.md)）。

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

## 例 4: 長く動くアプリで中断と `opId` による再送を扱う

送信前に `opId` を自前の保存先へ記録しておき、`unknown_result` や `temporary` では同じ `opId` と同じ引数で送り直します。終了シグナル時は `abortSignal` で待ちだけをやめ（AI の作業は続きます）、次回起動時に再開します。

```ts
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { AlpacaworkClient, AlpacaworkError } from '@alpacakit/alpacawork-sdk';

const aw = new AlpacaworkClient({ server: 'https://work.example.ts.net' });
const stopping = new AbortController();
process.on('SIGTERM', () => stopping.abort());

// db はアプリの保存先。Job = { id, opId, input, taskId, runId, result, error }
// askAppUser はアプリの利用者に問いを見せて答えを待つ関数

async function start(input: Job['input']) {
  const job = await db.jobs.insert({ opId: randomUUID(), input, taskId: null, runId: null, result: null, error: null });
  void resume(job);
}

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
      if (error.code === 'aborted') return;        // 次回起動で再開できる
      if (error.code === 'conflict') continue;     // 問いが画面などで既に閉じていた
      if (error.code !== 'timeout') throw error;   // 時間切れ: 作業は続いているので待ち直す
    }
  }
}

async function resume(job: Job) {
  try {
    await watch(job.taskId === null ? await send(job) : job);
  } catch (error) {
    if (stopping.signal.aborted) return;
    await db.jobs.update(job.id, { error: String(error) });
  }
}

for (const job of await db.jobs.unfinished()) void resume(job);
```
