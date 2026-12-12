# 自動化

自動化は、時刻やタスクの変化、外部からの呼び出しをきっかけに動く TypeScript プログラム（`main.ts`）です。画面の入力欄で作りたい自動化を頼むと、コーディネーターがコードを作成します。このページでは、画面でコードを読むときや自分で書くときに使う、トリガーの種類、イベントの中身、制限と操作をまとめます。

型定義ファイル（`alpacawork.d.ts`）は、次のコマンドで出力できます。

```bash
alpacawork automation types
```

## プログラムの形と実行の順

自動化の `main.ts` は、次の3つを export します（`trigger` は省略できます）。

| export | 必須 | 役割 |
| --- | --- | --- |
| `config` | 必須 | トリガーの種類と絞り込み条件（`on`）、タイムゾーン（`timezone`）、上限（`limits`）、使う AI と送信先（`uses`）を定義します。 |
| `trigger` | 省略可 | イベントが `config.on` に一致した直後に呼ばれます。タスクを読む操作や AI 判定だけを使って「今回は実行するか」を返し、必要なら引き継ぎ用の JSON を `run` へ渡せます。 |
| `run` | 必須 | `trigger` が実行すると返したとき（または `trigger` が無いとき）に呼ばれます。タスクの作成・コメント・外部送信などを行い、結果を返します。 |

実行は次の順で進みます。

1. `config.on` のトリガーと絞り込み条件（`where`）に一致するイベントが起きる。
2. `trigger` がある場合、制限時間（60秒固定）の中で `trigger` が呼ばれる。`run: false` を返すと、その回は「スキップ」で終わる。
3. 実行前の上限（1日の回数上限や実行間隔など）を確認する。上限に掛かるとスキップされる。
4. `run` が制限時間（`limits.timeoutMinutes`、既定 10分）の中で呼ばれる。

`trigger` と `run` の戻り値は次の形です。

| 関数 | フィールド | 型 | 必須 | 説明 |
| --- | --- | --- | --- | --- |
| `trigger` | `run` | `boolean` | 必須 | `true` なら `run` へ進み、`false` ならスキップします。 |
| `trigger` | `reason` | `string` | 必須 | 判定の理由（1行、300文字まで）。実行履歴に表示されます。 |
| `trigger` | `context` | `Json` | 省略可 | `run` に引き継ぐ任意の JSON（16 KiB まで）。省略時は `run` に `null` が渡ります。 |
| `run` | `summary` | `string` | 必須 | 実行結果の要約（1行、300文字まで）。実行履歴に表示されます。 |
| `run` | `report` | `string` | 省略可 | 詳細な報告本文（16,384 UTF-8 バイトまで）。省略時は記録しません。 |
| `run` | `notify` | `true` | 省略可 | `true` を返すと完了時にユーザーへ通知します。省略時は通知しません。 |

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

- **時刻**: イベントや操作に含まれる時刻（`at`, `scheduledAt`, `firstAt`, `lastAt`, `startedAt`, `endedAt`）は、すべて ISO 8601 の UTC 文字列です（例: `2026-12-13T00:00:00.000Z`）。
- **手動テスト実行**: テスト実行やプレビューで動かしたときは、どのイベントでも `manual` が `true` になります。通常の稼働時は `false` です。
- **タスクの基本状態（`TaskState`）**: `todo`・`doing`・`error`・`waiting`・`done`・`stopped` の6種類です。保留（`held`）は基本状態とは別に管理され、`TaskState` には含まれません。
- **自動化の連鎖防止（`includeAutomated`）**: タスク系の3トリガー（`task.state_changed`・`task.message`・`run.state_changed`）は、既定では自動化が作成したタスクや自動化による操作を対象外にします（`includeAutomated: false`）。`includeAutomated: true` にした場合、同じ自動化でタスクを作成することはできません（`limits.tasksPerRun` は `0` または省略が必要です）。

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

送信元（`by`）によって選べる種類（`type`）と役割（`role`）が決まります。

- **`by: "human"`（あなた・コーディネーター）**:
  - `type`: `answer`（回答）、`send_back`（差し戻し）、`accept`（受け入れ）、`instruction`（指示）
  - `role`: `user`（あなた）、`coordinator`（コーディネーター）
- **`by: "ai"`（AI）**:
  - `type`: `report`（報告）、`question`（質問）、`instruction`（指示）
  - `role`: `owner`（責任者）、`member`（メンバー）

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
| `uses.send` | `string[]` | 省略可 | なし | プロジェクトに設定済みの送信先名の配列（重複なし） |

### 実行時の安全装置

- **同時実行数**: ワークスペース全体で実行とプレビューを合わせて最大 4 件、同じ自動化は同時に 1 件まで動きます。開始待ちの上限は 60 秒です。
- **連続失敗による無効化**: 通常実行が未解決のまま 3 回続けて失敗すると、自動化は自動で無効になります。
- **HTTP 送信先の制限**: 送信先はパブリック IP に解決される HTTPS URL のみ許可され、リダイレクトは追いません。1回の試行は 10 秒、リトライを含めて合計 60 秒・最大 3 回まで試行します（`429`・5xx・到達不能時にリトライ）。レスポンス本文は最大 64 KiB まで返し、空・64 KiB 超過・通信中断時は `null` になります。認証情報やシークレットは伏せられます。

## できる操作とテスト実行・エラー

`trigger` では読み込みと AI 判定だけが使えます。書き込みや外部送信を伴う操作は `run` でのみ使えます。

### 操作の一覧（機能別）

| 機能 | 使える段階 | 何をするか・主な制限 | テスト実行（プレビュー）での動き |
| --- | --- | --- | --- |
| タスクを1件読む | `trigger` / `run` | このプロジェクト内のタスクと最新の履歴最大 50 件（本文は 16,384 バイトで切り詰め）、観測済みスキルを読みます。 | 実タスクを読みます。同じプレビュー中に仮想作成したタスク（`preview-1`〜`preview-5`）も読めます。 |
| タスク一覧を読む | `trigger` / `run` | このプロジェクト内のアクティブなタスクを新しい順で返します（既定 20 件、最大 100 件）。「今日」は自動化のタイムゾーン基準です。 | そのまま実データを読みます。 |
| AI に1回判定を聞く | `trigger` / `run` | 宣言した Claude AI にツールなしで1回問い合わせます。プロンプトは 4,096 バイトまで、データと合わせて 16 KiB まで、タイムアウト 30 秒。Zod スキーマを渡すと検証済み JSON を返します（形式不一致時は1回再試行）。 | そのまま AI を呼び出します（プレビュー枠を消費）。 |
| 送信先から読む（HTTP GET） | `trigger` / `run` | 宣言した送信先（任意の相対パス、8,192 文字まで）へ HTTP GET を行います。429 を除く 500 未満はステータスコードを返します。 | そのまま実通信します。 |
| タスクを作る | `run` のみ | このプロジェクトにタスクを作ります。既定では指定した AI へ即座に依頼します（依頼せずに作ることも可能）。参考データ（JSON、最大 64 KiB）を添付できます。 | 実タスクは作らず、仮想 ID（`preview-1`〜`preview-5`）を返します。 |
| タスクにコメントする | `run` のみ | トリガー元のタスク、またはこの自動化が作ったタスクにコメントを記録します（本文 16,384 バイトまで）。 | 書き込まずに記録予定として扱い、時刻を返します。 |
| 送信先へ送る（HTTP 送信） | `run` のみ | 宣言した送信先へ JSON（最大 64 KiB）を送信します（`POST` / `PUT` / `PATCH`、既定 `POST`）。署名キーがある場合は Standard Webhooks 署名ヘッダーを付けます。 | 送信せず、`status: null`・`body: null` を返します。 |
| この自動化を無効にする | `run` のみ | この自動化を無効化し、現在の実行を止めます。 | 無効化せず、予定として記録します。 |

### エラー（`AlpacaworkError`）

操作が失敗したときは `code` と `operation` を持つ `AlpacaworkError` が投げられます。

| `code` | 意味 |
| --- | --- |
| `limit` | 1日の AI 呼び出し上限や 1回あたりのタスク作成上限に達した。プログラム側で捕捉しなかった場合、`trigger` では「スキップ」、`run` では「停止」になり、失敗回数には数えません。 |
| `forbidden` | 許可されていない操作、未宣言の AI・送信先、プロジェクト外のタスク参照、または停止指示後の呼び出し。 |
| `invalid` | 引数が型・サイズ制限に合わない、スキーマ検証に通らない、パス指定が不正など。 |
| `temporary` | AI が利用不可・タイムアウト、送信先が未設定・リトライ後も失敗、一時的な障害など。 |
| `unknown_result` | 外部送信の結果を確認できなかった（相手側に届いている可能性があるため再送前に確認が必要）。 |

## 引数と操作の現行名

現行の型定義（`alpacawork.d.ts`）における引数名と操作名です。詳細な型と全フィールドの説明は `alpacawork automation types` で出力される `alpacawork.d.ts` を参照してください。

### `trigger` と `run` の引数

| フィールド | `trigger`（`TriggerInput`） | `run`（`RunInput`） | 説明 |
| --- | --- | --- | --- |
| `event` | あり | あり | 発火したトリガーイベント（`config.on.event` に対応する型） |
| `context` | なし | あり | `trigger` が返した `context`（省略時・`trigger` 未定義時は `null`） |
| `sdk` | `TriggerSdk`（読み取り＋AI 判定） | `RunSdk`（全操作） | 操作を呼び出すオブジェクト（`sdk.z` に Zod ビルダーを含む） |
| `signal` | あり（`AbortSignal`） | あり（`AbortSignal`） | 停止指示や制限時間超過で中断を通知するシグナル |
| `preview` | あり（`boolean`） | あり（`boolean`） | テスト実行の事前確認（プレビュー）中なら `true`、通常実行や実動作を伴うテスト実行なら `false` |

### 現行の操作名と入出力型

| 機能 | 操作名 | 入力型 | 戻り値型 |
| --- | --- | --- | --- |
| タスクを1件読む | `sdk.tasks.get(input)` | `TasksGetInput` | `TasksGetOutput` |
| タスク一覧を読む | `sdk.tasks.list(input?)` | `TasksListInput` | `TasksListOutput` |
| AI に1回判定を聞く | `sdk.ai.ask(input)` | `AiAskInput`（`schema` には `sdk.z` のスキーマを渡す） | `string` またはスキーマの出力型 |
| 送信先から読む | `sdk.fetch(input)` | `FetchInput` | `FetchOutput` |
| タスクを作る | `sdk.tasks.create(input)` | `TasksCreateInput` | `TasksCreateOutput` |
| タスクにコメントする | `sdk.tasks.comment(input)` | `TasksCommentInput` | `TasksCommentOutput` |
| 送信先へ送る | `sdk.send(input)` | `SendInput` | `SendOutput` |
| この自動化を無効にする | `sdk.disable()` | なし | `DisableOutput` |
