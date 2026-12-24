# AI に仕事を任せる

自動化の中から AI を動かすには 3 つの方法があり、AI に答えさせるだけなら `agent.run`、タスクを作って作業を任せるなら `tasks.createAndRequest` / `tasks.request`、方針と文脈から判断ごと任せるなら `coordinator.run` を使います。各操作の入力・戻り値・エラーの完全な表は [context の操作](../reference/context.md) にあります。

AI を呼ぶ各操作には、画面の「条件」「実行」の欄の AI の札に出る短い説明を `purpose` に書けます（省略すると「エージェントの実行」「タスクへの依頼」「コーディネーターの実行」と、呼び出しごとの既定の名前で出ます）。札はハンドラーの第 2 引数（`aw`）を使った直接呼び出しのオブジェクトリテラルを静的に解析して作るため、実行時に有効な書き方でも条件があります。`ai` と `purpose` を文字どおりの文字列で直接書いた呼び出しが札に出ます。`ai` のフォールバック配列に文字列と変数が混在する場合は静的に読めた名前だけが札に出ます。スプレッドや計算プロパティを含む呼び出し・`ai` を変数で渡す呼び出しは実行できても札が出ず（`purpose` を書いても抽出されません）、`purpose` だけを変数にすると説明なしの札になります。

## 3 つの方法の使い分け

| 点 | `agent.run` | `tasks.createAndRequest` / `tasks.request` | `coordinator.run` |
| --- | --- | --- | --- |
| 目的 | AI に答えさせるだけ（抽出・分類・判定・要約）。後続の判断や書き込みはコードが行う | タスクを作って AI に実作業を任せる（コード編集・調査・報告など） | プロジェクト方針と会話の文脈で AI 自身に判断させ、要ればタスク作成・依頼までさせる |
| AI が読むもの | `prompt` と `data` のみ（`coordinator.md` やプロジェクト方針は読まない） | 依頼文（`instruction`）・`data`・タスクの記録・プロジェクト方針 | 画面のコーディネーターと同じ起動指示（`coordinator.md`・メモとあなたの発言）・プロジェクト方針・`prompt`・`data` |
| AI ができる操作 | alpacawork の参照のみ（書く操作はすべて拒否） | 通常のタスク責任者としての作業・報告・質問 | 対象プロジェクト直下のタスク作成・責任者配置・依頼・コメント・参照のみ |
| 呼べる場所 | `condition`・`run` | `run` のみ | `run` のみ |
| 必要な `config` | なし（`ai` 指定時は `uses.ai`） | `limits.tasksPerRun >= 1`（`ai` 指定時は `uses.ai`） | `uses.coordinator: true` と `limits.tasksPerRun >= 1` |
| 構造化出力（`schema`） | 対応（`aw.z` で型付き JSON を受ける） | なし | なし（`reply`・`taskIds`・`refusedByLimit` が返る） |
| プレビュー時の動作 | 実際に AI が動く（プロジェクトごと 1 日上限 50 回） | 実行しない（仮 ID を返す） | AI を動かさず仮の結果を返す |

- 「コーディネーターのメモや直近のあなたの発言を踏まえて判断したいが、タスクの作成条件や使う AI はコードで固定したい」場合は、`aw.coordinator.getContext()` で読んだ内容を `agent.run` の `data` に渡し、返答を検証してからコード側で `tasks.createAndRequest` を呼びます（[見本 2](examples.md#見本-2-知らせを仕分けして必要なときだけタスクにする)）。
- `agent.run` と `coordinator.run` のどちらも、画面のコーディネーター会話には入りません。`coordinator.run` が作成したタスクはプロジェクト直下に通常どおり表示されます。

## `config.uses.ai` とフォールバック配列

自動化から特定のモデルを指定するときは、`config.uses.ai` に名前を定義し、操作の `ai` 引数にその名前を渡します。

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

- エージェント既定のモデルや推論の強さを使う場合は、省略せず `null` を指定します。
- `tasks.request`・`tasks.createAndRequest`・`coordinator.run` では配列（例 `ai: ['worker', 'backup']`）を渡せます。AI の利用上限に当たると次の候補へ移り、配列の末尾で止まります（設定画面の並びへは移りません）。`agent.run` は名前を 1 つだけ指定します。
- `ai` を省略したときの既定の並びや、すでに責任者がいるタスクへの `tasks.request` の扱いは [引数を省略したときの既定値](../reference/context.md#引数を省略したときの既定値) にあります。

## `awaitReview` の使い分け

`tasks.create`・`tasks.createAndRequest`・`coordinator.run` の `awaitReview` で、タスク完了後にあなたの確認待ち（`waitingFor: 'review'`）へ入れるかを決めます。

- `awaitReview: false`（既定）: 責任者が完了報告を出すとそのまま `done` になります。定型の集計や自動通知など、人の確認を挟まずに完結させたいタスクに使います。
- `awaitReview: true`: 責任者が完了報告を出すと確認待ちになります。提案の確認や、あなたの受け入れを経てから完了にしたいタスクに使います。失敗した場合も、やり直すかをあなたが決めるため、自動化からの再依頼・停止は `conflict` になります。

## `coordinator.run` の権限と注意点

`coordinator.run` の AI には、画面のコーディネーターより狭い書き込み権限が与えられます。

- できること: 対象プロジェクト直下へのタスク作成、設定画面で有効なエージェントからの責任者配置（プロジェクト方針に従って選ぶため `uses.ai` では絞られません）、作ったタスクやこの自動化が直接作った既存タスクへの依頼、それらのタスクやイベント元のタスクへのコメント記録、対象プロジェクト内の参照。
- できないこと: 問いへの回答・受け入れ・停止・責任者交代・値の書き換え・設定やメモの変更、あなたの言葉としての引用（`--from-user` / `--quote`）、別プロジェクトへの操作。答える人がいないため、確認したい事項は `reply` に書いて終了します。
- 上限と部分的な書き込み: AI が作成・依頼したタスクも `limits.tasksPerRun` に数えられ、上限超過分は `refusedByLimit` に件数が返ります（エラーにはなりません）。すでに書き込みを行った後に AI の利用上限に当たった場合は次の候補へ移らず、`AlpacaworkError`（`code: 'temporary'`、`detail.reason: 'ai_limit_after_write'`、`detail.taskIds` 付き）で失敗します。
- 実行フォルダ: Run ごとの空フォルダで起動します（`folder.*` の記憶フォルダとは別です）。

## 結果を待って読む

`tasks.createAndRequest`・`tasks.request`・`coordinator.run` は依頼の受付（またはコーディネーター役の返答）までで返り、依頼先タスクの完了までは待ちません。自動化の中でタスクの完了を待って結果を読む場合は、`tasks.wait` と `runs.get` を使います。

```ts
const { taskId } = await aw.tasks.createAndRequest({
  title: 'Summarize recent failures',
  instruction: 'Summarize the errors in the reference data.',
  data: { items: event.items },
  ai: 'worker',
});

// プレビューでは仮のタスクがすぐ返るため、待つ前に終える
if (aw.preview) return { summary: `Previewed task creation (${taskId}).` };

const { task } = await aw.tasks.wait({ taskId }, { timeoutMs: 5 * 60_000 });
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

- 依頼直後の `runId` ではなく、`task.lastRun.id` を `runs.get` に渡すと、作業者 AI や子タスクからの返りを経た最終的な返答を読めます。
- `tasks.wait` が `timeout` や `aborted` で終了しても、依頼先タスクの作業は継続します。

## 実行枠と制限時間

- `agent.run` と `coordinator.run` は、タスクの Run とは別のワークスペース全体で同時 4 つの AI 実行枠を共有します。同じ自動化の回の中では、`agent.run` は同時 2 つまで、`coordinator.run` は 1 つずつ動きます。
- 本番（`live`）では 1 回の呼び出しで自動化ごとの `config.limits.aiCallsPerDay`（既定 20、最大 200）を 1 消費し、プレビューではプロジェクトごとに 1 日 50 回までの上限があります。さらに本番とプレビューを合わせてワークスペース全体で 1 日 200 回までです。この 200 回に達したことは、翌日の 0 時まで、画面の「確認待ち」の一番上の「自動化」の行と自動化の一覧に出ます。テスト（`trial`）はこれらの日次 AI 呼び出し上限の判定対象外です（一覧表は [config.limits](../reference/program.md#configlimits)）。
- AI 実行枠の空き待ち時間と `timeoutMs` の扱いは [操作オプション（OperationOptions・WaitOptions）](../reference/context.md#操作オプションoperationoptionswaitoptions) にあります。
