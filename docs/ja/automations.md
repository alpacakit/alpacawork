# 自動化

自動化は、時刻やタスクの変化、外部からの呼び出しをきっかけに動く TypeScript プログラム（`main.ts`）です。画面の入力欄で作りたい自動化を頼むと、[コーディネーター](reference.md#役の名前)がコードを作成します。このページでは、画面でコードを読むときや自分で書くときに必要な、プログラムの構造、トリガーとイベントの中身、プレビューとテスト実行の違い、制限、操作の詳細をまとめます。

型定義ファイル（`alpacawork.d.ts`・`alpacawork-zod.d.ts`）と6つの例は、次のコマンドで指定したディレクトリへ書き出せます。

```bash
alpacawork automation types --dir <ディレクトリ>
```

書き出される6つの例は、`ci-failure`（外部呼び出しで CI 失敗の調査を依頼）、`review-notes`（差し戻し時に記録タスクへ追記）、`run-failure`（責任者の実行失敗を記録）、`slack-completion`（完了時に Slack へ送信）、`user-instruction`（直接指示の記録）、`waiting-digest`（毎朝の確認待ち一覧）です。自分で書いた `main.ts` は `alpacawork automation new`（新規の下書き保存）や `alpacawork automation save`（新しい版の保存）で登録し、`alpacawork automation preview` と `alpacawork automation try` で動作確認できます。外部の送信先は、自動化の画面または `alpacawork automation destination set` でプロジェクトごとに設定します。

## 最小の例

タスクが完了（`done`）したときに、設定済みの送信先 `slack` へ送る例です。

```ts
import type { Config, RunHandler } from 'alpacawork';

export const config = {
  on: { event: 'task.state_changed', where: { to: 'done' } },
  limits: { perDay: 20 },
  uses: { destinations: ['slack'] },
} satisfies Config;

/** タスクが完了したら Slack へ通知する。 */
export const run: RunHandler<typeof config> = async (event, context) => {
  const response = await context.destinations.send({
    to: 'slack',
    body: { text: `Completed ${event.task.id}: ${event.task.title}` },
  });
  return { summary: response.preview ? 'Prepared the Slack message.' : `Slack returned HTTP ${response.status}.` };
};
```

## プログラムの形と実行の順

`main.ts` は `config` と `run`（任意で `trigger`）を export します。`run` 関数（定義する場合は `trigger` 関数も）の直前には `/** ... */` 形式の JSDoc が必須です。先頭行の要約（1〜80文字）と本文・タグ（`@param`・`@returns`・`@throws`）は保存時に構文から読み取られ、自動化の画面で処理の説明や版どうしの差分表示に使われます。

| export | 必須 | 役割 |
| --- | --- | --- |
| `config` | 必須 | トリガーと絞り込み条件（`on`）、タイムゾーン（`timezone`）、上限（`limits`）、使う AI と送信先（`uses`）をリテラルで定義。`Config` 型（`satisfies Config`）で項目を型検査する。保存時はコードを実行せず構文だけを読み取るため、変数や関数呼び出しは使えない |
| `trigger` | 省略可 | イベントが `config.on` に一致した直後に呼ばれる関数。読み取り操作と AI 判定だけを使って今回の実行可否を返し、引き継ぎ用の JSON を `run` 関数へ渡せる |
| `run` | 必須 | `trigger` 関数の戻り値 `run` が `true` のとき（または `trigger` 関数が無いとき）に呼ばれる関数。タスクの作成・コメント・外部送信などを行い、結果を返す |

通常実行は次の順で進みます。

1. `config.on` のトリガーと絞り込み条件（`where`）に一致するイベントが起きる。
2. 1日の回数上限や実行間隔などの条件を確認する。条件に掛かるとスキップされる。
3. `trigger` 関数がある場合、60秒以内で呼ばれる。戻り値の `run` フィールドが `false` ならスキップで終わる。
4. `run` 関数の開始直前に、上限や待機条件をもう一度確認する。条件に掛かるとスキップされる。
5. `limits.timeoutMinutes` 以内で `run` 関数が呼ばれる。

### `trigger` と `run` の引数

`trigger` 関数と `run` 関数は、第1引数に `event`、第2引数に `context` を受け取ります。通常は `TriggerHandler<typeof config>`・`RunHandler<typeof config>` で型を付けます（同期関数と `async` 関数のどちらも書けます）。関数宣言で書く場合は `EventFor<typeof config>`・`TriggerContext<typeof config>`・`RunContext<typeof config>` を使います。`typeof config` を渡すと、`event` の型や宣言済みの AI 名・送信先名が型検査で絞り込まれます。使わない引数は省略でき、`context` だけ使うときは第1引数を `_event` とします。

第1引数 `event` には `config.on.event` に対応するイベント（`EventFor<typeof config>`、中身は[トリガーの一覧](#トリガーの一覧)）が渡ります。第2引数 `context` には操作メソッドと実行時の情報が入り、`trigger` 関数では読み取り操作と AI 判定だけ（`TriggerContext`）、書き込み・外部送信・`triggerData` は `run` 関数でのみ使えます（`RunContext`）。

| プロパティ | `trigger`（`TriggerContext`） | `run`（`RunContext`） | 内容 |
| --- | --- | --- | --- |
| `z` | あり | あり | `context.ai.ask` の応答スキーマを作る Zod（`z`） |
| `tasks.get` | あり | あり | 対象範囲内のタスク1件と最新の履歴・使われたスキルを読む |
| `tasks.list` | あり | あり | 対象範囲内のアーカイブされていないタスクを新しい順で読む |
| `tasks.create` | なし | あり | 対象プロジェクトにタスクを作る |
| `tasks.comment` | なし | あり | トリガー元のタスク、またはこの自動化が作ったタスクにコメントを書く |
| `ai.ask` | あり | あり | 宣言した Claude AI にツールなしで1回問い合わせる |
| `destinations.get` | あり | あり | 宣言した送信先へ HTTP GET を行う |
| `destinations.send` | なし | あり | 宣言した送信先へ JSON データを送る |
| `automation.disable` | なし | あり | この自動化を無効化し、現在の実行を止める |
| `triggerData` | なし | あり（`Json`） | `trigger` 関数の戻り値 `data`（省略時・`trigger` 未定義時は `null`） |
| `abortSignal` | あり（`AbortSignal`） | あり（`AbortSignal`） | 停止指示や制限時間超過で中断を通知するシグナル |
| `preview` | あり（`boolean`） | あり（`boolean`） | プレビュー中なら `true`、通常実行・テスト実行なら `false` |

### `trigger` と `run` の戻り値

| 関数 | フィールド | 型 | 必須 | 内容 |
| --- | --- | --- | --- | --- |
| `trigger`（`TriggerResult`） | `run` | `boolean` | 必須 | `true` なら `run` 関数へ進み、`false` ならスキップ |
| `trigger`（`TriggerResult`） | `reason` | `string` | 必須 | 判定の理由（1行、300文字まで）。実行履歴に表示 |
| `trigger`（`TriggerResult`） | `data` | `Json` | 省略可 | `run` 関数へ `context.triggerData` として渡す JSON（16 KiB まで、省略時は `null`） |
| `run`（`RunResult`） | `summary` | `string` | 必須 | 実行結果の要約（1行、300文字まで）。実行履歴に表示 |
| `run`（`RunResult`） | `report` | `string` | 省略可 | 詳細な報告本文（16,384 UTF-8 バイトまで、省略時は記録しない） |
| `run`（`RunResult`） | `notify` | `boolean` | 省略可 | 通常実行で `true` を返すと完了時にあなたへ通知（既定 `false`、プレビュー・テスト実行では無視） |

## プレビューとテスト実行

動作確認には、予定だけを確かめる「プレビュー」と、選んだイベントで実際に動かす「テスト実行」の2段階があります。画面では「テスト実行」ダイアログでイベントを選ぶと最初にプレビューが走り、「実行予定の処理」を確認したあと「実行する」を押すとテスト実行が始まります。CLI では `alpacawork automation preview`（`--run` で `run` 関数まで確認）と `alpacawork automation try` に対応します。

| 段階 | `context.preview` | `event.manual` | 読み取りと `ai.ask` | 書き込みと外部送信 | 上限の扱い |
| --- | --- | --- | --- | --- | --- |
| 通常実行 | `false` | `false` | 実際に動く | 実際に動く | `limits` の全項目を適用 |
| プレビュー | `true` | `true` | 実際に動く | 実行せず予定だけを記録し `preview: true` を返す | `limits.perDay` は対象外。`ai.ask` はプレビュー枠（プロジェクト1日50回・全体200回）を消費 |
| テスト実行 | `false` | `true` | 実際に動く | 実際に動く（タスク作成・コメント・外部送信も実行される） | `perDay`・`cooldownMinutes`・`waitForPrevious`・`aiCallsPerDay` は対象外。`urgent`・`notify` は無視。作ったタスクにはテストの印が付く |

## トリガーの一覧

自動化を動かせるタイミングは5種類です。

| 画面での呼び名 | `config.on.event` | いつ起きるか | `where` で絞り込める項目 |
| --- | --- | --- | --- |
| 定期実行 | `schedule` | cron で指定した時刻になったとき | `cron` |
| 状態変更 | `task.state_changed` | タスクの基本状態が変わったとき | `from`, `to`, `userRequestedOnly`, `skills`, `includeAutomated` |
| 指示・質問 | `task.message` | あなた・コーディネーター・AI がタスクにメッセージを送ったとき | `by`, `type`, `role`, `contains`, `includeAutomated` |
| AI の実行 | `run.state_changed` | タスクの AI 実行（Run）が始まった・終わったとき | `to`, `role`, `includeAutomated` |
| 外部呼び出し | `signal` | CLI または外部から呼び出す専用 URL（受信 URL）から届いたとき | なし（`where` は省略） |

### 共通のルールと型

タスクの役割（あなた・コーディネーター・責任者・メンバー）や基本状態・保留の意味は[言葉とコマンドの一覧](reference.md#役の名前)を参照してください。

| 項目 | 内容 |
| --- | --- |
| 時刻の形式 | イベントや操作の時刻（`at`, `scheduledAt`, `firstAt`, `lastAt`, `startedAt`, `endedAt`）はすべて ISO 8601 の UTC 文字列（例: `2026-12-13T00:00:00.000Z`） |
| イベント識別子（`ref`） | 各イベントを識別する ID。履歴の記録 ID、予定時刻、最初の呼び出しの UUID などトリガーごとの値が入る |
| タスクの基本状態（`TaskState`） | `todo`（未着手）・`doing`（作業中）・`error`（エラー）・`waiting`（確認待ち／レビュー待ち）・`done`（完了）・`stopped`（中止）の6種類。[保留](reference.md#タスクの状態)（`held`）は別管理で `TaskState` には含まれない |
| 作成元情報（`AutomationOrigin`） | 自動化が作成したタスクに付く `{ automationId, name, runNumber }`（自動化 ID・作成時の名前・実行番号）。通常のタスクは `null` |
| 自動化の連鎖防止（`includeAutomated`） | タスク系の3トリガーは既定で、自動化が作成したタスクや自動化による操作を対象外にする（`false`）。`true` にすると同じ自動化でタスクを作成できない（`limits.tasksPerRun` は `0` または省略） |
| JSON 値（`Json`） | `string`・`number`・`boolean`・`null`・`Json[]`・`{ [key: string]: Json }` のいずれか |

タスク系の3トリガーでは、`event.task` に共通の形（`EventTask`）が入ります。`title` はイベントを読んだ時点のタスク名、`state` は履歴から取れないときは現在の基本状態です。

| フィールド | 型 | 内容 |
| --- | --- | --- |
| `id` | `string` | タスク ID（例: `T12`） |
| `title` | `string` | イベントを読んだ時点のタスクのタイトル |
| `state` | `TaskState` | イベント時の基本状態（履歴から取れないときは現在の基本状態） |
| `userRequested` | `boolean` | あなたが直接依頼したタスクなら `true` |
| `origin` | `AutomationOrigin \| null` | 自動化が作成したタスクなら作成元情報、通常のタスクは `null` |

### 定期実行（`schedule`）

`config.on.where.cron` で指定した時刻になると動きます。cron の時刻は `config.timezone`（省略時はサーバーの PC のタイムゾーン）で解釈されます。

`where`: `cron`（`string`、必須）— 5フィールドの cron 式（分・時・日・月・曜日、160文字まで）。

`event` の中身（`ScheduleEvent`）:

| フィールド | 型 | 内容 |
| --- | --- | --- |
| `kind` | `"schedule"` | イベントの種類 |
| `ref` | `string` | 予定時刻の ISO 8601 UTC 文字列（画面で手動入力したテストデータは `written-<at>`、CLI の `--event-file` は渡した `ref` のまま） |
| `at` | `string` | イベント発生時刻 |
| `manual` | `boolean` | プレビュー・テスト実行なら `true`、通常実行なら `false` |
| `scheduledAt` | `string` | この実行が予定されていた時刻 |

### 状態変更（`task.state_changed`）

タスクの基本状態が別の状態へ変わったときに動きます。保留の付け外しだけでは動きません。

絞り込み条件（`where`）:

| 項目 | 型 | 必須 | 既定値 | 内容 |
| --- | --- | --- | --- | --- |
| `from` | `TaskState \| TaskState[]` | 省略可 | すべての状態 | 変更前の状態（単一または重複なしの配列） |
| `to` | `TaskState \| TaskState[]` | 必須 | — | 変更後の状態。`from` から起こり得る遷移が1つも無い指定（例: `to: "todo"`、同じ状態どうし、`from: "stopped", to: "done"`）は保存時に断られる |
| `userRequestedOnly` | `boolean` | 省略可 | `false` | `true` のとき、あなたが直接依頼したタスクだけを対象にする |
| `skills` | `string[]` | 省略可 | 絞り込まない | タスクで使われたスキル名の配列（重複なし）。いずれか1つ以上を使ったタスクに一致（集計待ちは最大60秒） |
| `includeAutomated` | `boolean` | 省略可 | `false` | `true` のとき、自動化が作成したタスクや自動化による状態変更も含める |

`event` の中身（`TaskStateChangedEvent`）:

| フィールド | 型 | 内容 |
| --- | --- | --- |
| `kind` | `"task.state_changed"` | イベントの種類 |
| `ref` | `string` | 状態変更を記録した履歴の記録 ID |
| `at` | `string` | 状態変更が記録された時刻 |
| `manual` | `boolean` | プレビュー・テスト実行なら `true` |
| `task` | `EventTask` | 対象タスクの情報 |
| `title` | `string` | 履歴の記録のタイトル（無い場合はタスクのタイトル） |
| `description` | `string` | 履歴の記録の本文（65,536 UTF-8 バイトで切り詰め） |
| `descriptionTruncated` | `boolean` | `description` が 65,536 UTF-8 バイトで切り詰められたなら `true` |
| `from` | `TaskState` | 変更前の基本状態 |
| `to` | `TaskState` | 変更後の基本状態 |

### 指示・質問（`task.message`）

あなた・コーディネーター・AI がタスク上でメッセージを送ったときに動きます。通常のコメントや管理上の状態変更だけでは動きません。送信元（`by`）によって選べる種類（`type`）と役割（`role`）が決まります。

| `by` | 対象 | `type` に指定できる値 | `role` に指定できる値 |
| --- | --- | --- | --- |
| `"human"` | あなた・コーディネーター | `answer`（回答）、`send_back`（差し戻し）、`accept`（受け入れ）、`instruction`（指示） | `user`（あなた）、`coordinator`（コーディネーター） |
| `"ai"` | AI | `report`（報告）、`question`（質問）、`instruction`（指示） | `owner`（責任者）、`member`（メンバー） |

絞り込み条件（`where`）:

| 項目 | 型 | 必須 | 既定値 | 内容 |
| --- | --- | --- | --- | --- |
| `by` | `"human" \| "ai"` | 必須 | — | 送信元 |
| `type` | `HumanMessageType` / `AiMessageType`（単一または配列） | 省略可 | 送信元の全種類 | `by` に対応するメッセージ種別 |
| `role` | `HumanMessageRole` / `AiRole`（単一または配列） | 省略可 | 送信元の全役割 | `by` に対応する送信者の役割 |
| `contains` | `string` | 省略可 | 絞り込まない | `title` または切り詰め前の `description` に含まれる文字列（大文字小文字を区別、500文字まで） |
| `includeAutomated` | `boolean` | 省略可 | `false` | `true` のとき、自動化が作成したタスクや自動化による操作も含める |

`event` の中身（`TaskMessageEvent`）:

| フィールド | 型 | 内容 |
| --- | --- | --- |
| `kind` | `"task.message"` | イベントの種類 |
| `ref` | `string` | メッセージを記録した履歴の記録 ID |
| `at` | `string` | メッセージが記録された時刻 |
| `manual` | `boolean` | プレビュー・テスト実行なら `true` |
| `task` | `EventTask` | 対象タスクの情報 |
| `title` | `string` | 履歴の記録のタイトル（無い場合はタスクのタイトル） |
| `description` | `string` | メッセージ本文（回答・依頼・質問と選択肢・報告。65,536 UTF-8 バイトで切り詰め） |
| `descriptionTruncated` | `boolean` | `description` が 65,536 UTF-8 バイトで切り詰められたなら `true` |
| `by` | `"human" \| "ai"` | 送信元。`"human"` か `"ai"` で `type` と `role` の型が絞り込まれる |
| `type` | `HumanMessageType` または `AiMessageType` | メッセージの種類 |
| `role` | `HumanMessageRole` または `AiRole` | 送信者の役割 |

### AI の実行（`run.state_changed`）

タスク上の AI の実行（Run）が始まったとき（`running`）、または終わったとき（`succeeded`・`failed`・`stopped`）に動きます。

絞り込み条件（`where`）:

| 項目 | 型 | 必須 | 既定値 | 内容 |
| --- | --- | --- | --- | --- |
| `to` | `RunState \| RunState[]` | 必須 | — | 対象の実行状態（`running`・`succeeded`・`failed`・`stopped`） |
| `role` | `AiRole \| AiRole[]` | 省略可 | `owner` と `member` | 対象の役割（`owner` = 責任者、`member` = メンバー） |
| `includeAutomated` | `boolean` | 省略可 | `false` | `true` のとき、自動化が作成したタスク上の実行も含める |

`event` の中身（`RunStateChangedEvent`）:

| フィールド | 型 | 内容 |
| --- | --- | --- |
| `kind` | `"run.state_changed"` | イベントの種類 |
| `ref` | `string` | `"<runId>.<to>"` 形式の識別子（例: `R1.failed`） |
| `at` | `string` | 状態が変わった時刻 |
| `manual` | `boolean` | プレビュー・テスト実行なら `true` |
| `task` | `EventTask` | 対象タスクの情報 |
| `title` | `string` | 開始時（`running`）は依頼のタイトル（無ければ依頼本文の1行目、120文字まで）。終了時は最終回答の1行目（120文字まで、回答が無ければ空文字） |
| `description` | `string` | 開始時は依頼本文。終了時は最終回答の本文（失敗時を含め、回答が無ければ空文字でエラー文自体は入らない）。65,536 UTF-8 バイトで切り詰め |
| `descriptionTruncated` | `boolean` | `description` が 65,536 UTF-8 バイトで切り詰められたなら `true` |
| `to` | `RunState` | 変化後の実行状態 |
| `run` | `TaskRun` | このイベントを起こした試行の詳細（[event.run の中身](#eventrun-の中身taskrun)） |

#### `event.run` の中身（`TaskRun`）

`id` はその依頼で最初に作られた Run ID で、その他のフィールドはこのイベントを起こした試行の値です。

| フィールド | 型 | 内容 |
| --- | --- | --- |
| `id` | `string` | 依頼の最初の Run ID（例: `R1`） |
| `role` | `AiRole` | 試行の役割（`owner` または `member`） |
| `agent` | `string` | 使ったエージェント名 |
| `model` | `string \| null` | 選んだモデル名（未指定時は `null`） |
| `effort` | `string \| null` | 選んだ推論の強さ（未指定時は `null`） |
| `reason` | `RunFailureReason \| null` | `to === "failed"` のときの失敗理由（次の表）。それ以外は `null` |
| `startedAt` | `string \| null` | 開始時刻（未開始なら `null`） |
| `endedAt` | `string \| null` | 終了時刻（`running` 中または未記録なら `null`） |

`event.run.reason` の失敗理由:

| 値 | 意味 |
| --- | --- |
| `exit` | AI エージェントのプロセスが途中で異常終了した |
| `output` | エージェントの出力を読み取れなかった |
| `timeout` | 実行の時間上限を過ぎた |
| `launch` | エージェントを起動できなかった |
| `conversation_busy` | 同じ会話が別の作業に使われていて開始・継続できなかった |
| `attachment_save` | 回答に紐づく添付ファイルを保存できなかった |

### 外部呼び出し（`signal`）

CLI（`alpacawork automation signal`）または画面で発行した受信 URL（外部から HTTP POST で呼び出す専用 URL）から呼び出されたときに動きます。`where` による絞り込みはありません。前回の実行中や待機条件ですぐ動かせないあいだに届いた呼び出しは最大7日間まとめて保持され、動かせる状態になったときに1回のまとまり（バッチ）として渡されます。受け付けの上限はワークスペース全体で毎分60件、自動化ごとに毎分12件です。

`event` の中身（`SignalEvent`）:

| フィールド | 型 | 内容 |
| --- | --- | --- |
| `kind` | `"signal"` | イベントの種類 |
| `ref` | `string` | 最初に受け付けた呼び出しの UUID（画面で手動入力したテストデータは `written-<at>`、CLI の `--event-file` は渡した `ref` のまま） |
| `at` | `string` | まとまりイベントの時刻 |
| `manual` | `boolean` | プレビュー・テスト実行なら `true` |
| `count` | `number` | 1回にまとめられた呼び出しの合計件数 |
| `firstAt` | `string` | 最も古い呼び出しの受信時刻 |
| `lastAt` | `string` | 最も新しい呼び出しの受信時刻 |
| `items` | `SignalItem[]` | 新しい順で最大20件の呼び出し（[event.items の1件](#eventitems-の1件signalitem)） |

#### `event.items` の1件（`SignalItem`）

| フィールド | 型 | 内容 |
| --- | --- | --- |
| `at` | `string` | この呼び出しを受信した時刻 |
| `by` | `SignalSender` | 呼び出し元（`{ kind: "human" }`・`{ kind: "coordinator" }`・`{ kind: "webhook" }`・`{ kind: "task", taskId: string }`） |
| `key` | `string \| null` | 呼び出し側が付けた重複防止キー（512文字まで、未指定時は `null`） |
| `data` | `Json` | 渡された JSON データ（最大 64 KiB。外部からの受信時は入れ子の深さ最大8、手動入力イベントには深さ制限なし） |

## 制限と安全の仕組み

`config.limits`・`config.timezone`・`config.uses` で、実行頻度と使う AI・送信先を宣言します。宣言していない AI や送信先は実行時に断られます。

| 項目 | 型 | 必須 | 既定値 | 内容 |
| --- | --- | --- | --- | --- |
| `timezone` | `string` | 省略可 | サーバーの PC のタイムゾーン | IANA タイムゾーン（例: `Asia/Tokyo`）。cron・`limits.until`・1日の集計に使用 |
| `limits.perDay` | `number` | 必須 | — | 1日あたりの通常実行の上限（1〜200） |
| `limits.cooldownMinutes` | `number` | 省略可 | `0` | 通常実行どうしの最小間隔（分、0〜1440） |
| `limits.waitForPrevious` | `boolean` | 省略可 | `true` | `true` のとき、前回の通常実行が依頼したタスクのうち保留中または `todo`・`doing`・`error` のものが残るあいだは次を待つ（保留でない `waiting` や依頼せず作ったタスクは待たない） |
| `limits.until` | `string` | 省略可 | 期限なし | 有効期限の日付（`YYYY-MM-DD`、`timezone` 基準で当日まで有効） |
| `limits.timeoutMinutes` | `number` | 省略可 | `10` | `run` 関数の時間上限（分、1〜60）。`trigger` 関数は60秒固定 |
| `limits.aiCallsPerDay` | `number` | 省略可 | `20` | この自動化の通常実行での `ai.ask` 上限（1日1〜200）。ワークスペース全体では1日200回まで |
| `limits.tasksPerRun` | `number` | 省略可 | `0` | 1回の実行で作れるタスク数の上限（0〜5）。`includeAutomated: true` のときは `0` または省略のみ |
| `uses.ai` | `Record<string, AiConfig>` | 省略可 | なし | 使う AI の定義（`agent`, `model`, `effort`）。`ai.ask` には Claude 系で `model`・`effort` 両方の指定が必要 |
| `uses.destinations` | `string[]` | 省略可 | なし | 使う送信先名の配列（重複なし）。未設定のまま下書き保存でき、有効にする前に設定が必要 |

### 実行時の安全装置

| 仕組み | 内容 |
| --- | --- |
| 同時実行数 | ワークスペース全体で実行とプレビューを合わせて最大4件、同じ自動化は同時に1件まで。開始待ちの上限は60秒 |
| 連続失敗による無効化 | 通常実行が、成功や再有効化を挟まず3回続けて失敗すると自動で無効になる |
| HTTP 送信先の制限 | パブリック IP に解決される HTTPS URL のみ許可し、リダイレクトは追わない。名前解決とリクエストはそれぞれ10秒上限、リトライを含め合計60秒・最大3回試行（`429`・5xx・到達不能時にリトライ）。レスポンス本文は最大 64 KiB（空・超過・通信中断時は `null`）で、認証情報やシークレットは伏せる |

## 操作の詳細とエラー

各操作は第2引数 `context` から呼び出します。`trigger` 関数と `run` 関数のどちらで使えるかは[引数の一覧](#trigger-と-run-の引数)、プレビューとテスト実行での共通の振る舞いは[プレビューとテスト実行](#プレビューとテスト実行)を参照してください。

プロジェクトに紐づく自動化では、タスク操作はそのプロジェクト内が対象です。ワークスペース全体の自動化では、タスク系のイベントならそのタスクのプロジェクトが対象になります。プロジェクトもタスク系のイベントも無い場合、`tasks.get` と `tasks.list` はワークスペース全体を対象とし、`tasks.create` は断られます。

### `context.tasks.get`

対象範囲内のタスク1件と、最新の履歴最大50件および使われたスキルを読みます。同じプレビュー中に `context.tasks.create` で作った仮想タスク（`preview-1`〜`preview-5`）も読めます。

```ts
const task = await context.tasks.get({ taskId: event.task.id });
```

入力（`TasksGetInput`）: `taskId`（`string`、必須）— 読むタスクの ID。対象範囲外や存在しない ID は `forbidden` を投げます。

戻り値（`TasksGetOutput`）:

| フィールド | 型 | 内容 |
| --- | --- | --- |
| `id` | `string` | タスク ID（プレビュー中の仮想タスクは `preview-1`〜`preview-5`） |
| `title` | `string` | 現在のタイトル |
| `state` | `TaskState` | 現在の基本状態 |
| `userRequested` | `boolean` | あなたが直接依頼したタスクなら `true` |
| `origin` | `AutomationOrigin \| null` | 自動化が作成したタスクなら作成元情報、通常タスクは `null` |
| `records` | `TaskRecord[]` | 最新の履歴最大50件（新しい順、次の表） |
| `skills` | `TaskSkills \| null` | 使われたスキル（`names: string[]` と集計完了フラグ `complete: boolean`）。集計済みの実行が無い場合は `null` |
| `preview` | `boolean` | 現在のプレビューで作った仮想タスクなら `true`、実タスクなら `false` |

`records` の各要素（`TaskRecord`）:

| フィールド | 型 | 内容 |
| --- | --- | --- |
| `at` | `string` | 記録された時刻 |
| `by` | `"human" \| "ai" \| "automation"` | 記録した主体の種類 |
| `kind` | `"report" \| "question" \| "answer" \| "send_back" \| "accept" \| "instruction" \| "comment"` | 記録の種類 |
| `title` | `string` | 記録のタイトル（無ければ空文字） |
| `description` | `string` | 記録の本文（16,384 UTF-8 バイトで切り詰め） |
| `truncated` | `boolean` | `description` が 16,384 UTF-8 バイトで切り詰められたなら `true` |

### `context.tasks.list`

対象範囲内のアーカイブされていないタスクを新しい順で返します。「今日」は自動化のタイムゾーン基準です。引数全体が省略できます。

```ts
const { tasks } = await context.tasks.list({ state: 'waiting', limit: 20 });
```

入力（`TasksListInput`、引数全体が省略可）:

| フィールド | 型 | 既定値 | 内容 |
| --- | --- | --- | --- |
| `createdByThis` | `boolean` | `false` | `true` のとき、この自動化が作成したタスクだけ返す |
| `title` | `string` | 絞り込まない | タイトルの完全一致 |
| `state` | `TaskState \| TaskState[]` | 絞り込まない | 基本状態 |
| `since` | `string` | 下限なし | ISO 8601 UTC 時刻。これより後に作成されたタスクだけ返す |
| `createdToday` | `boolean` | `false` | `true` のとき、自動化のタイムゾーンで今日作成されたタスクだけ返す |
| `limit` | `number` | `20` | 返す件数の上限（1〜100） |

戻り値（`TasksListOutput`）は `{ tasks: TaskListItem[] }` で、各要素（`TaskListItem`）は次のフィールドを持ちます。

| フィールド | 型 | 内容 |
| --- | --- | --- |
| `id` | `string` | タスク ID |
| `title` | `string` | 現在のタイトル |
| `state` | `TaskState` | 現在の基本状態 |
| `origin` | `AutomationOrigin \| null` | 自動化が作成したタスクなら作成元情報、通常タスクは `null` |

### `context.ai.ask`

`config.uses.ai` に宣言した Claude AI（`model` と `effort` が非 `null`）へツールなしで1回問い合わせます。タイムアウトは30秒で、`prompt` と `data` をまとめて JSON にした大きさが 16 KiB まで渡せます。`schema` の形式に合わない場合は同じ30秒の中で1回だけ再試行し、1日の回数枠は試行ごとに減ります。

```ts
const reply = await context.ai.ask({ ai: 'judge', prompt: 'Should we run?', data: { title: event.task.title }, schema: context.z.object({ ok: context.z.boolean() }) });
```

入力（`AiAskInput`）:

| フィールド | 型 | 必須 | 既定値 | 内容 |
| --- | --- | --- | --- | --- |
| `ai` | `string` | 必須 | — | `config.uses.ai` に宣言した Claude 系 AI 名（`model`・`effort` 指定済み） |
| `prompt` | `string` | 必須 | — | AI への指示文（4,096 UTF-8 バイトまで） |
| `data` | `Json` | 省略可 | なし | 参考情報として渡す JSON データ（指示ではなくデータとして扱う） |
| `schema` | `z.ZodType` | 省略可 | なし（プレーンテキスト） | `context.z` で作る応答スキーマ |

戻り値は、`schema` を省けば `string`、渡せばそのスキーマの出力型（`z.output<S>`）です。主なエラーは、未宣言の `ai` で `forbidden`、`model`・`effort` 未指定・16 KiB 超過・再試行後も形式不一致で `invalid`、AI が使えない・30秒超過で `temporary`、1日の回数上限到達で `limit` です。

### `context.destinations.get`

`config.uses.destinations` に宣言した送信先へ HTTP GET を行います。プレビューでも実通信するため、送信先が未設定だと失敗します。

```ts
const response = await context.destinations.get({ to: 'status', path: '/health' });
```

入力（`DestinationsGetInput`）:

| フィールド | 型 | 必須 | 既定値 | 内容 |
| --- | --- | --- | --- | --- |
| `to` | `string` | 必須 | — | `config.uses.destinations` に宣言した送信先名 |
| `path` | `string` | 省略可 | ベース URL | 送信先 URL の後ろに付ける相対パス（8,192文字まで。`..`・スキーム指定・送信先ベース外への移動や既存クエリとの衝突は不可） |

戻り値（`DestinationsGetOutput`）: `status`（`number`、429を除く500未満の HTTP ステータスコード。4xx も例外にならず返る。429・5xx はリトライ後に `temporary`）と `body`（`string | null`、認証情報を伏せた UTF-8 レスポンス本文最大 64 KiB。空・超過・中断時は `null`）。主なエラーは、未宣言の `to` で `forbidden`、不正な `path` で `invalid`、送信先未設定・送信先変更・リトライ後も失敗・60秒超過で `temporary` です。

### `context.tasks.create`

対象プロジェクトに新しいタスクを作ります（`run` 関数のみ）。`request` を省くか `true` にすると `ai` と `instruction` が必須になり、作成と同時に AI へ作業を依頼します。`request: false` なら AI を割り当てずにタスクだけ作ります。プレビューでは仮想 ID（`preview-1`〜`preview-5`）を返します。

```ts
const task = await context.tasks.create({ title: 'Investigate failure', ai: 'worker', instruction: 'Check the logs.' });
```

入力（`TasksCreateInput`）:

| フィールド | 型 | 必須 | 既定値 | 内容 |
| --- | --- | --- | --- | --- |
| `title` | `string` | 必須 | — | 作成するタスクのタイトル |
| `instruction` | `string` | `request: false` 以外は必須 | — | AI への作業指示（空白のみ不可、`request: false` では省略可・未使用） |
| `ai` | `string` | `request: false` 以外は必須 | — | `config.uses.ai` に宣言した AI 名（`request: false` では省略可・未使用） |
| `request` | `boolean` | 省略可 | `true` | `true` なら AI を配置して依頼、`false` ならタスクだけ作成 |
| `awaitReview` | `boolean` | 省略可 | `false` | `true` のとき、完了後にあなたの確認待ち（レビュー待ち）にする |
| `urgent` | `boolean` | 省略可 | `false` | 通常実行で依頼を緊急扱いにする（テスト実行・`request: false` では無視） |
| `data` | `Json` | 省略可 | なし | タスクに添付する参考用の JSON データ（64 KiB まで） |

戻り値（`TasksCreateOutput`）は `{ id: string, preview: boolean }` です。主なエラーは、`limits.tasksPerRun` 到達で `limit`、未宣言の `ai` で `forbidden`、AI が使えないとき `temporary`、ワークスペース全体の自動化でタスクイベントが無い場合や指示文が上限超過の場合に `invalid` です。

### `context.tasks.comment`

トリガー元のタスク、またはこの自動化が作ったタスクにコメントを書きます（`run` 関数のみ）。

```ts
const posted = await context.tasks.comment({ taskId: event.task.id, title: 'Note', description: 'Recorded the result.' });
```

入力（`TasksCommentInput`）:

| フィールド | 型 | 必須 | 内容 |
| --- | --- | --- | --- |
| `taskId` | `string` | 必須 | トリガー元のタスク、またはこの自動化が作ったタスクの ID |
| `title` | `string` | 必須 | コメントのタイトル |
| `description` | `string` | 必須 | コメント本文（16,384 UTF-8 バイトまで） |

戻り値（`TasksCommentOutput`）は `{ at: string, preview: boolean }` です。対象外のタスク ID や別プロジェクトのタスクを指定すると `forbidden` を投げます。

### `context.destinations.send`

`config.uses.destinations` に宣言した送信先へ JSON データを送ります（`run` 関数のみ）。署名キーが設定された送信先には Standard Webhooks 署名ヘッダー（`webhook-id`, `webhook-timestamp`, `webhook-signature`）を自動で付けます。4xx の応答は例外にならず `status` に返るため、成功かどうかは `status` を確認してください。プレビューでは通信せず、送信先が未設定でも予定を記録して `{ preview: true, status: null, body: null }` を返します。

```ts
const response = await context.destinations.send({ to: 'slack', body: { text: 'Completed' } });
```

入力（`DestinationsSendInput`）:

| フィールド | 型 | 必須 | 既定値 | 内容 |
| --- | --- | --- | --- | --- |
| `to` | `string` | 必須 | — | `config.uses.destinations` に宣言した送信先名 |
| `path` | `string` | 省略可 | ベース URL | 送信先 URL の後ろに付ける相対パス（8,192文字まで、規則は `destinations.get` と同じ） |
| `method` | `"POST" \| "PUT" \| "PATCH"` | 省略可 | `"POST"` | 使用する HTTP メソッド |
| `body` | `Json` | 省略可 | 空本文 | 送る JSON データ（64 KiB まで） |

戻り値（`DestinationsSendOutput`、`preview` の値で `status` と `body` の型が決まります）:

| フィールド | 送信時（`preview: false`） | プレビュー時（`preview: true`） | 内容 |
| --- | --- | --- | --- |
| `preview` | `false` | `true` | 実際に送ったか、プレビューで予定記録したか |
| `status` | `number` | `null` | 送信時は429を除く500未満の HTTP ステータスコード（4xx もここに返る） |
| `body` | `string \| null` | `null` | 送信時は認証情報を伏せた UTF-8 本文（最大 64 KiB、空・超過・中断時は `null`） |

主なエラーは `destinations.get` と同じ条件に加え、送信結果を確認できなかったときに `unknown_result` を投げます。

### `context.automation.disable`

この自動化を無効化し、現在の実行を止めます（`run` 関数のみ）。入力は無く、戻り値（`AutomationDisableOutput`）は `{ preview: boolean }` です。

```ts
const disabled = await context.automation.disable();
```

### エラー（`AlpacaworkError`）

操作が失敗したときは `code`（`AutomationErrorCode`）と `operation`（`AutomationOperation`）を持つ `AlpacaworkError` が投げられます。停止指示や制限時間超過で中断したときは、`AlpacaworkError` ではなく `AbortError` が返る場合があります。

| `code` | 意味 |
| --- | --- |
| `limit` | 1日の AI 呼び出し上限や1回のタスク作成上限に達した。捕捉しなかった場合、`trigger` 関数ではスキップ、`run` 関数では停止になり、失敗回数に数えない |
| `forbidden` | 許可されていない操作、未宣言の AI・送信先、対象外のタスク参照、または停止指示後の呼び出し |
| `invalid` | 引数が型・サイズ制限に合わない、スキーマ検証に通らない、`path` 指定が不正など |
| `temporary` | AI が利用不可・タイムアウト、送信先が未設定・リトライ後も失敗、一時的な障害など |
| `unknown_result` | 外部送信の結果を確認できなかった（相手側に届いている可能性があるため再送前に確認が必要） |
