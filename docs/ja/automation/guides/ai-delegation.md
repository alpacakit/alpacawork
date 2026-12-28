# AI に仕事を任せる

自動化の中から AI を動かす方法の選び方と書き方です。各操作の入力・戻り値・エラーの完全な仕様は [context の操作](../reference/context.md) にあります。

## 3 つの方法の使い分け

AI に答えさせるだけなら `agent.run`、タスクを作って作業を任せるなら `tasks.createAndRequest` / `tasks.request`、方針と文脈から判断ごと任せるなら `coordinator.run` を使います。

| 比べる項目 | `agent.run` | `tasks.createAndRequest` / `tasks.request` | `coordinator.run` |
| --- | --- | --- | --- |
| 目的 | 抽出・分類・判定・要約など、AI に答えさせるだけ | タスクを作ってコード編集・調査・報告などの作業を任せる | プロジェクト方針と会話の文脈から判断させ、要ればタスク作成・依頼までさせる |
| AI が読むもの | `prompt` と `data` のみ | 依頼文・`data`・タスクの記録・プロジェクト方針 | 画面のコーディネーターと同じ指示（`coordinator.md`・メモと発言）・プロジェクト方針・`prompt`・`data` |
| AI ができる操作 | alpacawork の参照のみ | 通常のタスク責任者としての作業・報告・質問 | 対象プロジェクト直下のタスク作成・責任者配置・依頼・コメント・参照のみ |
| 呼べる場所 | `condition`・`run` | `run` のみ | `run` のみ |
| 必要な `config` | なし（`ai` 指定時は `uses.ai`） | `limits.tasksPerRun >= 1`（`ai` 指定時は `uses.ai`） | `uses.coordinator: true` と `limits.tasksPerRun >= 1` |
| 構造化出力（`schema`） | 対応（`aw.z`） | なし | なし（`reply`・`taskIds`・`refusedByLimit` が返る） |
| プレビュー時の動作 | 実際に AI が動く（プロジェクトごと 1 日上限 50 回） | 実行しない（仮 ID を返す） | AI を動かさず仮の結果を返す |

- コーディネーターのメモや直近の発言を踏まえつつ、タスクの作成条件や使う AI はコードで固定したい場合は、`aw.coordinator.getContext()` の結果を `agent.run` の `data` に渡し、返答を検証してから `tasks.createAndRequest` を呼びます（[見本 2](examples.md#見本-2-知らせを仕分けして必要なときだけタスクにする)）。
- `agent.run` と `coordinator.run` はどちらも画面のコーディネーター会話に入りません。`coordinator.run` が作ったタスクはプロジェクト直下に通常どおり表示されます。
- 各操作の `purpose` に短い説明を書くと、自動化の「設定」タブの「条件」「実行内容」の欄に出る、使う AI の表示（AI の札）に出ます。書き方の制約は [引数を省略したときの既定値](../reference/context.md#引数を省略したときの既定値) にあります。

## `config.uses.ai` とフォールバック配列

特定のモデルを指定するときは、`config.uses.ai` に名前を定義し、操作の `ai` 引数に渡します。例の `agent` と `model` は、自分の環境に登録してある AI に置き換えて使います。

```ts
export const config = {
  on: { event: 'signal' },
  limits: { perDay: 20, tasksPerRun: 1 },
  uses: {
    ai: {
      reader: { agent: 'claude', model: 'haiku', effort: 'low' },
      worker: { agent: 'claude', model: 'sonnet', effort: 'high' },
      backup: { agent: 'claude', model: null, effort: null },
    },
  },
} satisfies Config;
```

- エージェント既定のモデルや推論の強さを使う場合は、省略せず `null` を書きます。
- `tasks.request`・`tasks.createAndRequest`・`coordinator.run` では配列（例 `ai: ['worker', 'backup']`）を渡せます。AI の利用上限に当たると次の候補へ移り、配列の末尾で止まります。`agent.run` は 1 つだけ指定します。
- `ai` を省略したときの既定の並びや、責任者がすでにいるタスクへの `tasks.request` の扱いは [引数を省略したときの既定値](../reference/context.md#引数を省略したときの既定値) にあります。

## `awaitReview` の使い分け

`tasks.create`・`tasks.createAndRequest`・`coordinator.run` の `awaitReview` で、完了後にあなたの確認待ち（`waitingFor: 'review'`）へ入れるかを決めます。

- `awaitReview: false`（既定）: 完了報告でそのまま `done` になります。定型の集計や自動通知に使います。
- `awaitReview: true`: 完了報告で確認待ちになります。人の受け入れを経て完了にしたいタスクに使います。失敗した場合もやり直しを人が決めるため、自動化からの再依頼・停止は `conflict` になります。

## `coordinator.run` の権限と注意点

`coordinator.run` の AI には、画面のコーディネーターより狭い書き込み権限が与えられます。

| 区分 | 内容 |
| --- | --- |
| できること | 対象プロジェクト直下へのタスク作成、設定画面で有効なエージェントからの責任者配置（`uses.ai` では絞られない）、作ったタスクやこの自動化が直接作った既存タスクへの依頼、それらのタスクやイベント元のタスクへのコメント記録、対象プロジェクト内の参照 |
| できないこと | 問いへの回答・受け入れ・停止・責任者交代・値の書き換え・設定やメモの変更、あなたの言葉としての引用（`--from-user` / `--quote`）、別プロジェクトへの操作。確認したい事項は `reply` に書いて終了する |

AI が作成・依頼したタスクも `limits.tasksPerRun` に数えられ、上限超過分は `refusedByLimit` に件数が返ります。すでに書き込んだ後に AI の利用上限に当たった場合は次の候補へ移らず、`AlpacaworkError`（`code: 'temporary'`、`detail.reason: 'ai_limit_after_write'`、`detail.taskIds` 付き）で失敗します。

実行フォルダは Run ごとの空フォルダで起動し、`folder.*` の記憶フォルダとは別です。

## 結果を待って読む

`tasks.createAndRequest`・`tasks.request` は依頼の受付までで返り、`coordinator.run` はコーディネーター役の返答まで待ちます（作られたタスクの完了は待ちません）。自動化の中でタスクの完了を待って結果を読むときは、`tasks.wait` と `runs.get` を使います。

- 時間切れになっても依頼先の作業は続きます。長くかかる仕事は、待たずにタスクの完了で動く別の自動化（[タスク（`task`）](../reference/triggers.md#タスクtask)、`includeAutomated: true`）で結果を受け取ります。
- 外部呼び出し（`signal`）の自動化の `run` 関数内で、[`config.uses.ai` とフォールバック配列](#configusesai-とフォールバック配列) に定義した `worker` を使ってタスクを依頼する例です。既存の自動化へ組み込むときは、`worker` の定義と一緒に `limits.tasksPerRun: 1` も書きます（既定の `0` ではタスクを作れません）。AI が質問したときは答えを待たずに終えます。`AlpacaworkError` はファイル先頭で `import type { AlpacaworkError } from 'alpacawork';` として読み込みます。

```ts
const { taskId } = await aw.tasks.createAndRequest({
  title: 'Summarize recent failures',
  instruction: 'Summarize the errors in the reference data.',
  data: { items: event.items },
  ai: 'worker',
});

// プレビューでは仮のタスクがすぐ返るため、待つ前に終える
if (aw.preview) return { summary: `Previewed task creation (${taskId}).` };

const waited = await aw.tasks.wait({ taskId }, { timeoutMs: 5 * 60_000 }).catch((error: AlpacaworkError) => {
  if (error.code === 'timeout') return null;
  throw error;
});
if (waited === null) return { summary: `${taskId} is still running.`, notify: true };

const { task } = waited;
if (task.state !== 'done' && task.waitingFor !== 'review') {
  return { summary: `${task.id} ended in ${task.state} (${task.waitingFor ?? 'none'}).`, notify: true };
}

let reply = task.report?.description ?? '';
if (reply === '' && task.lastRun !== null) {
  const { run } = await aw.runs.get({ runId: task.lastRun.id });
  if (run.replyStatus === 'present') reply = run.reply;
}
return { summary: `Finished ${task.id}.`, report: reply };
```

- 依頼直後の `runId` ではなく `task.lastRun.id` を `runs.get` に渡すと、最終的な返答を読めます。
- `tasks.wait` が `aborted` で終了した場合も、依頼先タスクの作業は続きます。

## 実行枠と制限時間

- `agent.run` と `coordinator.run` は、ワークスペース全体で同時 4 つの AI 実行枠を共有します（タスクの Run とは別枠）。同じ自動化の回の中では、`agent.run` は同時 2 つまで、`coordinator.run` は 1 つずつ動きます。
- 日次の AI 呼び出し上限（自動化ごとの `aiCallsPerDay`・プレビュー・ワークスペース全体 200 回）は [config.limits](../reference/program.md#configlimits) にあります。全体 200 回に達したときは、翌日の 0 時まで画面の「確認待ち」の上部と自動化の一覧に表示されます。
- AI 実行枠の空き待ち時間と `timeoutMs` の扱いは [操作オプション（OperationOptions・WaitOptions）](../reference/context.md#操作オプションoperationoptionswaitoptions) にあります。
