# 自動化

自動化は、指定した条件で動作する小さなプログラムです。タスクが完了したら Slack に通知する、毎朝まとめを報告する、といった処理に使います。

画面の入力欄で依頼するとコーディネーターが下書きを作成します。自分で書いて CLI から登録することもできます。このページでは、プログラムの構造と、作成から有効化・履歴確認までの手順を説明します。

詳しい仕様と外部連携の方法は、次の各ページにあります。

- [トリガーと event](triggers.md) — `where` 条件と `event` の仕様
- [context の操作](context.md) — `context` で利用できる操作、入力・戻り値・エラー仕様
- [外部からの実行](external-calls.md) — 連携方法の一覧、CLI・MCP からの実行、リモート接続手順、実行履歴の取得
- [受信 Webhook（HTTP 受信 URL）](incoming-webhook.md) — 受信 URL の作成・送信、受付結果、重複防止と HTTP ステータス
- [送信 Webhook（外部への送信）](outgoing-webhook.md) — 送信先の条件、署名鍵の登録、送信例と署名検証

## トリガーの種類

自動化を実行するきっかけを「トリガー」と呼びます。トリガーは次の5種類です。

| トリガー | 実行のきっかけ | 利用例 |
| --- | --- | --- |
| [定期実行](triggers.md#定期実行schedule) | 指定した時刻になったとき | 毎朝、確認待ちのタスクをまとめる |
| [状態変更](triggers.md#状態変更taskstate_changed) | タスクの状態が変わったとき | 完了したら Slack に通知する |
| [指示・質問](triggers.md#指示質問taskmessage) | タスクに指示や質問が届いたとき | 質問が来たら外部へ通知する |
| [AI の実行](triggers.md#ai-の実行runstate_changed) | AI の実行が開始または終了したとき | 実行が失敗したらコメントを残す |
| [外部呼び出し](triggers.md#外部呼び出しsignal) | CLI・HTTP（受信 URL）・MCP から呼ばれたとき（[呼び出し方法](external-calls.md)） | CI の失敗から調査タスクを作成する |

## プログラムの構造

責任者の AI の実行が失敗したときに、そのタスクへコメントを記録する自動化の例です。

```ts
import type { Config, RunHandler, TriggerHandler } from 'alpacawork';

export const config = {
  on: { event: 'run.state_changed', where: { to: 'failed', role: 'owner' } },
  limits: { perDay: 10 },
} satisfies Config;

/** Record a comment on the task when the owner AI run fails. */
export const run: RunHandler<typeof config> = async (event, context) => {
  await context.tasks.comment({
    taskId: event.task.id,
    title: 'AI run failed',
    description: `Run ${event.run.id} failed.`,
  });
  return { summary: 'Recorded the failed run.' };
};
```

プログラムは `main.ts` に書き、次の3つを `export` します。

| 名前 | 必須 | 役割 |
| --- | --- | --- |
| `config` | 必須 | トリガー・上限・利用対象をリテラルで定義する |
| `trigger` | 任意 | 発生したイベントを判定し、`run` へ進むかを決める関数 |
| `run` | 必須 | 自動化の本処理を行う関数 |

`config.on.event` で選ぶきっかけの種類が「トリガー」、追加の条件で絞り込む関数が `trigger` です。`trigger` と `run` の直前には JSDoc の要約（1〜80字、日本語も可）が必要です。この要約は「概要」タブに表示されます。

`trigger` と `run` は、いずれも `(event, context)` を受け取ります。

- `event` は発生したイベントの内容です。項目はトリガーごとに決まっています。
- `context` はタスクの参照・作成、自動化のフォルダの読み書き、登録済みの外部 HTTPS URL（送信先）への送信などを行う操作オブジェクトです。

`run` に `RunHandler<typeof config>` を指定すると、`event` がそのトリガーの型に絞り込まれます。`trigger` には `TriggerHandler<typeof config>` を指定します。

### trigger による絞り込み

`config.on.where` で表現できない条件は `trigger` で判定します。`trigger` 内では読み込み操作、`ai.ask`、自動化のフォルダの読み書き（[`folder.*`](context.md#自動化のフォルダfolder)）が使え、60秒で打ち切られます。`trigger` で書き込みができるのは、この自動化のフォルダだけです。

[プログラムの構造](#プログラムの構造) の例に追加し、時間切れ（`timeout`）の場合のみ `run` へ進む例です。`event.run` の項目は [AI の実行](triggers.md#ai-の実行runstate_changed) にあります。

```ts
/** Continue only when the failure reason is a timeout. */
export const trigger: TriggerHandler<typeof config> = event => {
  const timedOut = event.run.reason === 'timeout';
  return { run: timedOut, reason: timedOut ? 'Timed out.' : 'Other failure.' };
};
```

`trigger` の戻り値です。

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `run` | `boolean` | 必須 | `run` を実行するか |
| `reason` | `string` | 必須 | 履歴に表示する1行の理由（300字まで） |
| `data` | [`Json`](#json) | `null` | `run` へ渡す JSON 値 |

`data` は `run` 内で `context.triggerData` として参照できます。

#### Json

`Json` は、文字列・数値・真偽値・`null`・配列・オブジェクトを表す型です。

### run の戻り値

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `summary` | `string` | 必須 | 履歴に表示する1行の要約（300字まで） |
| `report` | `string` | なし | 詳細な報告 |
| `notify` | `boolean` | `false` | 終了時に通知するか（テスト時は対象外） |

### config の項目

| 項目 | 必須 | 説明 |
| --- | --- | --- |
| `on` | 必須 | トリガーと絞り込み条件 |
| `limits` | 必須 | 回数・間隔・時間の上限 |
| `uses` | 任意 | 使う AI と送信先の名前 |
| `timezone` | 任意 | 時刻と「1日」の区切りに使うタイムゾーン |

`on` の仕様は [トリガーと event](triggers.md) にあります。`timezone` を省略すると、alpacawork を動かしている PC のタイムゾーンが使われます。

`limits` の項目です。

| 項目 | 既定値 | 説明 |
| --- | --- | --- |
| `perDay` | 必須 | 1日の実行回数の上限（1〜200） |
| `cooldownMinutes` | `0` | 次の実行まで空ける間隔（分） |
| `waitForPrevious` | `true` | 前の回が依頼したタスクが未着手・作業中・エラー・保留の間、次の回の実行を見合わせるか |
| `until` | 期限なし | この日まで実行する（`YYYY-MM-DD`） |
| `timeoutMinutes` | `10` | `run` の実行時間の上限（1〜60分） |
| `aiCallsPerDay` | `20` | 1日に `ai.ask` を呼べる回数 |
| `tasksPerDay` | 上限なし | 1日にプロジェクトごとに作成できるタスク数（0〜20） |
| `tasksPerRun` | `0` | 1回に作成できるタスク数（0〜5） |

`tasksPerDay` は、`config.timezone` の1日ごとに本番で確定した作成記録で数えます。プレビューとテスト実行は数えず、作成したタスクを後から移動・削除しても数は減りません。

`waitForPrevious` が `true` の場合、前の回が依頼したタスクが未着手・作業中・エラーなどの間は、次の回は実行されません。この待機中および `cooldownMinutes` の間隔中に発生したイベントはスキップされます。ただし外部呼び出しは、待機中に受け付けた分を、実行可能になった時点で1回にまとめます。1日の上限に達している場合は、外部呼び出しもスキップされます。

`uses` の項目です。

| 項目 | 説明 |
| --- | --- |
| `ai` | 名前と、その名前で使う AI の設定 |
| `destinations` | 使う送信先の名前の一覧 |

`ai.ask` と `tasks.create` では、`uses.ai` に定義した名前で AI を指定します。

```ts
uses: {
  ai: { investigator: { agent: 'claude', model: 'sonnet', effort: 'high' } },
  destinations: ['slack'],
},
```

## 作成から有効化までの手順

1. 入力欄で、作成したい自動化を言葉で依頼します。たとえば「タスクが完了したら Slack に送って」と送信すると、下書きが「自動化」の一覧に表示されます。
2. 自動化を開き、「コード」タブでプログラムを確認します。「概要」タブには、保存時にコードの危険性や説明とのずれを自動で検査する「AI レビュー」が表示されます。
3. 送信先を使う自動化では、「概要」タブの「設定する」から URL と認証ヘッダーを登録します。送信先はプロジェクトごとに共有されます。Slack は Incoming Webhook の URL を登録し、本文は `{ text: ... }` で送信します。
4. 「テスト実行」ボタンを押します。すぐには実行されず、定期実行はプレビューが表示され、定期実行以外は対象イベントを選ぶとプレビューが表示されます。
5. 「条件」と「実行予定の処理」を確認します。プレビューで `context` の操作を呼び出しても、実際のタスク作成・コメント記録・自動化のフォルダへの書き込み・送信は行われません。
6. 「実行する」を押すと、テストとして1回だけ実際に実行されます。送信処理やフォルダへの書き込みまで進むと、送信先への送信やフォルダへの保存を実際に行います。結果は「履歴」タブに「テスト」として記録されます。
7. 結果に問題がなければ「有効にする」を押します。

修正したい場合は、入力欄からコーディネーターに依頼します。保存した内容が、次に有効にするときに使う版になります。有効な版がある場合は、有効にし直すまでその版で動作します。

過去7日に該当するイベントがない場合、定期実行以外は「JSON を手動入力してテスト」で試せます。外部呼び出しでは呼び出し本文を書き、タスクのイベントでは画面に表示される JSON の項目を書き換えます。タスクの ID は実在するものを指定します。自動化がプロジェクトに属する場合は、そのプロジェクトのタスクを指定します。

### プレビューとテストの違い

「テスト実行」ボタンを押した直後はプレビュー、「実行する」を押すとテストとして1回実行されます。表は、プログラムが各操作を呼び出した場合の違いです。

| | プレビュー | テスト（「実行する」の後） |
| --- | --- | --- |
| `context` による実際のタスク作成・コメント記録・送信 | 行わない | 行う |
| `folder.put`・`folder.edit` によるフォルダへの書き込み | 一時的に反映（終了時に破棄） | 実際に書き込む |
| `ai.ask`・`destinations.get` | 実行する | 実行する |
| `context.preview` | `true` | `false` |
| 1日の上限（`perDay`・`tasksPerDay`） | 数えない | 数えない |

- プレビューでは、`context` のタスク作成・コメント・送信・フォルダ書き込みは実際の状態を変えず、戻り値の `preview` が `true` になります（フォルダへの変更はプレビュー終了時に破棄されます）。
- テスト実行は、プレビューで `run` へ進んだイベントだけ実行できます。`trigger` でフォルダに書いて見送るイベントは、プレビューで動作を確認します。
- プレビューで自動化のフォルダを読んだ場合（`ai.ask({ folder: true })` による読み取りを含む）、テスト実行の受付時と実行開始前に、フォルダの内容がプレビュー時から変わっていないか照合します。その間に別の実行や人の編集で変わっていた場合はテスト実行を開始しないため、プレビューをやり直します。
- `ai.ask` はプレビューでも費用が発生し、プレビュー用の1日上限があります。
- プログラムが `fetch` や Node.js の標準機能などで直接行う通信や書き込みは、その処理まで進めばプレビューでも実際に実行されます。画面では、こうしたコードを検出するとプレビューを行わず、CLI でのプレビューを案内します。

### CLI での作成と有効化

自分で書いたプログラムは、CLI から保存して有効化できます。`try`・`enable`・送信先の登録は人が端末から実行します。AI の担当からは実行できません。コマンドの出力は JSON です。`automation.id` のような表記は、出力内のフィールドを指します。

1. 型定義（`alpacawork.d.ts`・`alpacawork-zod.d.ts`）と `examples/` を書き出します。`examples/` の例を参考に、型定義と同じフォルダに `main.ts` を作成します。エディタで補完と型検査が利用できます。
   ```sh
   alpacawork automation types --dir ./my-automation
   ```
2. 下書きとして保存し、出力の `automation.id`（例 `A1`）を控えます。プロジェクト ID は `alpacawork task list --kind project` で調べます。
   ```sh
   alpacawork automation new --under P1 --name "通知" --dir ./my-automation
   ```
3. 送信先を使う場合は、手順2と同じプロジェクトに、alpacawork サーバーから接続できる公開 IP の HTTPS URL を登録します。認証ヘッダーが必要な場合は `--header` で指定します。
   ```sh
   alpacawork automation destination set --under P1 --name slack \
     --url https://hooks.example.com/... --header "Authorization: Bearer ..."
   ```
4. 定期実行以外は、まず `--event` なしで候補のイベント ID（`ref`）を確認します。過去7日のうち、条件に合うイベントが候補として返ります。ここではプログラムは実行されません。
   ```sh
   alpacawork automation preview --automation A1
   ```
   候補がない場合は、`event` の JSON をファイルに書き、手順5で `--event <ref>` の代わりに `--event-file <ファイル>` を渡します。形式は、[トリガーと event](triggers.md) の各トリガー節にある「event の例」と同じです。タスクの ID は実在するものを指定します。自動化がプロジェクトに属する場合は、そのプロジェクトのタスクを指定します。
5. 候補の `ref` を選んでプレビューを実行し、このプレビュー結果を指す値（`preview.hash`）を控えます。`--run` を付けると `run` までプレビューします。`--run` を省略すると `run` は呼ばれません。`trigger` が `run: false` を返した場合は、`--run` を付けても `run` へ進みません。定期実行では `--event` なしで次の予定が使われます。
   ```sh
   alpacawork automation preview --automation A1 --run --event <ref>
   ```
6. 手順5で成功したプレビューの `preview.hash` を渡し、テストとして1回だけ実際に実行します。画面の「実行する」と同じ動作です。
   ```sh
   alpacawork automation try --automation A1 --preview-hash <値>
   ```
7. 有効化に渡す `automation.hash` と、`automation.latest.review.state` の AI レビュー状態を確認します。
   ```sh
   alpacawork automation get --automation A1
   ```
   状態が `running` の間は有効化できません。`ok` ならそのまま `automation.hash` を渡して有効化します。`fix`（指摘あり）または `unavailable`（レビュー不可）の場合は、同じ出力の `automation.latest.review` で内容を確認したうえで `--acknowledge-review` を付けます。取得した `automation.hash` が現在の値と一致しない場合は有効化できません。
   ```sh
   alpacawork automation enable --automation A1 --expected-hash <値>
   ```

- `main.ts` を修正した場合は、次のコマンドで保存し直し、手順4からやり直します。定期実行は手順5へ進みます。`--expected-hash` には、`automation get` で取得した `automation.hash` を渡します。
  ```sh
  alpacawork automation save --automation A1 --expected-hash <値> --dir ./my-automation
  ```
- `new` の `--under` を省略すると、どのプロジェクトにも属さない自動化になります。送信先は使えません。

## 実行履歴の確認

実行結果は、自動化の「履歴」タブに一覧表示されます。

| 結果 | 意味 |
| --- | --- |
| 完了 | `run` が最後まで成功した |
| スキップ | `trigger` が `run: false` を返した、または上限・間隔・前の回のタスク待機に該当した |
| 中止 | 手動で中止した、または実行中に上限へ達した |
| 失敗 | プログラムや操作がエラーで終了した、または時間切れになった |

無効な状態から有効にした後の実行のうち、テスト・スキップ・中止を除いた直近3回がすべて未解消の失敗なら、自動で無効になります。同じプロジェクトで後の回が成功するか、`trigger` の正常な判定を経てスキップされると、そのプロジェクトでの `trigger` の失敗が解消されます。履歴で原因を確認して修正してから、有効にし直します。`trigger` でフォルダへの書き込みが確定したスキップは、ほかのスキップとまとめられずに1件ずつ履歴に残ります。

## 組み込みの自動化

ワークスペース全体を対象とする組み込みの自動化として、「指示から使い回せる決まりを拾う」が用意されています。タスクに人の指示が届くたび（`task.message` の `by: 'human'`・`type: 'instruction'`）、繰り返し使えるチェック項目やスニペットの候補をプロジェクトごとのフォルダに記録し、登録基準に達したときだけ登録タスクを作成します。

### 処理の流れと上限

- `limits`: `perDay: 40`、`aiCallsPerDay: 80`、`tasksPerRun: 1`、`tasksPerDay: 3`、`timeoutMinutes: 10`、`waitForPrevious: false`
- `trigger` で30文字未満や短い番号選択だけの指示を見送ったあと、ツールなしの `ai.ask` で候補の有無を判定します。候補があれば `ai.ask({ folder: true })` でプロジェクトの `automations/<自動化の ID>/memory.md` を読み書きします。
- プログラムが `memory.md` を読み、書式に合う項目から登録基準を満たすものを数えます。書式に合わない項目は数えず、件数を履歴の理由と要約に添えます。
- 基準を満たす項目がないとき、この自動化が作成した登録タスクが未着手・作業中・エラー（保留中を含む）のとき、または当日の登録タスク作成数が3件に達しているときは、`trigger` で見送ります。記憶への追記は、見送る回でも先に完了しています。
- 基準を満たす項目があれば `run` へ進み、登録中のタスクがないことを再確認して登録タスクを1件作成します。

### 登録条件

プログラムが `memory.md` の記載から計算します。対象は状態が `基準待ち` の項目です。同じイベントの `ref` は重複して数えず、別々のタスクかは `出た所` のタスク ID で数えます。

| 種類 | 登録条件 |
| --- | --- |
| `check` | `明示: はい`（今後も守るよう明示された決まり）、または別々のタスク2件以上 |
| `snippet` | 別々のタスク3件以上 |

### 記憶の書式と整理

記憶はプロジェクトの `automations/<自動化の ID>/memory.md` に次の書式で保存されます。

```markdown
# 指示から拾った決まりの候補

## check-pr-template
- 種類: check
- 状態: 基準待ち
- 明示: いいえ
- 出た所: T12 L2a1b3c4d-..., T15 L9f8e7d6c-...
- 最後に出た日時: 2026-12-14T03:10:00.000Z
- 内容: PR の本文はテンプレートの欄を埋める
- 引用: 「PR の本文はテンプレートの欄を埋めてください」
```

- 見出し ID は英小文字・数字・ハイフンです。ID が重複する項目は書式不正として扱われます。
- 各欄は1行です。`種類` は `check`・`snippet`、`状態` は `基準待ち`・`登録済み`・`見送り`、`明示` は `はい`・`いいえ` のいずれかです。
- `出た所` には `<タスク ID> <event.ref>` をカンマ区切りで並べます。`最後に出た日時` は ISO 8601（UTC）で、既存の値より新しいときだけ更新します。
- AI は基準時刻（`event.at`）をもとに、`最後に出た日時` が `登録済み`・`見送り` は30日、`基準待ち` は60日を過ぎた項目を削除します。ファイルが 48 KiB を超えた場合は、`最後に出た日時` が古い `基準待ち` の項目から削除します。

### 登録担当による書き戻し

登録タスクの担当 AI は、依頼に記載されたプロジェクトの `automations/<自動化の ID>/memory.md` を `task file get` で読み、指定された項目 ID を確認します。既存のチェック項目やスニペットを確認したうえで必要なものを登録し、登録済み・新規登録の項目は `登録済み`、登録しない項目は `見送り` に変更します。保存時は最新のファイルを読み直し、項目の状態の変更だけを `task file put --expected-digest` で書き戻します。ダイジェストが一致しない場合は読み直して変更を当て直します。
