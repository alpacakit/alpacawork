# SDK リファレンス

`@alpacakit/alpacawork-sdk`（ベータ）のクラス・関数・入力・戻り値・エラー・自動再送の仕様です。導入手順と利用例は [SDK のはじめ方](README.md) にあります。

## 公開するシンボル

公開する値（クラス・関数）は次の 3 つです。すべての入出力・イベント・エラーの型はパッケージの型宣言ファイル（`dist/index.d.ts`）に含まれます。

| シンボル | 種類 | 役割 |
| --- | --- | --- |
| `AlpacaworkClient` | クラス | サーバーのオリジンを指定してタスク・Run・コーディネーター・自動化を操作する |
| `sendHook` | 関数 | 発行済みの受信 URL へ JSON を送信する |
| `AlpacaworkError` | クラス | 呼び出し中の失敗を表すエラー |

## ID の扱い方

| 規則 | 例 |
| --- | --- |
| 引数の ID は `〜Id`（自動化の回番号は `runNumber`） | `taskId`・`runId`・`projectId`・`questionId`・`automationId`・`runNumber` |
| 書く操作は ID を返す | `const { taskId, runId } = await aw.tasks.createAndRequest(...)` |
| 読む操作はオブジェクトを返す | `const { task } = await aw.tasks.get({ taskId })`（ID は `task.id`） |

`automations.runs.*` は自動化の実行回（`automationId` + `runNumber`）、`runs.get` は AI の Run（`runId`、例 `'R41'`）です。

## `new AlpacaworkClient(options)`

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `server` | `string \| URL` | 必須 | サーバーのオリジン（スキーム・ホスト・必要ならポート）。ループバックのみ `http:` 可、他は `https:` のみ。パス・クエリ・フラグメント・認証情報は不可 |
| `timeoutMs` | `number` | `65000` | 1 回のメソッド呼び出しの制限時間（正の整数、ミリ秒） |
| `fetch` | `typeof globalThis.fetch` | グローバルの `fetch` | 通信に使う `fetch` 実装 |

リダイレクト（HTTP 3xx）は追わず、`AlpacaworkError`（`code: 'invalid'`）になります。

## 第 2 引数オプション

各メソッドの第 2 引数で、その呼び出しだけに効く設定を渡せます。読む操作は `RequestOptions`、書く操作は `WriteOptions`、`tasks.wait` は `WaitOptions`、`sendHook` は `SendHookOptions` です。

| 項目 | 型 | 対象 | 既定値 | 説明 |
| --- | --- | --- | --- | --- |
| `timeoutMs` | `number` | すべて | クライアントの `timeoutMs`（`sendHook` は `65000`）。**`tasks.wait` のみ必須** | 呼び出しの制限時間（正の整数、ミリ秒）。超過で `timeout` |
| `abortSignal` | `AbortSignal` | すべて | なし | 呼び出しを中断するシグナル。中断で `aborted`（書く操作の送信後は `unknown_result`） |
| `opId` | `string` | `WriteOptions` のみ | 1 回ごとに UUID を自動生成 | 冪等性識別子（1〜256 文字の可視 ASCII、`X-Alpacawork-Op-Id` で送信） |
| `fetch` | `typeof globalThis.fetch` | `SendHookOptions` のみ | グローバルの `fetch` | 通信に使う `fetch` 実装 |

## タスク・Run・コーディネーターの操作

| メソッド | 引数 | 戻り値 | 待つ範囲 |
| --- | --- | --- | --- |
| `tasks.create` | `{ projectId, title, awaitReview? }` | `{ taskId, preview }` | 待たない |
| `tasks.request` | `{ taskId, instruction, data?, ai? }` | `{ taskId, runId, preview }` | 受付まで |
| `tasks.createAndRequest` | `{ projectId, title, awaitReview?, instruction, data?, ai? }` | `{ taskId, runId, preview }` | 受付まで |
| `tasks.wait` | `{ taskId }`（第 2 引数 `timeoutMs` 必須） | `{ task }`（`TaskDetail`） | `waitingFor !== 'ai'` まで |
| `tasks.answer` | `{ questionId, answer }` | `{ taskId }` | 受付まで |
| `tasks.comment` | `{ taskId, title, description }` | `{ taskId, at, preview }` | 待たない |
| `tasks.stop` | `{ taskId }` | `{ taskId, preview }` | 待たない |
| `tasks.get` | `{ taskId }` | `{ task }`（`TaskDetail`） | 待たない |
| `tasks.list` | `{ projectId?, state?, title?, since?, limit?, cursor?, automationId? }` | `{ tasks, nextCursor }`（`Task[]`） | 待たない |
| `runs.get` | `{ runId }` | `{ run }`（`RunDetail`） | 待たない |
| `coordinator.getContext` | なし | [`CoordinatorContext`](../reference/context.md#taskrecordtaskskillscoordinatorcontext) | 待たない |

- 外部 SDK では `preview` は常に `false` です。
- `Task`・`TaskDetail`・`waitingFor`・`Run`・`RunDetail`・`CoordinatorContext` の各項目は [戻り値の共通型](../reference/context.md#戻り値の共通型) と共通です。
- **`projectId`**: `tasks.create`・`tasks.createAndRequest` では必須。`tasks.list` で省略すると全プロジェクトが対象です。存在しない `projectId` は `not_found` になります。
- **`ai`**: 型は `Ai | Ai[]`（`type Ai = { agent: string; model?: string; effort?: string }`）。配列にすると上限到達時に次へ移り、配列末尾で止まります（設定画面の「タスク実行用 AI」の並びへは移りません）。責任者がいないタスクで省略すると設定画面の「タスク実行用 AI」の並びが使われ、すでに責任者がいるタスクへの `tasks.request` で指定すると `invalid` になります。
- **`awaitReview`**: 省略時は `false`（完了でそのまま `done`）。`true` で完了後に確認待ち（`waitingFor: 'review'`）になります。確認待ちのタスクへ外部から `tasks.request` を送ると確認待ちは閉じて作業が再開します。
- **`tasks.answer`**: 利用者あての問いに利用者として答えます。回答時点で Run はまだ作られていないため、回答後の Run は `task.lastRun` で読みます。
- **`tasks.list`**: `title` は完全一致、`since` は指定時刻（ISO 8601、UTC）より後の作成、`state` は `TaskBaseState | TaskBaseState[]`、`limit` は 1〜100（既定 20、新しい順）、`automationId` はその自動化が直接作ったタスクのみ（子タスクは含まない）。
- **サイズ上限**: `title` 200 文字、`instruction`・`answer` 160 KiB（`data` 添付時の案内 1 行を含む）、`data` 64 KiB、`tasks.comment` の `description` 16 KiB。`data` を付けた依頼では、責任者が `alpacawork automation input --task <taskId> --request <requestId>` で読みます。

## 自動化の操作

### 一覧と詳細を読む

| メソッド | 入力 | 戻り値 |
| --- | --- | --- |
| `automations.list` | `{ projectId?: string }`（省略可） | `{ automations: AutomationListEntry[] }` |
| `automations.get` | `{ automationId: string }` | `{ automation: Automation }` |

`AutomationListEntry` と `Automation` の主な項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id`・`project`・`name` | `string` / `string \| null` / `string` | 自動化 ID、プロジェクト ID、表示名 |
| `enabled`・`disabledReason` | `boolean` / `string \| null` | 有効か、無効になった理由（例 `'consecutive_failures'`） |
| `awaitingEnable`・`everEnabled` | `boolean` | 未有効の新しい版があるか、一度でも有効になったことがあるか |
| `nextAt` | `string \| null` | 次の予定時刻 |
| `hook` | `{ exists: boolean }` | 受信 URL が作成済みか |
| `pendingSignal` | `{ count: number; firstAt: string; lastAt: string } \| null` | 待機中の外部呼び出しのまとめ情報 |
| `lastRun` | `AutomationLastRun \| null` | 最後の実行の要約（`number`・`state`・`at`・`lastAt`・`httpStatus`・`tasks`。`get` では `event` も含む） |
| `latest`・`live` | `list` はトリガーとタイムゾーン、`get` は `digest`・`savedAt`・`facts` も含む | 保存した最新版と稼働中の版（未有効なら `live` は `null`） |

### 呼び出す（`automations.signal`）

有効な `signal` 自動化へ呼び出しを送信します。`alpacawork automation signal` と同じ操作です。

**入力（`AutomationSignalInput`）**

| 項目 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `automationId` | `string` | 必須 | 自動化の ID（例 `'A1'`） |
| `key` | `string` | 任意 | 重複防止キー（1〜512 文字）。自動化側では `event.items[].key` に渡る |
| `data` | [`Json`](../reference/program.md#json) | 任意 | 渡す JSON（64 KiB まで、入れ子 8 段まで）。省略時は `null`。`event.items[].data` に渡る |

**戻り値（`AutomationSignalResult`）**

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `automation` | `{ id: string; project: string \| null }` | 対象の自動化 ID とプロジェクト ID |
| `receipt.id` | `string` | 今回の呼び出しの UUID。`accepted` では開始された回の `event.ref` と一致する |
| `receipt.at` | `string` | 受付時刻（ISO 8601、UTC） |
| `receipt.status` | `'accepted' \| 'coalesced' \| 'skipped'` | 受付結果（詳細は [受付結果](../guides/incoming-webhook.md#受付結果)） |
| `receipt.reasonKind` | `string \| null` | `skipped` のときの理由（`'daily_limit'`・`'automation_expired'`）。それ以外は `null` |
| `duplicate` | `boolean` | 同じキーの受付記録と一致して前の結果を返したとき `true` |

### 実行履歴を読む

| メソッド | 入力 | 戻り値 |
| --- | --- | --- |
| `automations.runs.list` | `{ automationId?, taskId?, projectId?, limit?, cursor? }`（すべて任意、`limit` は 1〜200・既定 50） | `{ runs: AutomationRunSummary[]; nextCursor: string \| null }` |
| `automations.runs.get` | `{ automationId: string; runNumber: number }` | `{ run: AutomationRun; event: AutomationEvent \| null }` |

`AutomationRun` の主な項目です（`event` の構造は [トリガーと event](../reference/triggers.md)）。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `number`・`version` | `number` | 実行番号と版番号（`automations.runs.stop` の `expectedRunVersion` に渡す） |
| `mode` | `'live' \| 'trial'` | 本番実行かテスト実行か |
| `state`・`phase` | `AutomationRunState` / `'condition' \| 'run' \| 'stopping' \| null` | 実行の状態と現在の段階 |
| `finishedAt` | `string \| null` | 終了時刻。終了していなければ `null` |
| `summary`・`report` | `string \| null` | `done` のときに `run` が返した要約と詳細な報告 |
| `reasonKind`・`reason` | `string \| null` | `skipped`・`stopped`・`failed` の理由の種類と説明 |
| `condition` | `{ run: boolean; reason: string } \| null` | `condition` 関数の判定結果 |
| `error` | `AutomationRunError \| null` | `failed` 時の詳細（`code`・`message`・`file`・`line`） |
| `operations` | `AutomationRunOperation[]` | 各操作の記録 |
| `output` | `{ stream: 'stdout' \| 'stderr'; text: string }[]` | プログラムの標準出力・標準エラー |

#### 実行の状態（`AutomationRunState`）

| `state` | 意味 |
| --- | --- |
| `waiting` | 待機中 |
| `running` | 実行中 |
| `done` | 完了（`run` が正常終了。自動化が作ったタスクの成否は含まない） |
| `skipped` | スキップ（`condition` が `run: false` を返した、上限に該当した、または開始前に中止した） |
| `failed` | 失敗（例外・操作エラー・起動失敗・時間切れなど） |
| `stopped` | 中止（`run` の実行中に中止した、または操作上限に達した） |

### 実行を止める（`automations.runs.stop`）

待機中（`waiting`）または実行中（`running`）の自動化の回を中止します。

- **入力（`AutomationRunStopInput`）**: `{ automationId: string; runNumber: number; expectedRunVersion: number }`（すべて必須）
- **戻り値**: `{ run: AutomationRun }`
- `expectedRunVersion` には事前に読んだ `run.version` を渡します。サーバー側の版が変わっていれば `AlpacaworkError`（`code: 'conflict'`）になります。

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

## `sendHook(input, options?)`

発行済みの受信 URL へ JSON を送信します。第 2 引数は `SendHookOptions`（`timeoutMs`・`abortSignal`・`fetch`）。

**入力（`SendHookInput`）**

| 項目 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `url` | `string \| URL` | 必須 | 発行済みの受信 URL（`<オリジン>/hooks/<トークン>`） |
| `key` | `string` | 必須 | 重複防止キー（可視 ASCII 1〜512 文字、前後の空白なし）。`Idempotency-Key` ヘッダーで送信 |
| `data` | [`Json`](../reference/program.md#json) | 必須 | 自動化へ渡す JSON（64 KiB まで、入れ子 8 段まで）。`event.items[].data` に渡る |

**戻り値（`SendHookResult`）**

| 条件 | 戻り値 |
| --- | --- |
| 自動化が有効で受け付けた（HTTP `202`、重複再送は `200`） | `{ automationEnabled: true; result: AutomationSignalResult }` |
| 自動化が無効（HTTP `204`） | `{ automationEnabled: false; result: null }` |

サーバーをバックアップから復元した後は受信 URL のトークンが変わり、古い URL は `404` になります（各 HTTP ステータスは [HTTP ステータスコード](../guides/incoming-webhook.md#http-ステータスコード)）。

## エラー（`AlpacaworkError`）

- `new AlpacaworkClient` の引数不正や `sendHook` の `input`・`url` 形式不正は `TypeError` を投げます。
- メソッド呼び出し時の引数・`options`・`opId`・`ai` 形式・`sendHook` の `key`/`data` 不正、リダイレクト（HTTP 3xx）、サーバー応答・通信エラーはすべて `AlpacaworkError` を投げます（`error instanceof AlpacaworkError` で判別）。

```ts
class AlpacaworkError extends Error {
  code: 'invalid' | 'not_found' | 'forbidden' | 'conflict' | 'limit'
      | 'temporary' | 'unknown_result' | 'timeout' | 'aborted';
  operation: string;   // 例 'tasks.request'
  opId: string | null; // 書く操作の送り直し用 ID（X-Alpacawork-Op-Id）
  detail: Json | null; // サーバーの補足情報
}
```

| `code` | 意味 | 対応 |
| --- | --- | --- |
| `invalid` | 引数・形式・URL が合わない | 引数や設定を直す |
| `not_found` | 対象がない、または見えない | ID を確認する |
| `forbidden` | 見えるが操作が許されていない | 実行環境や権限を見直す |
| `conflict` | 今の状態ではできない（問いが閉じた、`expectedRunVersion` 不一致、重複キーに別本文など） | 読み直して決め直す |
| `limit` | 上限に達した | 上限を確認し、時間をおく |
| `temporary` | 一時的に使えない（`detail.reason`: `'unreachable'`・`'no_ai'` 等） | 時間をおいてやり直す |
| `unknown_result` | 書く操作を送ったが結果が分からない（送信後の時間切れ・中断・切断を含む） | 同じ `opId` と同じ引数で送り直す |
| `timeout` | `timeoutMs` が過ぎた | `tasks.wait` なら作業は継続中。待ち直すか `tasks.stop` |
| `aborted` | `abortSignal` で中断した | 何もしない（`tasks.wait` なら作業は継続中） |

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

## 自動再送と重複防止

- **SDK の自動再送**: 書く操作（`tasks.*` の書き込み・`automations.signal`・`automations.runs.stop`・`sendHook`）で送信後に応答が途切れるなど結果が確定しなかった場合、SDK は同じ `opId`（`sendHook` は同じ `Idempotency-Key`）のまま `timeoutMs` の範囲内で初回を含め最大 3 回（250 ms・1,000 ms 待機、1 回の HTTP 試行は最大 30 秒）自動再送します。それでも確定しない場合に `unknown_result` を投げます。読む操作は自動再送しません。
- **タスクの書く操作**: 呼び出し前に識別子（1〜256 文字の可視 ASCII、例 UUID）を保存して第 2 引数 `{ opId }` に渡します。`unknown_result` や `temporary` が出たら、同じ `opId` と同じ引数で再送すれば前の結果が返り二重作成されません。送信に使った ID は `error.opId` でも確認でき、CLI の `alpacawork --server <server> operation get --op-id <opId>` で状態を確認できます。
- **`automations.signal`・`sendHook`**: 受付記録の保持期間（対応する回の終了から 7 日以内、リストア前）に同じ `key` と同じ `data` で再送すると前の受付結果が返ります（`duplicate: true`）。`key` 省略時や保持期間後は先に `automations.runs.list` で確認します。
- **`automations.runs.stop`**: `automations.runs.get` で最新の状態を読み、まだ止まっていなければ新しい `run.version` で呼び直します。
