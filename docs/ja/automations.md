# 自動化

自動化は、時刻やタスクの変化、外部からの呼び出しをきっかけに動く TypeScript プログラム（`main.ts`）です。画面の入力欄で作りたい自動化を頼むと、コーディネーター（窓口の AI）がコードを作成します。このページでは、画面でコードを読むときや自分で書くときに必要な、登録の手順、プログラムの構造、トリガーとイベントの中身、プレビューとテスト実行の違い、制限、操作の詳細をまとめます。

`alpacawork automation types --dir <ディレクトリ>` で型定義ファイル（`alpacawork.d.ts`・`alpacawork-zod.d.ts`）と6つの例を書き出せます。

- `ci-failure`: 外部呼び出しで CI 失敗の調査を依頼
- `review-notes`: 差し戻し時に記録タスクへ追記
- `run-failure`: 責任者の実行失敗を記録
- `slack-completion`: 完了時に Slack へ送信
- `user-instruction`: 直接指示の記録
- `waiting-digest`: 毎朝の確認待ち一覧

## 書いてから有効にするまで

自動化は保存しただけでは動きません。この状態を下書きと呼びます。中身を変えて保存すると新しい版になり、同じ中身で保存し直しても版は増えません。有効にすると最新の版が動き始めます。

`automation.hash` は保存や設定変更のたびに変わる値で、古い状態の上書きを防ぐ `--expected-hash` に使います。各コマンドの詳しい引数は `alpacawork automation <コマンド> -h` で確認できます。

1. 型定義と例を書き出し、同じディレクトリに `main.ts` を作ります。
   - `alpacawork automation types --dir <ディレクトリ>`
   - 保存時は構文だけを読み、型は検査されません。型の誤りは、書き出したディレクトリで `tsc --noEmit --strict --target es2022 main.ts alpacawork.d.ts alpacawork-zod.d.ts`（`npx tsc` でも可）を実行して確認します。`alpacawork-zod.d.ts` は、`alpacawork.d.ts` から参照される `context.z`（Zod）の型定義です。
2. 送信先（自動化から送る先の HTTPS URL に名前を付けて登録した物）を使う自動化なら、自動化の画面か次のコマンドでプロジェクトごとに設定します。
   - `alpacawork automation destination set --under <プロジェクト ID> --name <送信先名> --url <HTTPS URL>`
   - `--url` を使うコマンドは人だけが実行でき、AI からは実行できません。認証ヘッダーは `--header`、署名キーは `--signing-key` で渡せます。
3. 下書きとして新規保存します。送信先を使う自動化は、送信先を設定したのと同じプロジェクトを `--under` に指定してください。
   - `alpacawork automation new --name <名前> --under <プロジェクト ID> --dir <ディレクトリ>`
   - `--under` を省くとワークスペース全体の自動化になり、送信先は使えません。戻り値の `automation.id` と `automation.hash` を次の手順で使います。
4. プレビューを実行し、`run` 関数の予定とテスト実行用の `preview.hash` を確認します。
   - `alpacawork automation preview --automation <自動化 ID> --run`
   - `--run` を付けると、`trigger` 関数に続けて `run` 関数もプレビューします。付けないと、`trigger` 関数だけをプレビューします。
   - 定期実行以外でイベントを指定しない場合は直近の候補 `events` だけが返り、`preview` は `null` になります。候補の `ref` を `--event <ref>` に渡してもう一度実行してください。
   - 候補が無いときは、`--event-file <パス>` にそのトリガーの「`event` の中身」の全フィールド（`kind`・`ref`・`at` を含む）を書いた JSON ファイルを渡します。`manual` は省略でき、書いても常に `true` として扱われます。タスク系のトリガー（`task.state_changed`・`task.message`・`run.state_changed`）では、`task.id` に実在するタスク ID を書きます。架空の ID や、プロジェクトを指定した自動化での別プロジェクトのタスクは断られます。
5. 成功したプレビューの `preview.hash` を使い、テスト実行します。
   - `alpacawork automation try --automation <自動化 ID> --preview-hash <preview.hash>`
   - 人だけが実行でき、AI からは実行できません。保存済みの最新の版で7日以内に成功した `preview.hash` が必要です。
   - `--event` と `--event-file` は省略でき、省略するとプレビュー時のイベントで動きます。指定する場合は、プレビューと同じイベントでなければ断られます。
6. 自動化を有効にします。
   - `alpacawork automation enable --automation <自動化 ID> --expected-hash <automation.hash>`
   - 人だけが実行でき、AI からは実行できません。
   - 保存した版には自動で AI レビューが走り、画面の「AI レビュー」または `alpacawork automation get --automation <自動化 ID>` の `automation.latest.review.state` で状態を確認できます。
   - `running` の間は有効にできません。`ok` ならそのまま有効にできます。`fix`（必須の修正がある）または `unavailable`（レビューできなかった）のときは、内容を確認したうえで `--acknowledge-review` を付けます。
7. コードを直したときは、`alpacawork automation get --automation <自動化 ID>` で最新の `automation.hash` を確認し、新しい版として保存します。
   - `alpacawork automation save --automation <自動化 ID> --expected-hash <automation.hash> --dir <ディレクトリ>`
   - 稼働中の自動化では、新しい版を有効にするまで前の版が動き続けます。

テスト実行や通常実行の結果（`summary`・`report`）は、画面の「履歴」、または `alpacawork automation run list --automation <自動化 ID>` と `alpacawork automation run get --automation <自動化 ID> --number <実行番号>` で確認できます。下書き保存前のディレクトリを先に試すときは、`alpacawork automation preview` で `--automation` の代わりに `--dir <ディレクトリ>` を渡し、プロジェクトを指定するなら `--under <プロジェクト ID>` も付けます。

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
  if (response.preview) return { summary: 'Prepared the Slack message.' };
  if (response.status >= 400) throw new Error(`Slack returned HTTP ${response.status}`);
  return { summary: `Slack returned HTTP ${response.status}.` };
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
2. 1日の回数上限や、`limits.cooldownMinutes`（実行間隔）・`limits.waitForPrevious`（前回依頼したタスクの完了待ち）などの条件を確認する。条件に掛かるとスキップされる。
3. `trigger` 関数がある場合、`trigger` 関数が呼ばれる。制限時間は60秒。戻り値の `run` フィールドが `false` ならスキップで終わる。
4. `run` 関数の開始直前に、上限や実行間隔・前回タスクの完了待ちをもう一度確認する。条件に掛かるとスキップされる。
5. `run` 関数が呼ばれる。制限時間は `limits.timeoutMinutes`。

### `trigger` と `run` の引数

`trigger` 関数と `run` 関数は、第1引数 `event` に `config.on.event` に対応するイベント（中身は[トリガーの一覧](#トリガーの一覧)）、第2引数 `context` に操作メソッドと実行時の情報を受け取ります。`trigger` 関数では読み取り操作と AI 判定だけ、`run` 関数では書き込み・外部送信・`triggerData` も使えます。

型は通常 `TriggerHandler<typeof config>`・`RunHandler<typeof config>` を付けます（同期関数と `async` 関数のどちらも可）。関数宣言で書く場合は `EventFor<typeof config>`・`TriggerContext<typeof config>`・`RunContext<typeof config>` を使います。`typeof config` を渡すと、`event` の型や宣言済みの AI 名・送信先名が型検査で絞り込まれます。使わない引数は省略でき、`context` だけ使うときは第1引数を `_event` とします。

| プロパティ | `trigger`（`TriggerContext`） | `run`（`RunContext`） | 内容 |
| --- | --- | --- | --- |
| `z` | あり | あり | `context.ai.ask` の応答スキーマを作る Zod（`z`） |
| `tasks.get` | あり | あり | [対象範囲](#対象範囲)内のタスク1件と最新の履歴・使われたスキルを読む |
| `tasks.list` | あり | あり | [対象範囲](#対象範囲)内のアーカイブされていないタスクを新しい順で読む |
| `tasks.create` | なし | あり | 対象プロジェクトにタスクを作る |
| `tasks.comment` | なし | あり | トリガー元のタスク、またはこの自動化が作ったタスクにコメントを書く |
| `ai.ask` | あり | あり | 宣言した Claude エージェントにツールなしで1回問い合わせる |
| `destinations.get` | あり | あり | 宣言した送信先へ HTTP GET を行う |
| `destinations.send` | なし | あり | 宣言した送信先へ JSON データを送る |
| `automation.disable` | なし | あり | この自動化を無効化し、現在の実行を止める |
| `triggerData` | なし | あり（`Json`） | `trigger` 関数の戻り値 `data`（省略時・`trigger` 未定義時は `null`） |
| `abortSignal` | あり（`AbortSignal`） | あり（`AbortSignal`） | 停止指示や制限時間超過で中断を通知するシグナル |
| `preview` | あり（`boolean`） | あり（`boolean`） | プレビュー中なら `true`、それ以外は `false` |

### `trigger` と `run` の戻り値

| 関数 | フィールド | 型 | 必須 | 内容 |
| --- | --- | --- | --- | --- |
| `trigger`（`TriggerResult`） | `run` | `boolean` | 必須 | `true` なら `run` 関数へ進み、`false` ならスキップ |
| `trigger`（`TriggerResult`） | `reason` | `string` | 必須 | 判定の理由（1行、300文字まで）。実行履歴に表示 |
| `trigger`（`TriggerResult`） | `data` | `Json` | 省略可 | `run` 関数へ `context.triggerData` として渡す JSON（16 KiB まで、省略時は `null`） |
| `run`（`RunResult`） | `summary` | `string` | 必須 | 実行結果の要約（1行、300文字まで）。実行履歴に表示 |
| `run`（`RunResult`） | `report` | `string` | 省略可 | 詳細な報告本文（16 KiB まで、省略時は記録しない） |
| `run`（`RunResult`） | `notify` | `boolean` | 省略可 | 通常実行で `true` を返すと完了時にあなたへ通知（既定 `false`、プレビュー・テスト実行では無視） |

実行の結果は次のように決まります。

- スキップ: `trigger` 関数が正しい形で `run: false` を返したとき。成功にも失敗にも数えない
- 成功: `run` 関数が表に合う値を返したとき
- 失敗: 捕捉されない例外（コードで `throw` したエラーを含む）が起きたとき、制限時間を過ぎたとき、または戻り値の形が合わないとき
- スキップまたは停止: 上限到達のエラー（`code: "limit"`）を捕捉しなかったとき。失敗回数に数えない

たとえば `destinations.send` の 429 以外の 4xx 応答を失敗として扱いたいときは、自分で `throw` します。

## プレビューとテスト実行

動作確認には、予定だけを確かめる「プレビュー」と、選んだイベントで実際に動かす「テスト実行」の2段階があります。画面の「テスト実行」でイベントを選ぶと最初にプレビューが走り、「実行予定の処理」を確認したあと「実行する」を押すとテスト実行が始まります。CLI での手順は[書いてから有効にするまで](#書いてから有効にするまで)を参照してください。有効な自動化を人が選んだイベントで通常実行として1回動かす `alpacawork automation run now` もあります。

`event.manual` は、自動で起きた通常実行だけ `false` で、それ以外（プレビュー・テスト実行・手動実行）はすべて `true` になります。定期実行のプレビューでイベントを指定しなかったときも `true` です。プレビューで予定記録に置き換わるのは `context` の書き込み・送信操作だけです。保存時のコードの読み取りか AI レビューが `context` を通さない副作用（直接の `fetch` やファイル書き出しなど）を見つけた版は、画面ではプレビューを出せずテスト実行へ進めません。見つからなかった副作用は、画面のプレビューでもプログラムがそのまま動くため実際に起きます。CLI のプレビューでは、見つかったかどうかに関係なくプログラムがそのまま動き、副作用が実際に起きます。

| 段階 | `context.preview` | `event.manual` | 読み取りと `ai.ask` | 書き込みと外部送信 | 上限・その他の扱い |
| --- | --- | --- | --- | --- | --- |
| 通常実行（自動発火） | `false` | `false` | 実際に動く | 実際に動く | `limits` の全項目を適用 |
| 手動実行（`alpacawork automation run now`） | `false` | `true` | 実際に動く | 実際に動く | `limits` の全項目を適用 |
| プレビュー | `true` | `true` | 実際に動く | `context` の書き込み・送信操作は予定だけを記録し `preview: true` を返す | `tasksPerRun` と関数の時間上限だけ適用。`perDay`・`cooldownMinutes`・`waitForPrevious`・`until` は対象外。`ai.ask` はプレビュー用のプロジェクト1日50回の上限と、通常実行と共有のワークスペース全体1日200回の上限を使う |
| テスト実行 | `false` | `true` | 実際に動く | 実際に動く（タスク作成・コメント・外部送信も実行される） | `tasksPerRun` と関数の時間上限だけ適用。`perDay`・`cooldownMinutes`・`waitForPrevious`・`until`・`aiCallsPerDay` は対象外。`urgent`・`notify` は無視され、作ったタスクにはテスト実行で作られたことを示す「テスト」の印が付く |

## トリガーの一覧

自動化を動かせるタイミングは5種類です。

| 画面での呼び名 | `config.on.event` | いつ起きるか | `where` で絞り込める項目 |
| --- | --- | --- | --- |
| 定期実行 | `schedule` | cron で指定した時刻になったとき | `cron` |
| 状態変更 | `task.state_changed` | タスクの基本状態（保留を別にした状態）が変わったとき | `from`, `to`, `userRequestedOnly`, `skills`, `includeAutomated` |
| 指示・質問 | `task.message` | あなた・コーディネーター・AI がタスクにメッセージを送ったとき | `by`, `type`, `role`, `contains`, `includeAutomated` |
| AI の実行 | `run.state_changed` | タスクの AI 実行（Run）が始まった・終わったとき | `to`, `role`, `includeAutomated` |
| 外部呼び出し | `signal` | CLI または外部から呼び出す専用 URL（受信 URL）から届いたとき | なし（`where` は省略） |

### 共通のルールと型

役の名前（コーディネーター・責任者・メンバー）とタスクの状態・保留の意味は[言葉とコマンドの一覧](reference.md#役の名前)を参照してください。

| 項目 | 内容 |
| --- | --- |
| 時刻の形式 | イベントや操作の時刻（`at`, `scheduledAt`, `firstAt`, `lastAt`, `startedAt`, `endedAt`）はすべて ISO 8601 の UTC 文字列（例: `2026-12-13T00:00:00.000Z`） |
| サイズの表記 | `KiB` はすべて UTF-8 のバイト数（1 KiB = 1,024 バイト） |
| イベント識別子（`ref`） | 各イベントを識別する ID。履歴 ID、予定時刻、最初の呼び出しの UUID などトリガーごとの値が入る |
| 作成元情報（`AutomationOrigin`） | 自動化が作成したタスクに付く `{ automationId, name, runNumber }`（自動化 ID・作成時の名前・実行番号）。通常のタスクは `null` |
| 自動化の連鎖防止（`includeAutomated`） | タスク系の3トリガーは既定で、自動化が作成したタスクや自動化による操作を対象外にする（`false`）。`true` にすると同じ自動化でタスクを作成できない（[制限と安全の仕組み](#制限と安全の仕組み)） |
| JSON 値（`Json`） | `string`・`number`・`boolean`・`null`・`Json[]`・`{ [key: string]: Json }` のいずれか |

タスクの基本状態（`TaskState`）は次の6種類です。`done` と `stopped` は別の状態なので、`to: "done"` は中止したタスクでは動きません。保留（`held`）は基本状態とは別に管理され、`TaskState` には含まれません。

| 値 | 意味 | 画面での名前 |
| --- | --- | --- |
| `todo` | まだ始まっていない | 未着手 |
| `doing` | 作業中、または別の返事を待っている | 作業中 |
| `waiting` | あなたの確認やレビューを待っている | 確認待ち |
| `error` | 実行が止まっている | エラー |
| `done` | 完了した | 完了 |
| `stopped` | 中止した | 中止 |

画面の一覧での分け方（確認待ち・対応待ち・待機中・完了）は、基本状態だけでなく、動いている AI や質問の有無でも決まるため、基本状態とは1対1に対応しません。たとえば、一覧の「完了」には `done` と `stopped` の両方が入ります。

タスク系の3トリガーでは、`event.task` に共通の形（`EventTask`）が入ります。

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
| `manual` | `boolean` | 自動で起きた通常実行なら `false`、それ以外は `true`（[プレビューとテスト実行](#プレビューとテスト実行)） |
| `scheduledAt` | `string` | この実行が予定されていた時刻 |

### 状態変更（`task.state_changed`）

タスクの基本状態が別の状態へ変わったときに動きます。保留の付け外しだけでは動きません。

絞り込み条件（`where`）:

| 項目 | 型 | 必須 | 既定値 | 内容 |
| --- | --- | --- | --- | --- |
| `from` | `TaskState \| TaskState[]` | 省略可 | すべての状態 | 変更前の状態（単一または重複なしの配列） |
| `to` | `TaskState \| TaskState[]` | 必須 | — | 変更後の状態。`from` から起こり得る遷移が1つも無い指定（例: `to: "todo"`、同じ状態どうし、`from: "stopped", to: "done"`）は保存時に断られる |
| `userRequestedOnly` | `boolean` | 省略可 | `false` | `true` のとき、あなたが直接依頼したタスクだけを対象にする |
| `skills` | `string[]` | 省略可 | 絞り込まない | タスクで使われたスキル名の配列（重複なし）。スキルは AI に手順やツールの使い方を渡す設定。いずれか1つ以上を使ったタスクに一致する。スキルの集計が終わるまで、状態変更の時刻（`event.at`）から最大60秒待つ。60秒たっても使われたスキルを確かめられないときはスキップになる |
| `includeAutomated` | `boolean` | 省略可 | `false` | `true` のとき、自動化が作成したタスクや自動化による状態変更も含める |

`event` の中身（`TaskStateChangedEvent`）:

| フィールド | 型 | 内容 |
| --- | --- | --- |
| `kind` | `"task.state_changed"` | イベントの種類 |
| `ref` | `string` | 状態変更の履歴 ID |
| `at` | `string` | 状態変更が記録された時刻 |
| `manual` | `boolean` | 自動で起きた通常実行なら `false`、それ以外は `true`（[プレビューとテスト実行](#プレビューとテスト実行)） |
| `task` | `EventTask` | 対象タスクの情報 |
| `title` | `string` | 履歴のタイトル（無い場合はタスクのタイトル） |
| `description` | `string` | 履歴の本文（64 KiB で切り詰め） |
| `descriptionTruncated` | `boolean` | `description` が 64 KiB で切り詰められたなら `true` |
| `from` | `TaskState` | 変更前の基本状態 |
| `to` | `TaskState` | 変更後の基本状態 |

### 指示・質問（`task.message`）

あなた・コーディネーター・AI がタスク上でメッセージを送ったときに動きます。通常のコメントや、保留の付け外し・手動での状態変更・タスクの中止だけでは動きません。送信元（`by`）によって選べる種類（`type`）と役割（`role`）が決まります。

| `by` | 対象 | `type` に指定できる値 | `role` に指定できる値 |
| --- | --- | --- | --- |
| `"human"` | あなたと窓口のコーディネーター（人側のやり取り） | `answer`（回答）、`send_back`（差し戻し）、`accept`（受け入れ）、`instruction`（指示） | `user`（あなた）、`coordinator`（コーディネーター） |
| `"ai"` | AI | `report`（報告）、`question`（質問）、`instruction`（指示） | `owner`（責任者）、`member`（メンバー） |

絞り込み条件（`where`）:

| 項目 | 型 | 必須 | 既定値 | 内容 |
| --- | --- | --- | --- | --- |
| `by` | `"human" \| "ai"` | 必須 | — | 送信元 |
| `type` | `HumanMessageType` / `AiMessageType`（単一または配列） | 省略可 | 送信元の全種類 | `by` に対応するメッセージ種別 |
| `role` | `HumanMessageRole` / `AiRole`（単一または配列） | 省略可 | 送信元の全役割 | `by` に対応する送信者の役割 |
| `contains` | `string` | 省略可 | 絞り込まない | `title` または切り詰め前の `description` に含まれる文字列（大文字小文字を区別、500文字まで） |
| `includeAutomated` | `boolean` | 省略可 | `false` | `true` のとき、自動化が作成したタスクに人・コーディネーター・AI が送ったメッセージも対象にする。自動化自身が送った指示やコメントは、`true` でも `false` でも `task.message` のイベントにならない |

`event` の中身（`TaskMessageEvent`）:

| フィールド | 型 | 内容 |
| --- | --- | --- |
| `kind` | `"task.message"` | イベントの種類 |
| `ref` | `string` | メッセージの履歴 ID |
| `at` | `string` | メッセージが記録された時刻 |
| `manual` | `boolean` | 自動で起きた通常実行なら `false`、それ以外は `true`（[プレビューとテスト実行](#プレビューとテスト実行)） |
| `task` | `EventTask` | 対象タスクの情報 |
| `title` | `string` | 履歴のタイトル（無い場合はタスクのタイトル） |
| `description` | `string` | メッセージ本文（回答・依頼・質問と選択肢・報告）。64 KiB で切り詰め |
| `descriptionTruncated` | `boolean` | `description` が 64 KiB で切り詰められたなら `true` |
| `by` | `"human" \| "ai"` | 送信元。`"human"` か `"ai"` で `type` と `role` の型が絞り込まれる |
| `type` | `HumanMessageType` または `AiMessageType` | メッセージの種類 |
| `role` | `HumanMessageRole` または `AiRole` | 送信者の役割 |

### AI の実行（`run.state_changed`）

タスク上の AI の実行（Run）が初回に始まったとき（`running`）、または終わったとき（`succeeded`・`failed`・`stopped`）に動きます（自動引き継ぎの扱いなど発火条件の詳細は[event.run の中身](#eventrun-の中身taskrun)）。

絞り込み条件（`where`）:

| 項目 | 型 | 必須 | 既定値 | 内容 |
| --- | --- | --- | --- | --- |
| `to` | `RunState \| RunState[]` | 必須 | — | 対象の実行状態（`running`・`succeeded`・`failed`・`stopped`） |
| `role` | `AiRole \| AiRole[]` | 省略可 | `owner` と `member` | 対象の役割。`owner`（責任者）または `member`（メンバー） |
| `includeAutomated` | `boolean` | 省略可 | `false` | `true` のとき、自動化が作成したタスク上の実行も含める |

`event` の中身（`RunStateChangedEvent`）:

| フィールド | 型 | 内容 |
| --- | --- | --- |
| `kind` | `"run.state_changed"` | イベントの種類 |
| `ref` | `string` | `"<runId>.<to>"` 形式の識別子（例: `R1.failed`）。`<runId>` は依頼の最初の Run ID |
| `at` | `string` | 状態が変わった時刻 |
| `manual` | `boolean` | 自動で起きた通常実行なら `false`、それ以外は `true`（[プレビューとテスト実行](#プレビューとテスト実行)） |
| `task` | `EventTask` | 対象タスクの情報 |
| `title` | `string` | 開始時（`running`）は依頼のタイトル（無ければ依頼本文の1行目、120文字まで）。終了時は最終回答の1行目（120文字まで、回答が無ければ空文字） |
| `description` | `string` | 開始時は依頼本文。終了時は最終回答の本文（失敗時を含め、回答が無ければ空文字でエラー文自体は入らない）。64 KiB で切り詰め |
| `descriptionTruncated` | `boolean` | `description` が 64 KiB で切り詰められたなら `true` |
| `to` | `RunState` | 変化後の実行状態 |
| `run` | `TaskRun` | このイベントを起こした実行の詳細（[event.run の中身](#eventrun-の中身taskrun)） |

#### `event.run` の中身（`TaskRun`）

タスクへの1回の依頼は通常1回の実行（Run）で終わりますが、利用上限などで設定した別の AI へ自動引き継ぎが起きると、同じ依頼に対して別の実行が作られます。`running` は依頼の最初の開始時だけ発火し、引き継ぎや再開では発火しません。終了側も、次の実行へ引き継がれた失敗や、実行の結果を確かめられず確認が要る状態（`needs_review`）への遷移は対象外です。

`event.run.id` にはその依頼で最初に作られた Run ID が入り、その他のフィールドにはこのイベントを起こした実行（引き継ぎ後を含む）の値が入ります。

| フィールド | 型 | 内容 |
| --- | --- | --- |
| `id` | `string` | 依頼の最初の Run ID（例: `R1`） |
| `role` | `AiRole` | 実行の役割（`owner` または `member`） |
| `agent` | `string` | 使ったエージェント名 |
| `model` | `string \| null` | 選んだモデル名（未指定時は `null`） |
| `effort` | `string \| null` | 選んだ推論の強さ（未指定時は `null`） |
| `reason` | `RunFailureReason \| null` | 失敗理由。実際のイベントでは `to === "failed"` のとき必ず次の表のいずれかが入り、それ以外は `null`。型は `where.to` で絞り込まれないため `RunFailureReason \| null` のまま |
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
| `attachment_save` | 回答の添付ファイルを保存できなかった |

### 外部呼び出し（`signal`）

CLI（`alpacawork automation signal`）または画面で発行した受信 URL（外部から HTTP POST で呼び出す専用 URL）から呼び出されたときに動きます。`where` による絞り込みはありません。

前回の実行中や実行間隔（`limits.cooldownMinutes`）・前回タスクの完了待ち（`limits.waitForPrevious`）ですぐ動かせないあいだに届いた呼び出しは最大7日間まとめて保持され、動かせる状態になったときに1回のまとまり（バッチ）として渡されます。受け付けの上限はワークスペース全体で毎分60件、自動化ごとに毎分12件です。

`event` の中身（`SignalEvent`）:

| フィールド | 型 | 内容 |
| --- | --- | --- |
| `kind` | `"signal"` | イベントの種類 |
| `ref` | `string` | 最初に受け付けた呼び出しの UUID（画面で手動入力したテストデータは `written-<at>`、CLI の `--event-file` は渡した `ref` のまま） |
| `at` | `string` | まとめられたイベントの時刻 |
| `manual` | `boolean` | 自動で起きた通常実行なら `false`、それ以外は `true`（[プレビューとテスト実行](#プレビューとテスト実行)） |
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
| `data` | `Json` | 渡された JSON データ。最大 64 KiB。外部からの受信時は入れ子の深さ最大8、手動入力イベントには深さ制限なし |

## 制限と安全の仕組み

`config.limits`・`config.timezone`・`config.uses` で、実行頻度と使う AI・送信先を宣言します。宣言していない AI や送信先は実行時に断られます。

| 項目 | 型 | 必須 | 既定値 | 内容 |
| --- | --- | --- | --- | --- |
| `timezone` | `string` | 省略可 | サーバーの PC のタイムゾーン | IANA タイムゾーン（例: `Asia/Tokyo`）。cron・`limits.until`・1日の集計に使う |
| `limits.perDay` | `number` | 必須 | — | 1日あたりの通常実行の上限（1〜200） |
| `limits.cooldownMinutes` | `number` | 省略可 | `0` | 通常実行どうしの最小間隔（分、0〜1440） |
| `limits.waitForPrevious` | `boolean` | 省略可 | `true` | `true` のとき、前回の通常実行が依頼したタスクのうち保留中または `todo`・`doing`・`error` のものが残るあいだは次を待つ（保留でない `waiting` や依頼せず作ったタスクは待たない） |
| `limits.until` | `string` | 省略可 | 期限なし | 有効期限の日付（`YYYY-MM-DD`、`timezone` 基準で当日まで有効） |
| `limits.timeoutMinutes` | `number` | 省略可 | `10` | `run` 関数の時間上限（分、1〜60）。`trigger` 関数は60秒固定 |
| `limits.aiCallsPerDay` | `number` | 省略可 | `20` | この自動化の通常実行での `ai.ask` 上限（1日1〜200）。ワークスペース全体では1日200回まで |
| `limits.tasksPerRun` | `number` | 省略可 | `0` | 1回の実行で作れるタスク数の上限（0〜5）。`includeAutomated: true` のときは `0` または省略のみ |
| `uses.ai` | `Record<string, AiConfig>` | 省略可 | なし | 使う AI の定義。`agent` には「設定 → AI」または `config.yaml` のエージェント名（例: `claude`、`codex`、[使う AI](projects.md#使う-ai)）、`model` と `effort` には設定名または `null` を書く |
| `uses.destinations` | `string[]` | 省略可 | なし | 使う送信先名の配列（重複なし）。プロジェクトを指定した自動化で使える。未設定のまま下書き保存でき、有効にする前に設定が必要 |

タスクの依頼にしか使わない AI は、`model` と `effort` を `null` にできます。保存時に使い道を読み取れるのは、第2引数を1つの名前で受け、引数オブジェクトとその中の `ai` 文字列をその場に直接書いた呼び出しだけです。第2引数を分割して受けたときや、引数オブジェクトや `ai` を変数で渡したときは読み取れず、`model` と `effort` の指定を求められます。

```ts
await context.tasks.create({ title: 'Follow up', ai: 'worker', instruction: 'Check the logs.' });
await context.ai.ask({ ai: 'judge', prompt: 'Should we run?' });
```

### 実行時の安全装置

| 仕組み | 内容 |
| --- | --- |
| 同時実行数 | ワークスペース全体で実行とプレビューを合わせて最大4件、同じ自動化は同時に1件まで。開始待ちの上限は60秒 |
| 連続失敗による無効化 | 通常実行の直近3回の結果（成功か失敗で、スキップは数えない）がすべて未解消の失敗のとき自動で無効になり、再有効化すると数え直しになる。`run` 関数の失敗はその後の通常実行が成功すると解消され、`trigger` 関数の失敗はその後の通常実行で `trigger` 関数が正常に終わると解消される（`run: false` のスキップを含む）。何が失敗になるかは[trigger と run の戻り値](#trigger-と-run-の戻り値)を参照 |
| HTTP 送信先の制限 | パブリック IP に解決される HTTPS URL のみ許可し、リダイレクトは追わない。名前解決とリクエストはそれぞれ10秒上限、リトライを含め合計60秒・最大3回実行（`429`・5xx・到達不能時にリトライ）。レスポンス本文は最大 64 KiB（空・超過・通信中断時は `null`）で、認証情報やシークレットは伏せる |

## 操作の詳細とエラー

各操作は第2引数 `context` から呼び出します。`trigger` 関数と `run` 関数のどちらで使えるかは[引数の一覧](#trigger-と-run-の引数)、プレビューとテスト実行での共通の振る舞いは[プレビューとテスト実行](#プレビューとテスト実行)を参照してください。

### 対象範囲

`--under` でプロジェクトを指定した自動化では、タスク操作はそのプロジェクト内が対象です。ワークスペース全体の自動化では、タスク系のイベントならそのタスクのプロジェクトが対象になります。プロジェクトもタスク系のイベントも無い場合、`tasks.get` と `tasks.list` はワークスペース全体を対象とし、`tasks.create` は断られます。

### `context.tasks.get`

対象範囲内のタスク1件と、最新の履歴最大50件および使われたスキルを読みます（例: `await context.tasks.get({ taskId: event.task.id })`）。プレビュー中は、同じプレビューの `context.tasks.create` で作った仮想タスク（プレビューの間だけ仮に作られるタスク、ID は `preview-1`〜`preview-5`）も読めます。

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
| `title` | `string` | 履歴のタイトル（無ければ空文字） |
| `description` | `string` | 履歴の本文（16 KiB で切り詰め） |
| `truncated` | `boolean` | `description` が 16 KiB で切り詰められたなら `true` |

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

`config.uses.ai` に宣言した AI へツールなしで1回問い合わせます。使えるのは、Claude Code を動かすエージェントで、`model` と `effort` の両方が `null` 以外のものです。タイムアウトは30秒で、`prompt` と `data` をまとめて JSON にした大きさが 16 KiB まで渡せます。`schema` の形式に合わない場合は同じ30秒の中で1回だけ再実行し、1日の回数枠は実行ごとに減ります。

```ts
const reply = await context.ai.ask({ ai: 'judge', prompt: 'Should we run?', data: { title: event.task.title }, schema: context.z.object({ ok: context.z.boolean() }) });
```

入力（`AiAskInput`）:

| フィールド | 型 | 必須 | 既定値 | 内容 |
| --- | --- | --- | --- | --- |
| `ai` | `string` | 必須 | — | `config.uses.ai` に宣言した AI 名 |
| `prompt` | `string` | 必須 | — | AI への指示文（4 KiB まで） |
| `data` | `Json` | 省略可 | なし | 参考情報として渡す JSON データ（指示ではなくデータとして扱う） |
| `schema` | `z.ZodType` | 省略可 | なし（プレーンテキスト） | `context.z` で作る応答スキーマ |

戻り値は、`schema` を省けば `string`、渡せばそのスキーマの出力型（`z.output<S>`）です。この操作に固有のエラー条件は次のとおりです。

- `invalid`: `model` または `effort` が `null`、`schema` が JSON Schema に変換できない、`prompt` と `data` の合計が 16 KiB 超、または再実行後も `schema` に不一致
- `temporary`: Claude 以外のエージェントを指定した、または30秒を超過

### `context.destinations.get`

`config.uses.destinations` に宣言した送信先へ HTTP GET を行います。プレビューでも実通信するため、送信先が未設定だと失敗します。リトライ回数や応答の伏せ字は[実行時の安全装置](#実行時の安全装置)に従います。

```ts
const response = await context.destinations.get({ to: 'status', path: '/health' });
```

入力（`DestinationsGetInput`）:

| フィールド | 型 | 必須 | 既定値 | 内容 |
| --- | --- | --- | --- | --- |
| `to` | `string` | 必須 | — | `config.uses.destinations` に宣言した送信先名 |
| `path` | `string` | 省略可 | ベース URL | 送信先 URL の後ろに付ける相対パス。8,192文字まで。`..`・スキーム指定・送信先ベース外への移動や既存クエリとの衝突は不可 |

戻り値（`DestinationsGetOutput`）:

| フィールド | 型 | 内容 |
| --- | --- | --- |
| `status` | `number` | 429 を除く 500 未満の HTTP ステータスコード（4xx も例外にならず返る） |
| `body` | `string \| null` | UTF-8 のレスポンス本文（最大 64 KiB、空・超過・中断時は `null`） |

この操作に固有のエラー条件は次のとおりです。

- `invalid`: `path` の指定が規則に合わない
- `temporary`: 送信先が未設定または設定変更中、リトライ後も失敗、または60秒を超過

### `context.tasks.create`

対象プロジェクトに新しいタスクを作ります（`run` 関数のみ）。既定では作成と同時に AI へ作業を依頼し、`request: false` ならタスクだけ作ります。プレビューでは仮想タスク（`preview-1`〜`preview-5`）の ID を返します。

```ts
const task = await context.tasks.create({ title: 'Investigate failure', ai: 'worker', instruction: 'Check the logs.' });
```

入力（`TasksCreateInput`）:

| フィールド | 型 | 必須 | 既定値 | 内容 |
| --- | --- | --- | --- | --- |
| `title` | `string` | 必須 | — | 作成するタスクのタイトル |
| `instruction` | `string` | `request: false` 以外は必須 | — | AI への作業指示（160 KiB まで、プレビューでも検査される）。依頼するときは空白のみ不可。`data` を付けて実際に依頼するとき（テスト実行・通常実行）は、追記される参照先の文を含めて 160 KiB までで、この上限はプレビューでは検査されない。`request: false` では省略可で使わない |
| `ai` | `string` | `request: false` 以外は必須 | — | `config.uses.ai` に宣言した AI 名（`request: false` では省略可・使わない） |
| `request` | `boolean` | 省略可 | `true` | `true` なら AI を配置して依頼、`false` ならタスクだけ作成 |
| `awaitReview` | `boolean` | 省略可 | `false` | `true` のとき、完了後にあなたの確認待ち（レビュー待ち）にする |
| `urgent` | `boolean` | 省略可 | `false` | 通常実行で依頼を緊急扱いにする（プレビュー・テスト実行・`request: false` では無視） |
| `data` | `Json` | 省略可 | なし | タスクに添付する参考用の JSON データ（64 KiB まで） |

戻り値（`TasksCreateOutput`）は `{ id: string, preview: boolean }` です。この操作に固有のエラー条件は次のとおりです。

- `invalid`: ワークスペース全体の自動化でタスク系のイベントが無い、または `data` を付けて実際に依頼するときに参照先の文を足した指示文が 160 KiB 超（参照先の文を含めた上限の検査はプレビューでは行われない）
- `limit`: 1回の実行の上限（`limits.tasksPerRun`）に達した
- `temporary`: 宣言した AI が使えない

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
| `description` | `string` | 必須 | コメント本文（16 KiB まで） |

戻り値（`TasksCommentOutput`）は `{ at: string, preview: boolean }` です。対象外のタスク ID や別プロジェクトのタスクを指定すると `forbidden` を投げます。

### `context.destinations.send`

`config.uses.destinations` に宣言した送信先へ JSON データを送ります（`run` 関数のみ、使い方は[最小の例](#最小の例)）。`alpacawork automation destination set --signing-key` で署名キーを登録した送信先には、改ざん防止の [Standard Webhooks](https://www.standardwebhooks.com/) 署名ヘッダー（`webhook-id`・`webhook-timestamp`・`webhook-signature`）を自動で付けます。429 を除く 4xx 応答は例外にならず `status` に返るため、成功かどうかは `status` で確認してください。429 はリトライされ、使い切ると `temporary` になります。プレビューでは通信せず、送信先が未設定でも予定だけを記録します。

入力（`DestinationsSendInput`）:

| フィールド | 型 | 必須 | 既定値 | 内容 |
| --- | --- | --- | --- | --- |
| `to` | `string` | 必須 | — | `config.uses.destinations` に宣言した送信先名 |
| `path` | `string` | 省略可 | ベース URL | 送信先 URL の後ろに付ける相対パス（8,192文字まで、規則は `destinations.get` と同じ） |
| `method` | `"POST" \| "PUT" \| "PATCH"` | 省略可 | `"POST"` | 使う HTTP メソッド |
| `body` | `Json` | 省略可 | 空本文 | 送る JSON データ（64 KiB まで） |

戻り値（`DestinationsSendOutput`、`preview` の値で `status` と `body` の型が決まります）:

| フィールド | 送信時（`preview: false`） | プレビュー時（`preview: true`） | 内容 |
| --- | --- | --- | --- |
| `preview` | `false` | `true` | 実際に送ったか、プレビューで予定記録したか |
| `status` | `number` | `null` | 送信時は429を除く500未満の HTTP ステータスコード（4xx もここに返る） |
| `body` | `string \| null` | `null` | 送信時は UTF-8 のレスポンス本文（最大 64 KiB、空・超過・中断時は `null`） |

この操作に固有のエラー条件は次のとおりです。

- `invalid`: `path` の指定が規則に合わない（プレビューでも起きる）
- `temporary`: 実送信時に送信先が未設定または設定変更中、リトライ後も失敗、または60秒を超過
- `unknown_result`: 送信結果を確認できなかった

### `context.automation.disable`

この自動化を無効化し、現在の実行を止めます（`run` 関数のみ）。`await context.automation.disable()` のように引数なしで呼び出し、戻り値（`AutomationDisableOutput`）は `{ preview: boolean }` です。

### エラー（`AlpacaworkError`）

操作が失敗したときは、`code`（`AutomationErrorCode`）と、失敗した操作の名前（例: `tasks.create`）が入った `operation`（`AutomationOperation`）を持つ `AlpacaworkError` が投げられます。停止指示や制限時間超過で中断したときは、`AlpacaworkError` ではなく `AbortError` が返る場合があります。

| `code` | 意味 |
| --- | --- |
| `limit` | 1日の AI 呼び出し上限や1回のタスク作成上限に達した。捕捉しなかった場合、`trigger` 関数ではスキップ、`run` 関数では停止になり、失敗回数に数えない |
| `forbidden` | 許可されていない操作、未宣言の AI・送信先、対象外のタスク参照、または停止指示後の呼び出し |
| `invalid` | 引数が型・サイズ制限・操作ごとの規則に合わない、またはスキーマ検証に通らない |
| `temporary` | AI や送信先が使えない、タイムアウト・リトライ後も失敗、一時的な障害など |
| `unknown_result` | 外部送信の結果を確認できなかった（相手側に届いている可能性があるため再送前に確認が必要） |
