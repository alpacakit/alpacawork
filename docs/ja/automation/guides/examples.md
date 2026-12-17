# 見本のプログラム

よくある自動化パターンの `main.ts` 全体例です。ファイル構成や各操作の仕様は [プログラムの書式](../reference/program.md)・[context の操作](../reference/context.md) にあります。

画面の AI の札はハンドラーの第 2 引数（`aw`）を使った直接呼び出しを静的に解析して作ります。札に表示するには `ai` と `purpose` を呼び出しのオブジェクトに直接、文字どおりに書きます（フォールバック配列に文字列と変数が混在する場合は静的に読めた名前だけが札に出ます。スプレッド・計算プロパティを含む呼び出しや `ai` を変数で渡す呼び出しは実行できても札が出ず、`purpose` を変数にすると説明なしの札になります）。

## 見本 1: あなたの指示から決まりを拾い、記憶に書き足してタスクにする

`condition` で短い指示を除外し、`agent.run` で構造化抽出だけを行わせ、記憶フォルダ（`folder.get`・`folder.put`）への集計とタスク作成（`tasks.createAndRequest`）をコード側で行う例です。

```ts
import type { ConditionHandler, Config, RunHandler } from 'alpacawork';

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
const TITLE = 'Propose project rules from repeated instructions';

/** Extract recurring rules into folder memory and open a task at 3 occurrences. */
export const run: RunHandler<typeof config> = async (event, aw) => {
  const { z } = aw;

  // 1. 記憶を読む（なければ空）
  const file = await aw.folder.get({ path: PATH });
  const rules: Rule[] = JSON.parse(file.content ?? '[]');

  // 2. AI は答えるだけ。記憶の保存やタスク作成はさせない
  const { reply } = await aw.agent.run({
    ai: 'reader',
    purpose: '指示からルールを抜き出す',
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
      // 出たタスクは直近 5 件だけ残す
      hit.tasks = [...hit.tasks.filter(id => id !== event.task.id), event.task.id].slice(-5);
    }
  }
  const saved = await aw.folder.put({
    path: PATH, content: JSON.stringify(rules, null, 2), expectedDigest: file.digest,
  });

  // 4. 3 回に達して、まだ頼んでいない決まりだけをタスクにする
  const ripe = rules.filter(r => r.count >= 3 && r.askedIn === null);
  if (ripe.length === 0) return { summary: `Counted ${reply.found.length} rule(s).` };
  const { taskId } = await aw.tasks.createAndRequest({
    purpose: 'ルールの提案をまとめるタスク',
    title: TITLE,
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

- 人・CLI・タスク AI が同じ記憶ファイルを同時に書き換えると `folder.put` は `conflict` になるため、上書きを続ける場合は `folder.get` で読み直してから保存し直します。
- 手順 5 の保存だけが失敗したときの重複作成を防ぎたい場合は、手順 4 の前に `tasks.list({ createdByThis: true, title: TITLE })` で確認します。
- `tasks.create` と `tasks.request` を分けて書く場合は、依頼が確実に拒否されたときだけ `tasks.stop` を呼びます（`unknown_result` のときは止めません）。

```ts
import type { AlpacaworkError } from 'alpacawork';

const { taskId } = await aw.tasks.create({
  title: TITLE,
  awaitReview: true,
});
try {
  await aw.tasks.request({
    taskId,
    ai: 'worker',
    purpose: 'ルールの提案をまとめるタスク',
    instruction: 'The rules in the reference data were given 3 times or more. Propose where each belongs.',
    data: { rules: ripe.map(({ rule, count, tasks }) => ({ rule, count, tasks })) },
  });
} catch (error) {
  const refused = ['invalid', 'forbidden', 'conflict', 'limit', 'temporary'];
  if (refused.includes((error as AlpacaworkError).code)) await aw.tasks.stop({ taskId });
  throw error;
}
```

## 見本 2: 知らせを仕分けして必要なときだけタスクにする

`coordinator.getContext()` で直近の決定を読み、`agent.run` に仕分けだけをさせ、タイトルや使う AI をスキーマで検証してからタスクを作る例です。`summary` は改行なし 300 文字以内の制約があるため、AI の返答は 1 行に整えて渡します。特定のプロジェクト（`--under <projectId>`）に登録して使う前提です（全プロジェクト向けとして `--under` なしで登録する場合は、`agent.run` と `tasks.createAndRequest` に `projectId` を明示しないと `invalid` になります）。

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

const oneLine = (text: string, max = 300) => text.replace(/\s+/g, ' ').trim().slice(0, max);

/** Triage incoming notices with coordinator context and create a task when needed. */
export const run: RunHandler<typeof config> = async (event, aw) => {
  const { z } = aw;
  const notices = event.items.map(item => item.data);
  const coordinator = await aw.coordinator.getContext();

  const { reply } = await aw.agent.run({
    ai: 'sorter',
    purpose: '知らせへの対応が必要かを仕分けする',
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
  if (reply.task === null) return { summary: oneLine(`No task: ${reply.reason}`) };

  const { taskId } = await aw.tasks.createAndRequest({
    purpose: '仕分けた知らせへの対応タスク',
    title: reply.task.title,
    instruction: reply.task.instruction,
    data: { notices },
    ai: reply.task.owner,
  });
  return { summary: oneLine(`Asked in ${taskId}: ${reply.reason}`) };
};
```

- `tasks.createAndRequest` の `ai: reply.task.owner` は実行時に有効な書き方ですが、`ai` を変数で渡しているため、画面の AI の札にはこのタスク依頼（`purpose` を書いていても）は抽出されません。
- コーディネーターのコンテキストを使わない場合は、`uses.coordinator`・`getContext` の行・`data.coordinator`・プロンプトの 1 文を省きます。

## 見本 3: コーディネーター役の AI に判断からタスク作成・依頼まで任せる

プロジェクト方針に従った判断・タスク作成・責任者の選定と依頼までを、画面のコーディネーターと同じように `coordinator.run` へ任せる例です。特定のプロジェクト（`--under <projectId>`）に登録して使う前提です（全プロジェクト向けとして `--under` なしで登録する場合は、`coordinator.run` に `projectId` を明示しないと `invalid` になります）。

```ts
import type { Config, RunHandler } from 'alpacawork';

export const config = {
  on: { event: 'signal' },
  limits: { perDay: 30, tasksPerRun: 2 },
  uses: { coordinator: true },
} satisfies Config;

const oneLine = (text: string, max = 300) => text.replace(/\s+/g, ' ').trim().slice(0, max);

/** Let the coordinator inspect notices and create tasks for items needing action. */
export const run: RunHandler<typeof config> = async (event, aw) => {
  const { reply, taskIds, refusedByLimit } = await aw.coordinator.run({
    purpose: '知らせへの対応を判断してタスクを頼む',
    prompt: 'Look at the notices in data.notices. Create and request a task only for those that need action.',
    data: { notices: event.items.map(item => item.data) },
  });
  const note = refusedByLimit > 0 ? ` (${refusedByLimit} refused by the limit)` : '';
  const body = taskIds.length > 0 ? `Tasks: ${taskIds.join(', ')}` : (oneLine(reply) || 'No action needed.');
  return { summary: oneLine(body + note) };
};
```

## 見本 4: 朝の見回り（既存タスクを読み、必要なときだけ追加で依頼する）

`tasks.list` で最新の 100 件から、最終更新（`updatedAt`）から 2 日以上あなたを待っているタスクを絞り、見回り用タスクがあれば `canRequest` を確認して同じタスクへ追加依頼する例です（`updatedAt` はタスク内容の最終更新時刻で、待機時間の目安として使います。100 件を超える場合は `nextCursor` で続きを読む処理を加えます）。特定のプロジェクト（`--under <projectId>`）に登録して使う前提です（全プロジェクト向けとして `--under` なしで登録する場合は、`tasks.createAndRequest` に `projectId` を明示しないと `invalid` になります）。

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
  // 1. 新しい順 100 件から、最終更新から 2 日以上あなたを待っているタスクを絞る（100 件超は nextCursor で続きを読む）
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
    const { taskId } = await aw.tasks.createAndRequest({ purpose: '朝の見回りのまとめタスク', title: TITLE, instruction: INSTRUCTION, data, ai: 'worker' });
    return { summary: `Started ${taskId} for ${stuck.length} task(s).` };
  }

  // 3. あれば状態を確認し、頼めるときだけ追加で依頼する（責任者がいるので ai は書かない）
  const { task } = await aw.tasks.get({ taskId: first.id });
  if (task.waitingFor === 'ai') return { summary: `${task.id} is still working.` };
  if (!task.canRequest) {
    return { summary: `${task.id} cannot take a request (${task.waitingFor ?? task.state}).`, notify: true };
  }
  const { runId } = await aw.tasks.request({ taskId: task.id, purpose: '朝の見回りの追加依頼', instruction: INSTRUCTION, data });
  return { summary: `Asked ${task.id} again (${runId}) for ${stuck.length} task(s).` };
};
```
