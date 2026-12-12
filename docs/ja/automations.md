# 自動化

自動化は、時刻やタスクの変化、外部からの呼び出しをきっかけに動く TypeScript プログラム（`main.ts`）です。画面の入力欄で作りたい自動化を頼むと、コーディネーターがコードを作成します。このページでは、画面でコードを読むときや自分で書くときに必要な、プログラムの構造、トリガーとイベントの中身、制限、SDK の操作をまとめます。

型定義ファイル（`alpacawork.d.ts`・`alpacawork-zod.d.ts`）と6つのサンプルは、次のコマンドで指定したディレクトリへ出力できます。

```bash
alpacawork automation types --dir <ディレクトリ>
```

## 最小の例

`main.ts` は `config` と `run`（必要に応じて `trigger`）を export します。以下は外部呼び出しから CI の失敗だけを拾い、調査タスクを作る例（配布サンプル `ci-failure/main.ts`）です。

```ts
import type { Config, Json, RunInput, RunResult, TriggerInput, TriggerResult } from 'alpacawork';

export const config = {
  on: { event: 'signal' },
  limits: { perDay: 10, tasksPerRun: 1 },
  uses: { ai: { investigator: { agent: 'claude', model: 'sonnet', effort: 'high' } } },
} satisfies Config;

function failure(data: Json): data is { [name: string]: Json; result: 'failed' } {
  return data !== null && typeof data === 'object' && 'result' in data && data.result === 'failed';
}

/**
 * Select signals that report a CI failure.
 *
 * Send an object with a `result` field set to `failed` for a failure.
 *
 * @returns Whether the batch contains a failure.
 */
export function trigger({ event }: TriggerInput<typeof config>): TriggerResult {
  const failed = event.items.some(({ data }) => failure(data));
  return { run: failed, reason: failed ? 'CI reported a failure.' : 'No CI failure in the batch.' };
}

/**
 * Ask an AI to investigate the CI failure.
 *
 * The failing signal's identifier and workflow name are attached as reference material.
 *
 * @returns The investigation task identifier.
 */
export async function run({ event, sdk }: RunInput<typeof config>): Promise<RunResult> {
  const item = event.items.find(({ data }) => failure(data));
  if (!item || !failure(item.data)) return { summary: 'No CI failure to investigate.' };
  const workflow = typeof item.data.workflow === 'string' ? item.data.workflow.slice(0, 200) : null;
  const task = await sdk.tasks.create({
    ai: 'investigator',
    title: 'Investigate a CI failure',
    instruction: 'Check the CI job at its source and report the failure cause and a suggested fix.',
    data: { at: item.at, key: item.key, workflow },
  });
  return { summary: `Requested a CI investigation in ${task.id}.` };
}
```

## プログラムの形と実行の順

`main.ts` が export する項目と役割は次のとおりです。

| export | 必須 | 役割 |
| --- | --- | --- |
| `config` | 必須 | トリガーの種類と絞り込み条件（`on`）、タイムゾーン（`timezone`）、上限（`limits`）、使う AI と送信先（`uses`）をリテラルで定義します。保存時にファイルを実行せず静的解析するため、変数や関数呼び出しは使えません。 |
| `trigger` | 省略可 | イベントが `config.on` に一致した直後に呼ばれます。読み込み操作と AI 判定だけを使って今回の実行可否を返し、必要なら引き継ぎ用の JSON を `run` へ渡せます。 |
| `run` | 必須 | `trigger` が実行すると返したとき（または `trigger` が無いとき）に呼ばれます。タスクの作成・コメント・外部送信などを行い、結果を返します。 |

実行は次の順で進みます。

1. `config.on` のトリガーと絞り込み条件（`where`）に一致するイベントが起きる。
2. `trigger` がある場合、制限時間（60秒固定）の中で `trigger` が呼ばれる。`run: false` を返すと、その回はスキップで終わる。
3. 実行前の上限（1日の回数上限や実行間隔など）を確認する。上限に掛かるとスキップされる。
4. `run` が制限時間（`limits.timeoutMinutes`、既定 10分）の中で呼ばれる。

### `trigger` と `run` の引数

`trigger` には `TriggerInput<typeof config>`、`run` には `RunInput<typeof config>` が渡されます。`typeof config` を渡すと、`event` の型や宣言済みの AI 名・送信先名が型検査で絞り込まれます。

| フィールド | `trigger`（`TriggerInput`） | `run`（`RunInput`） | 説明 |
| --- | --- | --- | --- |
| `event` | あり | あり | 発火したトリガーイベント（`config.on.event` に対応する型） |
| `triggerData` | なし | あり（`Json`） | `trigger` が返した `data`（省略時・`trigger` 未定義時は `null`） |
| `sdk` | `TriggerSdk`（読み取りと AI 判定のみ） | `RunSdk`（全操作） | 操作を呼び出すオブジェクト（`sdk.z` に Zod ビルダーを含む） |
| `abortSignal` | あり（`AbortSignal`） | あり（`AbortSignal`） | 停止指示や制限時間超過で中断を通知するシグナル |
| `preview` | あり（`boolean`） | あり（`boolean`） | テスト実行の事前確認（プレビュー）中なら `true`、通常実行や実動作を伴うテスト実行なら `false` |

### `trigger` と `run` の戻り値

| 関数 | フィールド | 型 | 必須 | 説明 |
| --- | --- | --- | --- | --- |
| `trigger`（`TriggerResult`） | `run` | `boolean` | 必須 | `true` なら `run` へ進み、`false` ならスキップします。 |
| `trigger`（`TriggerResult`） | `reason` | `string` | 必須 | 判定の理由（1行、300文字まで）。実行履歴に表示されます。 |
| `trigger`（`TriggerResult`） | `data` | `Json` | 省略可 | `run` に `triggerData` として引き継ぐ任意の JSON（16 KiB まで）。省略時は `run` に `null` が渡ります。 |
| `run`（`RunResult`） | `summary` | `string` | 必須 | 実行結果の要約（1行、300文字まで）。実行履歴に表示されます。 |
| `run`（`RunResult`） | `report` | `string` | 省略可 | 詳細な報告本文（16,384 UTF-8 バイトまで）。省略時は記録しません。 |
| `run`（`RunResult`） | `notify` | `boolean` | 省略可 | `true` を返すと完了時にユーザーへ通知します（既定 `false`）。 |

## トリガーの一覧

自動化を動かせるタイミングは5種類です。

| 画面での呼び名 | `config.on.event` | いつ起きるか | `where` で絞り込める項目 |
| --- | --- | --- | --- |
| 定期実行 | `schedule` | cron で指定した時刻になったとき | `cron` |
| 状態変更 | `task.state_changed` | タスクの基本状態が変わったとき | `from`, `to`, `userRequestedOnly`, `skills`, `includeAutomated` |
| 指示・質問 | `task.message` | ユーザー・コーディネーター・AI がタスクにメッセージを送ったとき | `by`, `type`, `role`, `contains`, `includeAutomated` |
| AI の実行 | `run.state_changed` | タスクの AI 実行が始まった・終わったとき | `to`, `role`, `includeAutomated` |
| 外部呼び出し | `signal` | CLI または受信 URL（Webhook）から呼び出されたとき | なし（`where` は省略） |

### 共通のルールと型

| 項目 | 内容 |
| --- | --- |
| 時刻の形式 | イベントや操作に含まれる時刻（`at`, `scheduledAt`, `firstAt`, `lastAt`, `startedAt`, `endedAt`）は、すべて ISO 8601 の UTC 文字列です（例: `2026-12-13T00:00:00.000Z`）。 |
| 手動テスト実行（`manual`） | テスト実行やプレビューで動かしたときは、どのイベントでも `manual` が `true` になります。通常の稼働時は `false` です。 |
| タスクの基本状態（`TaskState`） | `todo`・`doing`・`error`・`waiting`・`done`・`stopped` の6種類です。保留（`held`）は基本状態とは別に管理され、`TaskState` には含まれません。 |
| 自動化の連鎖防止（`includeAutomated`） | タスク系の3トリガー（`task.state_changed`・`task.message`・`run.state_changed`）は、既定では自動化が作成したタスクや自動化による操作を対象外にします（`includeAutomated: false`）。`includeAutomated: true` にした場合、同じ自動化でタスクを作成できません（`limits.tasksPerRun` は `0` または省略が必要です）。 |
| JSON 値（`Json`） | `string`・`number`・`boolean`・`null`・`Json[]`・`{ [key: string]: Json }` のいずれかです。 |

タスク系の3トリガーでは、`event.task` に同じ形（`EventTask`）が入ります。

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | タスク ID（例: `T12`） |
| `title` | `string` | タスクのタイトル |
| `state` | `TaskState` | イベント発生時の基本状態 |
| `userRequested` | `boolean` | ユーザーが直接依頼したタスクなら `true` |
| `origin` | `AutomationOrigin \| null` | 自動化が作成したタスクなら作成元の情報（`automationId`, `name`, `runNumber`）。通常のタスクは `null` |

### 定期実行（`schedule`）

`config.on.where.cron` で指定した時刻になると動きます。cron の時刻は `config.timezone`（省略時はサーバー PC のタイムゾーン）で解釈されます。

#### 絞り込み条件（`where`）

| 項目 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `cron` | `string` | 必須 | 5フィールドの cron 式（分・時・日・月・曜日、160文字まで） |

#### `event` の中身（`ScheduleEvent`）

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `kind` | `"schedule"` | イベントの種類 |
| `ref` | `string` | 予定時刻の ISO 8601 UTC 文字列（手動入力のテスト時は `written-<at>`） |
| `at` | `string` | イベント発生時刻（ISO 8601 UTC） |
| `manual` | `boolean` | テスト実行・プレビューなら `true`、通常実行は `false` |
| `scheduledAt` | `string` | この実行が予定されていた時刻（ISO 8601 UTC） |

### 状態変更（`task.state_changed`）

タスクの基本状態が別の状態へ変わったときに動きます。保留の付け外しだけでは動きません。

#### 絞り込み条件（`where`）

| 項目 | 型 | 必須 | 既定値 | 説明 |
| --- | --- | --- | --- | --- |
| `from` | `TaskState \| TaskState[]` | 省略可 | すべての状態 | 変更前の状態（単一または重複なしの配列） |
| `to` | `TaskState \| TaskState[]` | 必須 | — | 変更後の状態。到達可能な状態遷移が1つ以上含まれる必要があります |
| `userRequestedOnly` | `boolean` | 省略可 | `false` | `true` のとき、ユーザーが直接依頼したタスクだけを対象にします |
| `skills` | `string[]` | 省略可 | 絞り込まない | タスクの実行で使われたスキル名の配列（重複なし）。いずれか1つ以上を使ったタスクに一致します（集計待ちは最大60秒） |
| `includeAutomated` | `boolean` | 省略可 | `false` | `true` のとき、自動化が作成したタスクや自動化による状態変更も含めます |

#### `event` の中身（`TaskStateChangedEvent`）

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `kind` | `"task.state_changed"` | イベントの種類 |
| `ref` | `string` | 状態変更を記録したタスク履歴エントリの ID |
| `at` | `string` | 状態変更が記録された時刻（ISO 8601 UTC） |
| `manual` | `boolean` | テスト実行・プレビューなら `true`、通常実行は `false` |
| `task` | `EventTask` | 状態変更時点のタスク情報 |
| `title` | `string` | 履歴エントリのタイトル（無い場合はタスクのタイトル） |
| `description` | `string` | 履歴エントリの本文（65,536 UTF-8 バイトで切り詰め） |
| `descriptionTruncated` | `boolean` | `description` が 65,536 バイトで切り詰められたなら `true` |
| `from` | `TaskState` | 変更前の基本状態 |
| `to` | `TaskState` | 変更後の基本状態 |

### 指示・質問（`task.message`）

ユーザー・コーディネーター・AI がタスク上でメッセージを送ったときに動きます。通常のコメントや管理上の状態変更だけでは動きません。

送信元（`by`）によって選べる種類（`type`）と役割（`role`）の組み合わせが決まります。

| `by` | 対象 | `type` に指定できる値 | `role` に指定できる値 |
| --- | --- | --- | --- |
| `"human"` | あなた・コーディネーター | `answer`（回答）、`send_back`（差し戻し）、`accept`（受け入れ）、`instruction`（指示） | `user`（あなた）、`coordinator`（コーディネーター） |
| `"ai"` | AI | `report`（報告）、`question`（質問）、`instruction`（指示） | `owner`（責任者）、`member`（メンバー） |

#### 絞り込み条件（`where`）

| 項目 | 型 | 必須 | 既定値 | 説明 |
| --- | --- | --- | --- | --- |
| `by` | `"human" \| "ai"` | 必須 | — | 送信元を指定します |
| `type` | `HumanMessageType` / `AiMessageType`（単一または配列） | 省略可 | 送信元の全種類 | `by` に対応するメッセージ種別 |
| `role` | `HumanMessageRole` / `AiRole`（単一または配列） | 省略可 | 送信元の全役割 | `by` に対応する送信者の役割 |
| `contains` | `string` | 省略可 | 絞り込まない | `title` または切り詰め前の `description` に含まれる文字列（大文字小文字を区別、500文字まで） |
| `includeAutomated` | `boolean` | 省略可 | `false` | `true` のとき、自動化が作成したタスクや自動化による操作も含めます |

#### `event` の中身（`TaskMessageEvent`）

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `kind` | `"task.message"` | イベントの種類 |
| `ref` | `string` | メッセージを記録したタスク履歴エントリの ID |
| `at` | `string` | メッセージが記録された時刻（ISO 8601 UTC） |
| `manual` | `boolean` | テスト実行・プレビューなら `true`、通常実行は `false` |
| `task` | `EventTask` | メッセージ記録時点のタスク情報 |
| `title` | `string` | 履歴エントリのタイトル（無い場合はタスクのタイトル） |
| `description` | `string` | メッセージ本文（回答本文・依頼本文・質問と選択肢・報告本文。65,536 UTF-8 バイトで切り詰め） |
| `descriptionTruncated` | `boolean` | `description` が 65,536 バイトで切り詰められたなら `true` |
| `by` | `"human" \| "ai"` | 送信元。`"human"` か `"ai"` で `type` と `role` の型が絞り込まれます |
| `type` | `HumanMessageType` または `AiMessageType` | メッセージの種類 |
| `role` | `HumanMessageRole` または `AiRole` | 送信者の役割 |

### AI の実行（`run.state_changed`）

タスク上の AI の実行（Run）が始まったとき（`running`）、または終わったとき（`succeeded`・`failed`・`stopped`）に動きます。

#### 絞り込み条件（`where`）

| 項目 | 型 | 必須 | 既定値 | 説明 |
| --- | --- | --- | --- | --- |
| `to` | `RunState \| RunState[]` | 必須 | — | 対象の実行状態（`running`・`succeeded`・`failed`・`stopped`） |
| `role` | `AiRole \| AiRole[]` | 省略可 | `owner` と `member` | 対象の役割（`owner` = 責任者、`member` = メンバー） |
| `includeAutomated` | `boolean` | 省略可 | `false` | `true` のとき、自動化が作成したタスク上の実行も含めます |

#### `event` の中身（`RunStateChangedEvent`）

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `kind` | `"run.state_changed"` | イベントの種類 |
| `ref` | `string` | `"<runId>.<to>"` 形式の識別子（例: `R1.failed`） |
| `at` | `string` | 状態が変わった時刻（ISO 8601 UTC） |
| `manual` | `boolean` | テスト実行・プレビューなら `true`、通常実行は `false` |
| `task` | `EventTask` | 状態変化時点のタスク情報 |
| `title` | `string` | `to === "running"` のときは依頼のタイトル。終了時は最終回答の1行目（120文字まで） |
| `description` | `string` | `to === "running"` のときは依頼本文。終了時は最終回答の本文（無い場合は空文字）。65,536 UTF-8 バイトで切り詰め |
| `descriptionTruncated` | `boolean` | `description` が 65,536 バイトで切り詰められたなら `true` |
| `to` | `RunState` | 変化後の実行状態 |
| `run` | `TaskRun` | このイベントを起こした実行試行の詳細（下の表） |

#### `event.run` の中身（`TaskRun`）

`id` はその依頼で最初に作られた Run ID です。その他のフィールドは、このイベントを起こした試行の値を表します。

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | 依頼の最初の Run ID（例: `R1`） |
| `role` | `AiRole` | 試行の役割（`owner` または `member`） |
| `agent` | `string` | 使ったエージェント名 |
| `model` | `string \| null` | 選んだモデル名（未指定時は `null`） |
| `effort` | `string \| null` | 選んだ推論の強さ（未指定時は `null`） |
| `reason` | `RunFailureReason \| null` | `to === "failed"` のときの失敗理由（`exit`・`output`・`timeout`・`launch`・`conversation_busy`・`attachment_save`）。それ以外は `null` |
| `startedAt` | `string \| null` | 開始時刻（ISO 8601 UTC）。未開始なら `null` |
| `endedAt` | `string \| null` | 終了時刻（ISO 8601 UTC）。`running` 中または未記録なら `null` |

### 外部呼び出し（`signal`）

CLI（`alpacawork automation signal`）または画面で発行した受信 URL（HTTP Webhook）から呼び出されたときに動きます。`where` による絞り込みはありません。

前回の実行中や待機条件（実行間隔・前回タスクの完了待ち）によってすぐ動かせないあいだに届いた呼び出しは、最大7日間まとめて保持され、動かせる状態になったときに1回の実行として渡されます。受け付けの上限は、ワークスペース全体で毎分 60 件、自動化ごとに毎分 12 件です。

#### `event` の中身（`SignalEvent`）

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `kind` | `"signal"` | イベントの種類 |
| `ref` | `string` | このバッチで最初に受け付けた呼び出しの UUID（手動入力のテスト時は `written-<at>`） |
| `at` | `string` | バッチイベントの時刻（ISO 8601 UTC） |
| `manual` | `boolean` | テスト実行・プレビューなら `true`、通常実行は `false` |
| `count` | `number` | このバッチにまとめられた呼び出しの合計件数 |
| `firstAt` | `string` | バッチ内で最も古い呼び出しの受信時刻（ISO 8601 UTC） |
| `lastAt` | `string` | バッチ内で最も新しい呼び出しの受信時刻（ISO 8601 UTC） |
| `items` | `SignalItem[]` | バッチ内の新しい順で最大 20 件の呼び出し（下の表） |

#### `event.items` の1件（`SignalItem`）

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `at` | `string` | この呼び出しを受信した時刻（ISO 8601 UTC） |
| `by` | `SignalSender` | 呼び出し元。`{ kind: "human" }`、`{ kind: "coordinator" }`、`{ kind: "webhook" }`、`{ kind: "task", taskId: string }` のいずれか |
| `key` | `string \| null` | 呼び出し側が付けた重複防止キー（512文字まで）。未指定なら `null` |
| `data` | `Json` | 呼び出しで渡された JSON データ（最大 64 KiB、ネストの深さ最大 8） |

## 制限と安全の仕組み

`config.limits`・`config.timezone`・`config.uses` で、実行頻度や利用できる AI・送信先を宣言します。宣言していない AI や送信先は実行時に拒否されます。

### `config` の制限・設定項目

| 項目 | 型 | 必須 | 既定値 | 説明 |
| --- | --- | --- | --- | --- |
| `timezone` | `string` | 省略可 | ホスト PC のタイムゾーン | IANA タイムゾーン（例: `Asia/Tokyo`）。cron・`limits.until`・1日の回数集計に使います |
| `limits.perDay` | `number` | 必須 | — | 1日あたりの通常実行の上限（1〜200） |
| `limits.cooldownMinutes` | `number` | 省略可 | `0` | 通常実行どうしの最小間隔（分、0〜1440） |
| `limits.waitForPrevious` | `boolean` | 省略可 | `true` | `true` のとき、前回の通常実行が依頼したタスクが終わっていないあいだは次を待ちます（依頼せず作っただけのタスクは待ちません） |
| `limits.until` | `string` | 省略可 | 期限なし | 有効期限の日付（`YYYY-MM-DD`、`timezone` 基準で当日まで有効） |
| `limits.timeoutMinutes` | `number` | 省略可 | `10` | `run` の時間上限（分、1〜60）。`trigger` は設定にかかわらず 60 秒固定です |
| `limits.aiCallsPerDay` | `number` | 省略可 | `20` | この自動化の AI 判定呼び出しの上限（1日あたり 1〜200）。ワークスペース全体では 1日 200 回、プレビューはプロジェクトあたり 1日 50 回が上限です |
| `limits.tasksPerRun` | `number` | 省略可 | `0` | 1回の実行で作れるタスク数の上限（0〜5）。`includeAutomated: true` のときは `0` または省略のみ |
| `uses.ai` | `Record<string, AiConfig>` | 省略可 | なし | 使う AI の名前つき定義（`agent`, `model`, `effort`）。AI 判定には Claude 系かつ `model`・`effort` 両方の指定が必要です |
| `uses.destinations` | `string[]` | 省略可 | なし | プロジェクトに設定済みの送信先名の配列（重複なし） |

### 実行時の安全装置

| 仕組み | 内容 |
| --- | --- |
| 同時実行数 | ワークスペース全体で実行とプレビューを合わせて最大 4 件、同じ自動化は同時に 1 件まで動きます。開始待ちの上限は 60 秒です。 |
| 連続失敗による無効化 | 通常実行が未解決のまま 3 回続けて失敗すると、自動化は自動で無効になります。 |
| HTTP 送信先の制限 | 送信先はパブリック IP に解決される HTTPS URL のみ許可され、リダイレクトは追いません。1回の試行は 10 秒、リトライを含めて合計 60 秒・最大 3 回まで試行します（`429`・5xx・到達不能時にリトライ）。レスポンス本文は最大 64 KiB まで返し、空・64 KiB 超過・通信中断時は `null` になります。認証情報やシークレットは伏せられます。 |

## 操作の一覧とエラー

`trigger` では読み込みと AI 判定だけが使えます（`TriggerSdk`）。書き込みや外部送信を伴う操作は `run` でのみ使えます（`RunSdk`）。`sdk.z` には Zod ビルダーが入っており、`sdk.ai.ask` に渡す応答スキーマを作るのに使います。

| 操作 | 使える段階 | 概要 |
| --- | --- | --- |
| `sdk.tasks.get` | `trigger` / `run` | このプロジェクト内のタスク1件と最新の履歴・観測済みスキルを読みます。 |
| `sdk.tasks.list` | `trigger` / `run` | このプロジェクト内のアクティブなタスクを新しい順で読みます。 |
| `sdk.ai.ask` | `trigger` / `run` | 宣言した Claude AI にツールなしで1回問い合わせます。 |
| `sdk.destinations.get` | `trigger` / `run` | 宣言した送信先へ HTTP GET を行います。 |
| `sdk.tasks.create` | `run` のみ | このプロジェクトにタスクを作ります。 |
| `sdk.tasks.comment` | `run` のみ | トリガー元のタスク、またはこの自動化が作ったタスクにコメントを記録します。 |
| `sdk.destinations.send` | `run` のみ | 宣言した送信先へ JSON を送信します。 |
| `sdk.automation.disable` | `run` のみ | この自動化を無効化し、現在の実行を止めます。 |

### `sdk.tasks.get`

このプロジェクト内のタスク1件と、最新の履歴最大 50 件および観測済みスキルを読みます。

```ts
const task = await sdk.tasks.get({ taskId: event.task.id });
```

#### 入力（`TasksGetInput`）

| フィールド | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `taskId` | `string` | 必須 | 読み込むタスクの ID（このプロジェクトに属するタスク、またはプレビュー中の仮想 ID `preview-1`〜`preview-5`） |

#### 戻り値（`TasksGetOutput`）

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | タスク ID（プレビュー中の仮想タスクなら `preview-1`〜`preview-5`） |
| `title` | `string` | タスクの現在のタイトル |
| `state` | `TaskState` | タスクの現在の基本状態 |
| `userRequested` | `boolean` | ユーザーが直接依頼したタスクなら `true` |
| `origin` | `AutomationOrigin \| null` | 自動化が作成したタスクなら作成元情報、通常タスクは `null` |
| `records` | `TaskRecord[]` | 最新の履歴最大 50 件（新しい順）。各要素は `at`（時刻）、`by`（`"human" \| "ai" \| "automation"`）、`kind`（`"report" \| "question" \| "answer" \| "send_back" \| "accept" \| "instruction" \| "comment"`）、`title`（件名、無ければ空文字）、`description`（本文、16,384 UTF-8 バイトで切り詰め）、`truncated`（切り詰め有無の `boolean`）を持ちます |
| `skills` | `TaskSkills \| null` | 実行で観測されたスキル情報（`names: string[]` と集計完了フラグ `complete: boolean`）。未集計の実行しか無い場合は `null` |
| `preview` | `boolean` | 現在のプレビュー中に仮想作成されたタスクなら `true`、実タスクなら `false` |

テスト実行（プレビュー）では実タスクをそのまま読み込みます。同じプレビュー中に `sdk.tasks.create` で仮想作成したタスク（`preview-1`〜`preview-5`）も読み込めます。

### `sdk.tasks.list`

このプロジェクト内のアクティブなタスクを新しい順で返します。「今日」は自動化のタイムゾーン基準です。引数は省略できます。

```ts
const { tasks } = await sdk.tasks.list({ state: 'waiting', limit: 20 });
```

#### 入力（`TasksListInput`、引数全体が省略可）

| フィールド | 型 | 必須 | 既定値 | 説明 |
| --- | --- | --- | --- | --- |
| `createdByThis` | `boolean` | 省略可 | `false` | `true` のとき、この自動化が作成したタスクだけ返します |
| `title` | `string` | 省略可 | 絞り込まない | タイトルの完全一致で絞り込みます |
| `state` | `TaskState \| TaskState[]` | 省略可 | 絞り込まない | 基本状態で絞り込みます |
| `since` | `string` | 省略可 | 下限なし | ISO 8601 UTC 時刻。これより後に作成されたタスクだけ返します |
| `createdToday` | `boolean` | 省略可 | `false` | `true` のとき、自動化のタイムゾーンで今日作成されたタスクだけ返します |
| `limit` | `number` | 省略可 | `20` | 返す件数の上限（1〜100） |

#### 戻り値（`TasksListOutput`）

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `tasks` | `TaskListItem[]` | 一致したアクティブなタスクの配列（新しい順）。各要素は `id`（タスク ID）、`title`（タイトル）、`state`（現在の基本状態）、`origin`（`AutomationOrigin \| null`）を持ちます |

テスト実行（プレビュー）でも、そのまま実データを読み込みます。

### `sdk.ai.ask`

`config.uses.ai` に宣言した Claude AI（`model` と `effort` が非 `null`）へツールなしで1回問い合わせます。タイムアウトは 30 秒で、プロンプトとデータを合わせて 16 KiB まで渡せます。

```ts
const reply = await sdk.ai.ask({ ai: 'judge', prompt: 'Should we run?', data: { title }, schema: sdk.z.object({ ok: sdk.z.boolean() }) });
```

#### 入力（`AiAskInput`）

| フィールド | 型 | 必須 | 既定値 | 説明 |
| --- | --- | --- | --- | --- |
| `ai` | `string` | 必須 | — | `config.uses.ai` に宣言した AI 名（Claude 系で `model`・`effort` 指定済みのもの） |
| `prompt` | `string` | 必須 | — | AI への指示文（4,096 UTF-8 バイトまで） |
| `data` | `Json` | 省略可 | なし | 参考情報として渡す JSON データ（指示ではなくデータとして扱われる。16 KiB まで） |
| `schema` | `sdk.z` の Zod スキーマ | 省略可 | なし（プレーンテキスト） | 応答の形式を検証する Zod スキーマ。形式不一致時は1回だけ再試行します |

#### 戻り値

`schema` を省略した場合は `string`、渡した場合はその Zod スキーマの出力型（`z.output<S>`）を返します。

テスト実行（プレビュー）でも実際に AI を呼び出し、プロジェクトのプレビュー枠（1日 50 回）を消費します。

### `sdk.destinations.get`

`config.uses.destinations` に宣言した送信先へ HTTP GET を行います。

```ts
const response = await sdk.destinations.get({ to: 'status', path: '/health' });
```

#### 入力（`DestinationsGetInput`）

| フィールド | 型 | 必須 | 既定値 | 説明 |
| --- | --- | --- | --- | --- |
| `to` | `string` | 必須 | — | `config.uses.destinations` に宣言した送信先名 |
| `path` | `string` | 省略可 | ベース URL | 送信先 URL の後ろに付ける相対パス（8,192 文字まで） |

#### 戻り値（`DestinationsGetOutput`）

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `status` | `number` | 429 を除く 500 未満の HTTP ステータスコード（429・5xx はリトライ後に `AlpacaworkError` を投げます） |
| `body` | `string \| null` | 認証情報を伏せた UTF-8 レスポンス本文（最大 64 KiB）。空・64 KiB 超過・通信中断時は `null` |

テスト実行（プレビュー）でもそのまま実通信します。送信先が未設定の場合は失敗します。

### `sdk.tasks.create`

このプロジェクトに新しいタスクを作ります（`run` のみ）。`request` を省略するか `true` にすると、`ai` と `instruction` が必須となり、作成と同時に AI へ作業を依頼します。`request: false` を指定すると AI を割り当てずにタスクだけ作ります。

```ts
const task = await sdk.tasks.create({ title: 'Investigate failure', ai: 'worker', instruction: 'Check the logs.' });
```

#### 入力（`TasksCreateInput`）

| フィールド | 型 | 必須 | 既定値 | 説明 |
| --- | --- | --- | --- | --- |
| `title` | `string` | 必須 | — | 作成するタスクのタイトル |
| `instruction` | `string` | `request: false` 以外は必須 | — | AI への作業指示（空白のみ不可、`request: false` のときは省略可・未使用） |
| `ai` | `string` | `request: false` 以外は必須 | — | `config.uses.ai` に宣言した AI 名（`request: false` のときは省略可・未使用） |
| `request` | `boolean` | 省略可 | `true` | `true` なら AI を配置して即座に依頼し、`false` ならタスクだけ作ります |
| `awaitReview` | `boolean` | 省略可 | `false` | `true` のとき、完了後にユーザーの受け入れ待ちにします |
| `urgent` | `boolean` | 省略可 | `false` | 通常実行で依頼を緊急扱いにします（テスト実行または `request: false` のときは無視） |
| `data` | `Json` | 省略可 | なし | タスクに添付する参考用の JSON データ（64 KiB まで） |

#### 戻り値（`TasksCreateOutput`）

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | 作成したタスクの ID（プレビュー中は `preview-1`〜`preview-5`） |
| `preview` | `boolean` | プレビューで仮想作成されたなら `true`、実タスクを作成したなら `false` |

テスト実行（プレビュー）では実タスクを作らず、作成予定として記録したうえで仮想 ID（`preview-1`〜`preview-5`）と `preview: true` を返します。

### `sdk.tasks.comment`

トリガー元のタスク、またはこの自動化が作ったタスクにコメントを記録します（`run` のみ）。

```ts
const posted = await sdk.tasks.comment({ taskId: event.task.id, title: 'Note', description: 'Recorded the result.' });
```

#### 入力（`TasksCommentInput`）

| フィールド | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `taskId` | `string` | 必須 | 対象のタスク ID（トリガー元のタスク、またはこの自動化が作成したタスクのみ許可） |
| `title` | `string` | 必須 | コメントのタイトル |
| `description` | `string` | 必須 | コメント本文（16,384 UTF-8 バイトまで） |

#### 戻り値（`TasksCommentOutput`）

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `at` | `string` | コメントを記録した時刻（ISO 8601 UTC） |
| `preview` | `boolean` | プレビューで予定として記録されただけなら `true`、実際に書き込んだなら `false` |

テスト実行（プレビュー）ではタスクへ書き込まず、記録予定として扱って時刻と `preview: true` を返します。

### `sdk.destinations.send`

`config.uses.destinations` に宣言した送信先へ JSON を送信します（`run` のみ）。署名キーが設定されている送信先には Standard Webhooks 署名ヘッダー（`webhook-id`, `webhook-timestamp`, `webhook-signature`）を自動付与します。

```ts
const response = await sdk.destinations.send({ to: 'slack', body: { text: 'Completed' } });
```

#### 入力（`DestinationsSendInput`）

| フィールド | 型 | 必須 | 既定値 | 説明 |
| --- | --- | --- | --- | --- |
| `to` | `string` | 必須 | — | `config.uses.destinations` に宣言した送信先名 |
| `path` | `string` | 省略可 | ベース URL | 送信先 URL の後ろに付ける相対パス（8,192 文字まで） |
| `method` | `"POST" \| "PUT" \| "PATCH"` | 省略可 | `"POST"` | 使用する HTTP メソッド |
| `body` | `Json` | 省略可 | 空本文 | 送信する JSON ペイロード（64 KiB まで） |

#### 戻り値（`DestinationsSendOutput`）

`preview` の値によって `status` と `body` の型が判別ユニオンで絞り込まれます。

| フィールド | 通常送信時（`preview: false`） | プレビュー時（`preview: true`） | 説明 |
| --- | --- | --- | --- |
| `preview` | `false` | `true` | 実際に送信したか、プレビューで予定記録したか |
| `status` | `number` | `null` | 通常送信時は 429 を除く 500 未満の HTTP ステータスコード（429・5xx はリトライ後に `AlpacaworkError`） |
| `body` | `string \| null` | `null` | 通常送信時は認証情報を伏せた UTF-8 本文（最大 64 KiB、空・超過・中断時は `null`） |

テスト実行（プレビュー）では HTTP 通信を行わず、送信先が未登録であっても予定として記録し `{ preview: true, status: null, body: null }` を返します。

### `sdk.automation.disable`

この自動化を無効化し、現在の実行を止めます（`run` のみ）。入力はありません。

```ts
const disabled = await sdk.automation.disable();
```

#### 戻り値（`AutomationDisableOutput`）

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `preview` | `boolean` | プレビューで予定記録しただけなら `true`、実際に無効化したなら `false` |

テスト実行（プレビュー）では自動化を無効化せず、予定として記録して `{ preview: true }` を返します。

### エラー（`AlpacaworkError`）

操作が失敗したときは `code`（`AutomationErrorCode`）と `operation`（`AutomationOperation`）を持つ `AlpacaworkError` が投げられます。

| `code` | 意味 |
| --- | --- |
| `limit` | 1日の AI 呼び出し上限や 1回あたりのタスク作成上限に達した。プログラム側で捕捉しなかった場合、`trigger` ではスキップ、`run` では停止になり、失敗回数には数えません。 |
| `forbidden` | 許可されていない操作、未宣言の AI・送信先、プロジェクト外のタスク参照、または停止指示後の呼び出し。 |
| `invalid` | 引数が型・サイズ制限に合わない、スキーマ検証に通らない、パス指定が不正など。 |
| `temporary` | AI が利用不可・タイムアウト、送信先が未設定・リトライ後も失敗、一時的な障害など。 |
| `unknown_result` | 外部送信の結果を確認できなかった（相手側に届いている可能性があるため再送前に確認が必要）。 |
