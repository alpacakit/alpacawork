# SDK のはじめ方（ベータ）

Node.js の外部プログラムや CI のスクリプトから alpacawork サーバーを操作するための SDK（`@alpacakit/alpacawork-sdk`）です。各関数・型・エラーの完全な仕様は [SDK リファレンス](reference.md) にあります。

- 結果の読み取りやタスク操作も行う: `AlpacaworkClient`（[最小の例](#最小の例-タスクを作って結果を読む)・[自動化を呼び出して結果を読む](#自動化を呼び出して結果を読む)）
- CI から発行済みの受信 URL へ送るだけ: `sendHook`（[受信 URL へ送る（`sendHook`）](#受信-url-へ送るsendhook)）

公開する関数や型の形は今後変わりえます。自動化の作成・有効化や、確認待ちタスクの受け入れ・差し戻しは画面または CLI で行います。

## 必要なもの

- Node.js 22 以上、ESM（`import`）専用です。CommonJS とブラウザは対象外です。
- 自動化に対応した版の alpacawork サーバーが動いている必要があります（`alpacawork --server <サーバーの URL> automation list` で一覧が返れば対応しています）。SDK で呼ぶだけなら本体の `alpacawork` npm パッケージは不要で、型定義も SDK に含まれます。自動化を作って有効にするのは、alpacawork を動かす PC の画面か CLI で行います。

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

   `server` に書くのはオリジンだけ（`http://127.0.0.1:5499` の形。パスは付けない）で、形が違うと `new AlpacaworkClient` の時点で `TypeError` になります。別の PC や CI から接続するには、先に [リモート接続の設定](../guides/remote-connection.md) を済ませてから、設定した HTTPS オリジン（例 `https://work.example.ts.net`）を指定します。
2. タスクを作る場合だけ、プロジェクトの ID（例 `P1`）を確認します（自動化を呼ぶだけなら不要です）。

   ```sh
   alpacawork task list --kind project
   ```

SDK は環境変数 `ALPACAWORK_SERVER` を自動では読みません。環境変数から渡すときは `new AlpacaworkClient({ server: process.env.ALPACAWORK_SERVER ?? 'http://127.0.0.1:5499' })` のように明示します。

このページの `node` で実行する例は、Node.js 22.18 以上では `.mts` として保存すると `package.json` の設定に関係なく `node <ファイル名>` でそのまま実行できます。22.18 より前の Node.js 22 では、拡張子を `.mjs` に替えて保存・実行してください。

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

実行すると、まず `T12 に依頼しました` のようにタスク ID が出ます。そのあとの出力は、結果によって変わります。

- 完了したとき、または確認待ちになったとき: 報告のタイトルと本文
- AI から質問が来たとき: 質問のタイトル
- 失敗や停止で終わったとき: `終わりませんでした:` に続けて、タスクの状態と理由

TypeScript で型検査するときは `npm install -D typescript @types/node` を入れ、`npx tsc --noEmit --strict --module nodenext --target esnext --types node example.mts` を実行します。

### つながらないとき・時間切れのとき

`example.mts` を次のコードに置き換えます（`server` と `projectId` は自分の環境に合わせます。`5499` は既定の番号で、違うときは `alpacawork status` に出る URL に置き換えます）。

```ts
import { AlpacaworkClient, AlpacaworkError } from '@alpacakit/alpacawork-sdk';

let taskId = '';
try {
  const aw = new AlpacaworkClient({ server: 'http://127.0.0.1:5499' });
  ({ taskId } = await aw.tasks.createAndRequest({
    projectId: 'P1',
    title: 'README の誤字を探す',
    instruction: 'README を読み、誤字があれば場所と直し方を報告してください。',
  }));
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
} catch (error) {
  if (error instanceof TypeError) {
    console.error('URL の形が違います:', error.message);
  } else if (!(error instanceof AlpacaworkError)) {
    throw error;
  } else if (error.code === 'timeout' && taskId !== '') {
    console.error(`まだ終わっていません。${taskId} の作業は続いています`);
  } else if (error.code === 'temporary') {
    console.error('サーバーにつながらないか、一時的に使えません:', error.message);
  } else {
    console.error(error.code, error.message, 'opId:', error.opId);
  }
  process.exitCode = 1;
}
```

- 時間切れ（`timeout`）になっても AI の作業は続きます。待つだけにするには、例の `({ taskId } = await aw.tasks.createAndRequest(…));` を表示された ID を入れた `taskId = 'T12';` に替えて実行します（最初から実行すると別のタスクがもう 1 件できます）。
- `unknown_result`（送った結果が分からない）のときは、表示された `opId` を `createAndRequest` の第 2 引数 `{ opId }` に渡し、同じ内容で送り直せば二重に作られません（[呼び出し側が送り直すときの重複防止](reference.md#呼び出し側が送り直すときの重複防止)）。

すべてのエラーコードは [エラー（`AlpacaworkError`）](reference.md#エラーalpacaworkerror) にあります。

### 質問への回答・追加の依頼・`ai` の指定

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

`createAndRequest` で `ai` を省略すると設定画面の「責任者・作業者のデフォルト」の並びが使われます。明示するときは `ai` を足します。`agent` には設定画面や `config.yaml` に登録してある AI の名前を書きます。登録が無い名前は `Unknown agent` で失敗します。

```ts
const { taskId } = await aw.tasks.createAndRequest({
  projectId: 'P1',
  title: 'README の誤字を探す',
  instruction: 'README を読み、誤字があれば場所と直し方を報告してください。',
  ai: { agent: 'claude', model: 'sonnet', effort: 'high' },
});
```

## 自動化を呼び出して結果を読む

トリガーが外部呼び出し（`signal`）で有効な自動化が必要です。まだ無いときは、画面から「外部呼び出しで動く自動化を作って」と頼むか、[外部呼び出し（`signal`）のとき](../guides/cli-workflow.md#外部呼び出しsignalのとき) の `main.ts` を [CLI での作成と更新](../guides/cli-workflow.md) の手順で登録・有効化します。

準備ができたら、次のコードを `signal.mts` として保存し、`server` を自分の環境に合わせて `AUTOMATION_ID=A3 DELIVERY_KEY=build-42 node signal.mts` で実行します（`5499` は既定の番号で、違うときは `alpacawork status` に出る URL に置き換えます）。`AUTOMATION_ID` には画面または `aw.automations.list()` で確認した ID を渡します。実行が失敗・中止・スキップで終わったときは終了コードを `1` にするため、CI のステップも失敗になります。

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
if (run.state !== 'done') process.exitCode = 1;
```

`receipt.runNumber` や、まとめられたスキップ回の扱いは [呼び出し（`automations.signal`）](reference.md#呼び出しautomationssignal) と [実行履歴の取得と完了待ち](reference.md#実行履歴の取得と完了待ち) にあります。

## 受信 URL へ送る（`sendHook`）

`AlpacaworkClient` を作らず、発行済みの受信 URL（[受信 URL の作成と送信](../guides/incoming-webhook.md#受信-url-の作成と送信)）へ JSON を送る例です。別の PC や CI から呼ぶときは、先に [リモート接続の設定](../guides/remote-connection.md) を済ませます。

次のコードを `send-hook.mts` として保存し、環境変数を渡して実行します。

- `ALPACAWORK_HOOK_URL`: 発行した受信 URL
- `DELIVERY_KEY`: 出来事ごとに変える文字列（GitHub Actions では `${{ github.run_id }}-${{ github.run_attempt }}`）
- 手元での実行例: `ALPACAWORK_HOOK_URL='…' DELIVERY_KEY=local-1 node send-hook.mts`

```ts
import { sendHook } from '@alpacakit/alpacawork-sdk';

const delivered = await sendHook({
  url: process.env.ALPACAWORK_HOOK_URL ?? '',
  key: process.env.DELIVERY_KEY ?? '',
  data: { status: 'failed' },
});

if (!delivered.automationEnabled) {
  console.error('自動化が無効のため、実行されません');
  process.exitCode = 1;
} else {
  const { receipt, duplicate } = delivered.result;
  console.log(receipt.status, receipt.runNumber, duplicate);
  if (receipt.status === 'skipped') process.exitCode = 1;
}
```

- 自動化が有効で、前の受付記録が残っている間（その回の終了から 7 日、[重複防止と受付記録の保持](../guides/external-calls.md#重複防止と受付記録の保持)）に同じキーと同じ `data` を送り直すと、新しく動かず前の結果が返ります。
- 自動化が無効、または受付時にスキップされたときは終了コードを `1` にします。

## 長く動くアプリでの利用

常駐サーバーなどから呼び出し、`SIGTERM` による中断や `opId` を使った再送・再開を扱う構成は [長く動くアプリでの中断と再送](long-running.md) にあります。

## 入口の選び方と権限

| 入口 | 必要な情報 | できること |
| --- | --- | --- |
| `new AlpacaworkClient({ server })` | サーバーの URL | タスク操作・Run 参照・コーディネーターのメモ参照・タイムゾーンと表示言語の読み書き・自動化の一覧/詳細/呼び出し/実行履歴取得/完了待ち/実行中止 |
| `sendHook({ url, key, data })` | 発行済みの受信 URL | 発行先の 1 つの自動化を呼び出すだけ |

- alpacawork サーバーには認証機能が無いため、サーバーに接続できる環境からは、受信 URL への送信以外の操作もできます。
- 自動化プログラム（`main.ts`）の中ではこのパッケージを `import` せず、第 2 引数の [context の操作](../reference/context.md) を使います（差分は [自動化の中（context）との違い](reference.md#自動化の中contextとの違い)）。

## 用語

| 用語 | 意味 |
| --- | --- |
| タスク | AI に任せる 1 つの仕事の単位（例 `T12`） |
| 責任者 | タスクに割り当てられた責任を持つ AI。初回依頼で割り当てられ、同じタスクへの追加依頼は同じ責任者が引き継ぐ |
| Run | AI の 1 回分の実行記録（例 `R41`）。返答本文は `runs.get` で読む |
| 自動化の回 | 自動化が 1 回動いた記録（`automationId` と連番 `runNumber`）。`automations.runs.*` で読む |
| コーディネーター | 画面であなたの依頼を受ける窓口 AI。メモと直近の発言は `coordinator.getContext` で読める |
