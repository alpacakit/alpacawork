# SDK のはじめ方（ベータ）

Node.js の外部プログラムや CI のスクリプトから alpacawork サーバーを操作するための SDK（`@alpacakit/alpacawork-sdk`）です。タスクの作成・依頼・結果の読み取り、質問への回答、自動化の呼び出しと実行履歴の取得ができます。各関数・型・エラーの完全な仕様は [SDK リファレンス](reference.md) にあります。

ベータ版のため、関数や型の形は今後変わりえます。自動化の作成・有効化や、確認待ちタスクの受け入れ・差し戻しは画面または CLI で行います。

## 必要なもの

- Node.js 22 以上、ESM（`import`）専用です。CommonJS とブラウザは対象外です。
- 自動化に対応した版の alpacawork サーバーが動いている必要があります。本体の `alpacawork` npm パッケージは不要で、型定義も SDK に含まれます。

## インストール

ベータ版のため `@beta` を付けて入れます。

```sh
npm install @alpacakit/alpacawork-sdk@beta
```

## サーバー URL とプロジェクト ID を調べる

1. 同じ PC で動いているサーバーの URL を確認します。既定は `http://127.0.0.1:5499` です。

   ```sh
   alpacawork status
   ```

   別の PC や CI から接続するには、先に [リモート接続の設定](../guides/remote-connection.md) を済ませてから、設定した HTTPS オリジン（例 `https://work.example.ts.net`）を指定します。
2. タスクを作るプロジェクトの ID（例 `P1`）を確認します。

   ```sh
   alpacawork task list --kind project
   ```

SDK は環境変数 `ALPACAWORK_SERVER` を自動では読みません。環境変数から渡すときは `new AlpacaworkClient({ server: process.env.ALPACAWORK_SERVER! })` のように明示します。

## 最小の例: タスクを作って結果を読む

次のコードを `example.mts` として保存し、`projectId` と `server` を自分の環境に合わせて `node example.mts` で実行します。

```ts
import { AlpacaworkClient } from '@alpacakit/alpacawork-sdk';

const aw = new AlpacaworkClient({ server: 'http://127.0.0.1:5499' });

const { taskId } = await aw.tasks.createAndRequest({
  projectId: 'P1',
  title: 'README の誤字を探す',
  instruction: 'README を読み、誤字があれば場所と直し方を報告してください。',
});
console.log(`${taskId} に依頼しました`);

const { task } = await aw.tasks.wait({ taskId }, { timeoutMs: 30 * 60_000 });
if (task.waitingFor === 'answer') {
  console.log('AI から質問があります:', task.question?.title);
} else if (task.state === 'done' || task.waitingFor === 'review') {
  console.log(task.report?.title);
  console.log(task.report?.description);
} else {
  console.log('終わりませんでした:', task.state, task.lastRun?.reason);
}
```

- Node.js 22.18 以上は `.mts` を `package.json` の設定に関係なくそのまま実行できます。22.18 より前の Node.js 22 では、`example.mjs` として保存し `node example.mjs` で実行してください。この例は型注釈が無いため `.mjs` でも動きます。
- 実行すると、まず `T12 に依頼しました` のようにタスク ID が出ます。AI の作業が終わると報告のタイトルと本文が出力され、AI から質問が来たときは質問のタイトルが出力されます。

### つながらないとき・時間切れのとき

最小の例の `import` に `AlpacaworkError` を足し（`import { AlpacaworkClient, AlpacaworkError } from '@alpacakit/alpacawork-sdk';`）、呼び出しを `try / catch` で囲みます。

```ts
let taskId: string | undefined;
try {
  ({ taskId } = await aw.tasks.createAndRequest({
    projectId: 'P1',
    title: 'README の誤字を探す',
    instruction: 'README を読み、誤字があれば場所と直し方を報告してください。',
  }));
  const { task } = await aw.tasks.wait({ taskId }, { timeoutMs: 30 * 60_000 });
  console.log(task.report?.title);
} catch (error) {
  if (!(error instanceof AlpacaworkError)) throw error;
  if (error.code === 'timeout') {
    console.error(`まだ終わっていません。${taskId} の作業は続いています`);
  } else if (error.code === 'temporary') {
    console.error('サーバーにつながりません。URL と起動しているかを確認してください:', error.message);
  } else {
    console.error(error.code, error.message);
  }
  process.exitCode = 1;
}
```

時間切れになっても AI の作業は続くため、同じ `taskId` で `tasks.wait` をもう一度呼びます（スクリプトを頭から動かすと別のタスクがもう 1 件できます）。すべてのエラーコードは [エラー（`AlpacaworkError`）](reference.md#エラーalpacaworkerror) にあります。

### 質問への回答・追加の依頼・`ai` の指定

上の最小の例を土台に、よく使う操作を足すときの差分です。

#### 質問に答えて待ち直す

`task.waitingFor === 'answer'` の分岐で `tasks.answer` を呼び、再び `tasks.wait` で待ちます。

```ts
if (task.waitingFor === 'answer' && task.question !== null) {
  await aw.tasks.answer({
    questionId: task.question.id,
    answer: '自分で判断して進めてください。',
  });
  const next = await aw.tasks.wait({ taskId }, { timeoutMs: 30 * 60_000 });
  console.log(next.task.report?.description);
}
```

#### 同じタスクに追加で依頼する

責任者がすでに付いているため、`ai` は書きません。最終的な返答本文を読むときは `task.lastRun.id` を `runs.get` に渡します。

```ts
await aw.tasks.request({
  taskId,
  instruction: '見つけた誤字をそのまま修正してください。',
  data: { target: 'README.md' },
});
const { task: updated } = await aw.tasks.wait({ taskId }, { timeoutMs: 30 * 60_000 });
if (updated.lastRun !== null) {
  const { run } = await aw.runs.get({ runId: updated.lastRun.id });
  if (run.replyStatus === 'present') console.log(run.reply);
}
```

#### 使う AI を指定する

`createAndRequest` で `ai` を省略すると設定画面の「タスク実行用 AI」の並びが使われます。明示するときは `ai` を足します。`agent` には設定画面や `config.yaml` に登録してある AI の名前を書きます。登録が無い名前は `Unknown agent` で失敗します。

```ts
const { taskId } = await aw.tasks.createAndRequest({
  projectId: 'P1',
  title: 'README の誤字を探す',
  instruction: 'README を読み、誤字があれば場所と直し方を報告してください。',
  ai: { agent: 'claude', model: 'sonnet', effort: 'high' },
});
```

## 自動化を呼び出して結果を読む

トリガーが外部呼び出し（`signal`）で有効な自動化を呼び、完了を待って結果を読む例です。次のコードを `signal.mts` として保存し、`AUTOMATION_ID=A3 DELIVERY_KEY=build-42 node signal.mts` で実行します。`AUTOMATION_ID` には画面または `aw.automations.list()` で確認した ID を渡します。

```ts
import { AlpacaworkClient } from '@alpacakit/alpacawork-sdk';

const aw = new AlpacaworkClient({ server: 'http://127.0.0.1:5499' });
const automationId = process.env.AUTOMATION_ID ?? 'A3';

// 新しい出来事ごとに key を変える。同じ出来事の再送は同じ key を使う
const key = process.env.DELIVERY_KEY ?? 'build-42';
const sent = await aw.automations.signal({
  automationId,
  key,
  data: { status: 'failed' },
});

if (sent.receipt.status === 'skipped') {
  console.error('受付時にスキップ:', sent.receipt.reasonKind, `(回 #${sent.receipt.runNumber})`);
  process.exit(1);
}

// accepted でも coalesced でも receipt.runNumber をそのまま使う
const { run } = await aw.automations.runs.wait(
  { automationId, runNumber: sent.receipt.runNumber },
  { timeoutMs: 10 * 60_000 },
);

console.log({
  duplicate: sent.duplicate,
  number: run.number,
  state: run.state,
  summary: run.summary,
  report: run.report,
  reasonKind: run.reasonKind,
  reason: run.reason,
  error: run.error,
});
```

`signal` の自動化がまだ無いときは、画面から「外部呼び出しで動く自動化を作って」と頼むか、次の `main.ts` を [CLI での作成と更新](../guides/cli-workflow.md) の手順で登録・有効化します。

```ts
import type { Config, RunHandler } from 'alpacawork';

export const config = {
  on: { event: 'signal' },
  limits: { perDay: 20 },
} satisfies Config;

/** Return received signal data as a report. */
export const run: RunHandler<typeof config> = async (event) => ({
  summary: `Received ${event.count} signal(s)`,
  report: JSON.stringify(event.items.map(item => item.data), null, 2),
});
```

`receipt.runNumber` や、まとめられたスキップ回の扱いは [呼び出し（`automations.signal`）](reference.md#呼び出しautomationssignal) にあります。

## 受信 URL へ送る（`sendHook`）

`AlpacaworkClient` を作らず、発行済みの受信 URL（[受信 URL の作成と送信](../guides/incoming-webhook.md#受信-url-の作成と送信)）へ JSON を送る例です。次のコードを `send-hook.mts` として保存し、環境変数を渡して `node send-hook.mts` で実行します。別の PC や CI から呼ぶときは、先に [リモート接続の設定](../guides/remote-connection.md) を済ませます。

```ts
import { sendHook } from '@alpacakit/alpacawork-sdk';

const delivered = await sendHook({
  url: process.env.ALPACAWORK_HOOK_URL!,
  key: `ci-${process.env.GITHUB_RUN_ID!}-${process.env.GITHUB_RUN_ATTEMPT!}`,
  data: { status: 'failed' },
});

if (!delivered.automationEnabled) {
  console.log('自動化は無効です');
} else {
  console.log(
    delivered.result.receipt.status,
    delivered.result.receipt.runNumber,
    delivered.result.duplicate,
  );
}
```

## 長く動くアプリでの利用

常駐サーバーなどから呼び出し、`SIGTERM` による中断や `opId` を使った再送・再開を扱う構成は [長く動くアプリでの中断と再送](long-running.md) にあります。

## 入口の選び方と権限

入口は 2 つあります。結果まで読む場合やタスクを操作する場合は `AlpacaworkClient`、発行済みの受信 URL へ送るだけなら `sendHook` を使います。

| 入口 | 選ぶ基準 | 必要な情報 | できること |
| --- | --- | --- | --- |
| `new AlpacaworkClient({ server })` | 結果まで読む、またはタスク操作も行う | サーバーの URL | タスク操作・Run 参照・コーディネーターのメモ参照・自動化の一覧/詳細/呼び出し/実行履歴取得/完了待ち/実行中止 |
| `sendHook({ url, key, data })` | 発行済みの受信 URL へ送るだけ | 発行済みの受信 URL | 発行先の 1 つの自動化を呼び出すだけ |

- alpacawork サーバーには認証機能がなく、受信 URL（`/hooks/...`）とすべての API を同じ入口で受けます。`sendHook` は CI へ渡す設定を受信 URL だけに絞れますが、サーバーへ接続できるネットワーク環境からの権限そのものを絞る仕組みは現時点ではありません。
- 自動化プログラム（`main.ts`）の中ではこのパッケージを `import` せず、第 2 引数の [context の操作](../reference/context.md) を使います（差分は [自動化の中（context）との違い](reference.md#自動化の中contextとの違い)）。

## 用語

| 用語 | 意味 |
| --- | --- |
| タスク | AI に任せる 1 つの仕事の単位（例 `T12`） |
| 責任者 | タスクに割り当てられた責任を持つ AI。初回依頼で割り当てられ、同じタスクへの追加依頼は同じ責任者が引き継ぐ |
| Run | AI の 1 回分の実行記録（例 `R41`）。返答本文は `runs.get` で読む |
| 自動化の回 | 自動化が 1 回動いた記録（`automationId` と連番 `runNumber`）。`automations.runs.*` で読む |
| コーディネーター | 画面であなたの依頼を受ける窓口 AI。メモと直近の発言は `coordinator.getContext` で読める |
