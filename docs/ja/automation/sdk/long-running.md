# 長く動くアプリでの中断と再送

常駐アプリやワーカーから SDK を使うときに、`SIGTERM` での中断と、同じ依頼を二重に作らないための番号（`opId`）による重複防止・再開を扱う例です。基本的な導入手順は [SDK のはじめ方](README.md)、再送仕様は [自動再送と重複防止](reference.md#自動再送と重複防止) にあります。

この例は、自前の保存先（`db`）と利用者へ問いを表示して答えを待つ処理（`askAppUser`）をすでに持つアプリへ組み込む前提です。`Job` はアプリ側で定義するレコード型で、`Job['input']` には SDK の `TaskCreateAndRequestInput` を使います。

## 送り直す（`opId`）

- この例では、タスク作成（`tasks.createAndRequest`）だけを再送の対象にしています。
- 新しい仕事を受けたときに `start` を呼び、送信前に `opId` を保存先へ記録しておきます。
- `send` は `unknown_result` や `temporary` で初回を含めて 5 回まで同じ `opId` と同じ引数で試します（SDK 自身の自動再送はこれとは別です）。
- `tasks.answer` は、問いがすでに閉じていたとき（`conflict`）や回答が届いたか未確定のとき（`unknown_result`）に待ち直します（回答が届いていれば作業の続きを待ち、届いていなければ同じ問いがもう一度返ります）。ほかの失敗は `error` に残します。

## 止める（`SIGTERM`）

- ジョブの保存と進行中の処理は `running` で追跡し、`SIGTERM` を受けたら `stopping.abort()` で停止を知らせ、実行中の処理が落ち着くのを待ってから `db.close()` で保存先を閉じて終了します。
- `start` は停止中（`stopping.signal.aborted`）なら新しい仕事を受けずに例外を投げます。
- `stopping.signal` は作成再送の待機（`sleep`）・`tasks.wait`・`askAppUser` を中断します。すでに送った作成要求や回答要求の通信自体は途中で止めず、AI の作業もサーバー側で続きます。

## 次に起動したとき

- 未完了ジョブ（`result` も `error` も `null` のジョブ）を `db.jobs.unfinished()` で読み出し、`taskId` が未保存なら同じ `opId` で `send` をやり直し、保存済みなら `watch` で待ち直します。
- 5 回まで試しても失敗したジョブや途中で失敗したジョブは `error` に理由が残り、自動では再開されません。原因を直したあとで `error` を `null` に戻せば、次の起動で同じ `opId` のまま再開されます。

## コード例

```ts
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  AlpacaworkClient,
  AlpacaworkError,
  type TaskCreateAndRequestInput,
  type TaskQuestion,
} from '@alpacakit/alpacawork-sdk';

const aw = new AlpacaworkClient({ server: 'https://work.example.ts.net' });
const stopping = new AbortController();
const running = new Set<Promise<unknown>>();

// db（db.close() を含む）・Job・askAppUser はアプリ側で用意する前提の部品
// Job = { id: string; opId: string; input: TaskCreateAndRequestInput; taskId: string | null; runId: string | null; result: unknown; error: string | null }
// askAppUser(job: Job, question: TaskQuestion, signal: AbortSignal): Promise<string>

process.on('SIGTERM', () => {
  if (stopping.signal.aborted) return;
  stopping.abort();
  void Promise.allSettled(running)
    .then(() => db.close())
    .finally(() => process.exit(0));
});

async function track<T>(work: Promise<T>): Promise<T> {
  running.add(work);
  try {
    return await work;
  } finally {
    running.delete(work);
  }
}

async function start(input: TaskCreateAndRequestInput) {
  if (stopping.signal.aborted) throw new Error('Shutting down');
  const job = await track(
    db.jobs.insert({ opId: randomUUID(), input, taskId: null, runId: null, result: null, error: null }));
  if (!stopping.signal.aborted) void track(resume(job));    // 停止が始まっていれば、次回起動で始める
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
      await sleep(attempt * 2000, undefined, { signal: stopping.signal });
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
      // 問いが既に閉じたか回答の届きが未確定: 届いていれば続きを待ち、届いていなければ同じ問いがもう一度返る
      if (error.code === 'conflict' || error.code === 'unknown_result') continue;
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

for (const job of await db.jobs.unfinished()) void track(resume(job));
```
