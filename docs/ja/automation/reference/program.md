# プログラムの書式

自動化プログラム（`main.ts`）の構造、ファイル構成の上限、`config`・`condition`・`run` の仕様、実行モードごとの挙動のリファレンスです。

## ファイル構成と制約

自動化のコードは 1 つのフォルダにまとめて保存します。

| 項目 | 仕様・上限 |
| --- | --- |
| エントリファイル | `main.ts`（必須） |
| 許可される拡張子 | `.ts`・`.mts`・`.js`・`.mjs`・`.json` |
| ファイル数上限 | 20 ファイルまで（`automation types` が書き出す `.d.ts` と未編集の `examples/` は登録時に除外され数えない） |
| 1 ファイルのサイズ上限 | 64 KiB（65,536 バイト）まで |
| 合計サイズ上限 | 256 KiB（262,144 バイト）まで |
| TypeScript の構文 | Node.js の型除去（`stripTypeScriptTypes`）でそのまま実行できる構文のみ（`enum`・`namespace`・parameter properties などは不可） |
| 許可される `import` | `import type ... from 'alpacawork'`、Node.js 標準モジュール（`node:*`）、同じバンドル内の相対パス（拡張子必須） |

外部 npm パッケージの `import` はできません。`@alpacakit/alpacawork-sdk` も自動化の中では `import` せず、第 2 引数（`aw`）を使います。

## エクスポートする要素

`main.ts` から次の 2 つまたは 3 つを `export` します。

| 名前 | 必須 | 役割 |
| --- | --- | --- |
| `config` | 必須 | トリガー・上限・利用対象をリテラルで定義する |
| `condition` | 任意 | 発生したイベントを判定し、`run` へ進むかを決める関数 |
| `run` | 必須 | 自動化の本処理を行う関数 |

- `config` は静的に解析されるため、外部変数の参照や関数呼び出しではなくリテラルで書きます。
- `condition` と `run` の直前には JSDoc コメント（`/** ... */`）が必須です。1 行目の要約は 1〜80 文字（日本語可）で、画面の「設定」タブに表示されます。JSDoc 内で使えるタグは `@param`、`@returns`（1 つまで）、`@throws` のみです。
- `ConditionHandler<typeof config>` と `RunHandler<typeof config>` を付けると、第 1 引数 `event` が `config.on` に合わせた型に絞り込まれます。

```ts
import type { ConditionHandler, Config, RunHandler } from 'alpacawork';

export const config = {
  on: { event: 'run', where: { action: 'failed', role: 'owner' } },
  limits: { perDay: 10 },
} satisfies Config;

/** Continue only when the failure reason is a timeout. */
export const condition: ConditionHandler<typeof config> = event => {
  const timedOut = event.run.reason === 'timeout';
  return { run: timedOut, reason: timedOut ? 'Timed out.' : 'Other failure.' };
};

/** Record a comment on the task when the owner AI run timed out. */
export const run: RunHandler<typeof config> = async (event, aw) => {
  await aw.tasks.comment({
    taskId: event.task.id,
    title: 'AI run timed out',
    description: `Run ${event.run.id} timed out.`,
  });
  return { summary: 'Recorded the timed-out run.' };
};
```

## `config` の項目

| 項目 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `on` | オブジェクト \| 配列 | 必須 | トリガーの種類と絞り込み条件。タスクのトリガーは配列で複数書ける（[トリガーと event](triggers.md)） |
| `limits` | オブジェクト | 必須 | 回数・間隔・時間の上限 |
| `uses` | オブジェクト | 任意 | 使う AI・コーディネーター・送信先の宣言 |
| `timezone` | `string` | 任意 | 時刻と「1 日」の区切りに使う IANA タイムゾーン名（最大 128 文字、例 `'Asia/Tokyo'`）。省略すると設定画面の「タイムゾーン」に従い、設定を変えれば保存し直さなくても次の実行から変わる |

### `config.limits`

| 項目 | 型 | 必須 | 既定値 | 範囲・仕様 |
| --- | --- | --- | --- | --- |
| `perDay` | `number` | 必須 | — | 1 日の実行回数上限（整数 `1`〜`200`。`before` では `5000` まで）。`agent.run`・`coordinator.run` を使う場合は `aiCallsPerDay` もあわせて調整する |
| `cooldownMinutes` | `number` | 任意 | `0` | 次の実行まで空ける間隔（整数 `0`〜`1440` 分） |
| `waitForPrevious` | `boolean` | 任意 | `true` | タスクを依頼した最後の回のタスク（`tasks.createAndRequest`・`tasks.request`、`coordinator.run` で依頼したタスクを含む）が残っている間、次の回をスキップするか。`false` なら待たずに動かす。残っているとは、`todo`・`doing`・`error`・保留のほか、完了の報告の後に責任者がまだ動いている間も含む。確認待ちは含まない |
| `until` | `string` | 任意 | 期限なし | この日まで実行する（`YYYY-MM-DD`） |
| `timeoutMinutes` | `number` | 任意 | `10` | `run` と、返した後も続く処理を合わせた時間の上限（整数 `1`〜`60` 分） |
| `valueWithinSeconds` | `number` | 任意 | `30` | `before` だけ。値を返すまでの時間の上限（整数 `1`〜`300` 秒、枠や AI の空き待ちを含む）。AI の報告・質問・コメントは、長く書いても[合計 60 秒](triggers.md#うまく返らなかったとき)まで。過ぎるとこの自動化を飛ばして渡す |
| `aiCallsPerDay` | `number` | 任意 | `20` | 1 日に `agent.run` と `coordinator.run` を呼べる合計回数（整数 `1`〜`200`） |
| `tasksPerRun` | `number` | 任意 | `0` | 1 回に作成・依頼できるタスク数（整数 `0`〜`5`）。新規作成して依頼しても既存タスクへ依頼しても 1 件。`coordinator.run` の分も含む |

- [`before`](triggers.md#渡る前の値before) では `cooldownMinutes` と `waitForPrevious` を書けません。値を変えたり変えなかったりしないよう、毎回動かすためです。
- `where.includeAutomated: true` を指定する場合、`tasksPerRun` は `0` のみ許可されます（無限ループ防止）。`comment` のトリガーに書いた場合は、`tasks.comment` も使えません。
- 既存タスクへ `tasks.request` で依頼するだけの自動化や、`coordinator.run` でタスクを作らせる自動化でも `tasksPerRun` に `1` 以上が必要です。
- 前の仕事と無関係に毎回処理する自動化や、コード自身で既存タスクの状態を確認して分岐する自動化では `waitForPrevious: false` を指定します。
- 前の回のタスクが残っている間や `cooldownMinutes` の間隔中に起きたイベントはスキップされます。外部呼び出し（`signal`）は待機中に受け付けた分をまとめ、実行可能になった時点で 1 回として実行します（待機中の `signal` は 7 日で期限切れになり、有効な版の切り替え時にもスキップされます）。`perDay` の上限に達したときや `until` を過ぎたときは `signal` もスキップされます。

AI 呼び出し（`agent.run`・`coordinator.run`）には、自動化ごとの `aiCallsPerDay` に加えて次の日次上限があります。

| 枠 | 上限 | 集計の区切り | 対象モード |
| --- | --- | --- | --- |
| 自動化ごと（`aiCallsPerDay`） | 既定 20・最大 200 | `config.timezone` | 本番（`live`）のみ |
| プレビュー（プロジェクトごと） | 50 | 設定の「タイムゾーン」 | プレビューのみ（全プロジェクト向けはプロジェクトなし単位で集計） |
| ワークスペース全体 | 200 | 設定の「タイムゾーン」 | 本番（`live`）とプレビューの合算 |

テスト（`trial`）はこれらの日次 AI 呼び出し上限の判定対象外です。

### `config.uses`

各項目はいずれも省略できます。

| 項目 | 型 | 省略時 | 説明 |
| --- | --- | --- | --- |
| `ai` | `Record<string, { agent: string; model: string \| null; effort: string \| null }>` | なし | 自動化内で使う AI の名前（最大 128 文字）と設定。設定画面で有効なエージェントを指定する。既定を使う `model`・`effort` は省略せず `null` を書く |
| `coordinator` | `boolean` | `false` | `true` にすると `coordinator.getContext` と `coordinator.run` を使える（有効化前の確認に表示される） |
| `destinations` | `string[]` | なし | 使う送信先の名前一覧（重複不可、プロジェクトに属する自動化のみ） |

```ts
uses: {
  coordinator: true,
  ai: {
    reader: { agent: 'claude', model: 'haiku', effort: 'low' },
    worker: { agent: 'claude', model: null, effort: null },
  },
  destinations: ['slack'],
},
```

## `condition` の引数と戻り値

`config.on.where` で表現できない条件を判定する関数です。同期関数・`async` 関数のどちらも書けます。

- 引数: `event`（[トリガーと event](triggers.md) の `EventFor<typeof config>`）、`aw`（[context の操作](context.md) の `ConditionContext<typeof config>`）
- 実行時間上限: 60 秒固定（`agent.run` の AI 実行枠の空き待ち時間は数えません）
- 使える操作: 読み込み操作・`agent.run`・記憶フォルダ（`folder.*`）のみ。各操作の可否は [操作一覧](context.md#操作一覧) にあります。

| 戻り値の項目 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `run` | `boolean` | 必須 | `true` なら `run` へ進む、`false` ならスキップ |
| `reason` | `string` | 必須 | 履歴に表示する 1 行の理由（1〜300 文字） |
| `data` | [`Json`](#json) | 任意 | `run` へ渡す値（UTF-8 で 16 KiB・入れ子 64 段まで）。`run` では `aw.conditionData` に入る（省略時は `null`） |

戻り値がこの形に合わない場合（必須項目の欠落・改行や文字数超過・サイズ超過など）は `invalid` エラーで失敗します。

## `run` の引数と戻り値

自動化の本処理を行う関数です。同期関数・`async` 関数のどちらも書けます。

- 引数: `event`（[トリガーと event](triggers.md) の `EventFor<typeof config>`）、`aw`（[context の操作](context.md) の `RunContext<typeof config>`）
- 実行時間上限: `config.limits.timeoutMinutes`（既定 10 分、最大 60 分）
- 使える操作: すべての操作（[context の操作](context.md)）

返した値の行き先は、`config.on` の書き方で決まります。[`before`](triggers.md#渡る前の値before) では、返した値が元の値の代わりに相手へ渡ります。`event` では、次のように「実行結果」に残ります。

| 返すもの | 「実行結果」 |
| --- | --- |
| 何も返さない | 完了とだけ残る |
| 1 行の文字列 | その文が要約になる |
| 2 行以上の文字列 | 1 行目が要約、全文が詳細な報告（`report`）になる |
| オブジェクト | 下の表の項目 |

文字列は、上限（要約 300 文字、報告 16 KiB）を超えると末尾を切り、`…` を付けます。

| 戻り値の項目 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `summary` | `string` | 必須 | 履歴に表示する 1 行の要約（1〜300 文字） |
| `report` | `string` | 任意 | 詳細な報告（Markdown、UTF-8 で 16 KiB まで）。タスク一覧の「自動化」タブで自動化が未読になる |
| `notify` | `boolean` | 任意 | `true` で急ぎの結果として扱い、「自動化」タブで未読にしてプッシュ通知も送る（既定 `false`、テスト時は対象外） |

オブジェクトがこの形に合わない場合（`summary` の改行・300 文字超過、`report` の 16 KiB 超過など）は `invalid` エラーで失敗します。

### 返した後も続く処理

`run` が値を返すと、その時点で結果が決まります。`await` していない処理は、その後も裏で続きます。

```ts
export const config = {
  on: { before: 'report', where: { action: 'done' } },
  limits: { perDay: 100, aiCallsPerDay: 100 },
} satisfies Config;

/** 完了の報告はすぐ通し、裏で用語の候補を記憶フォルダに残します。 */
export const run: RunHandler<typeof config> = (event, aw) => {
  const collectTerms = async () => {
    const { reply } = await aw.agent.run({ prompt: `次の報告から用語を抜き出してください。\n\n${event.value.description}` });
    await aw.folder.put({ path: `terms/${event.ref}.md`, content: reply, expectedDigest: null });
  };
  void collectTerms(); // 待たない
  return event.value;
};
```

- 残りの処理が無くなると終わります。`run` の始まりから `limits.timeoutMinutes` を過ぎると打ち切ります。
- 裏の処理が失敗しても、返した結果や渡した値は変わりません。失敗は「実行結果」に残り、連続失敗には数えません。
- 裏の処理は、次の回やほかの自動化を待たせません。同時に続けられるのは全体で 8 つまでで、超えた分は打ち切ります。
- alpacawork を止めると途切れます。途切れては困る仕事は `aw.tasks.createAndRequest` でタスクにします。

### 結果の届き方

本番の実行が終わると、戻り値に応じて次のように届きます。テストの結果は「実行結果」タブだけに残ります。

| 実行が残したもの | 「自動化」タブ | プッシュ通知 |
| --- | --- | --- |
| 何も返さない・`summary` だけ | 未読にならない（「実行結果」タブに残る） | 送らない |
| `report` | 未読になる | 送らない |
| `notify: true` | 未読になる | 離席中に送る |
| あなたの確認が要るタスクへの依頼 | 未読にならない（タスクが確認待ちの間、行に「確認待ち」が付く） | タスクが確認待ちになった時に送る |

- 確認してほしいことは `awaitReview: true` のタスクにし、依頼まで出します。タスク自身が確認待ちに出て知らせるため、同じ実行が `report` や `notify: true` を返しても、未読にも通知にもなりません。確認が要る既存のタスク（`userRequested` が `true`）へ `tasks.request` で頼んだ時も同じです。
- `notify: true` が続いても、前の急ぎの結果を開くまでは次の通知を送りません。
- 結果を開いたまま画面の入力欄から頼むと、コーディネーターにその回の結果が伝わります。頼んで新しくできたタスクは、その結果の下に番号と状態が付きます。
- 利用者は自動化の画面の「設定」タブにある「結果の知らせ方」で、通知しない・一覧に出さない、を自動化ごとに選べます。

## `Json`

`Json` は JSON として表現できる値の型です。`condition().data`、`tasks.request` の `data`、`destinations.send` の `body`、`signal` の `data` などで使います。

```ts
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
```

操作の入力や `condition()` の戻り値に渡す `Json` 値（`data`・`body` など）の入れ子は、外側の入力オブジェクトや戻り値オブジェクトではなくその値自身の最上位の配列・オブジェクトを 1 段目として 64 段までです（外部呼び出し `signal` の `data` は 8 段まで）。自動化プログラム内から超えた値を渡すと `invalid` になります。

## プレビューとテストの違い

自動化の実行には「プレビュー」「テスト（`trial`）」「本番（`live`）」の 3 つのモードがあります。画面で「テスト実行」を押した直後がプレビュー、続けて「実行」を押すとテストとして 1 回実行されます。

| 項目 | プレビュー | テスト（`trial`） | 本番（`live`） |
| --- | --- | --- | --- |
| タスクの作成・依頼・コメント・停止 | 行わない（新規作成・新規依頼は仮 ID と `preview: true` を返す） | 行う | 行う |
| `destinations.send` | 送信しない（`{ preview: true, status: null, body: null }`） | 送信する | 送信する |
| `automation.disable` | 無効化しない（`{ preview: true }`） | 無効化する | 無効化する |
| 記憶フォルダの書き込み（`folder.put`・`folder.edit`） | 実際の記憶は変えず、同じプレビュー内の読み取りにだけ反映する | 実際に保存する | 実際に保存する |
| `coordinator.run` | AI を動かさず仮の結果を返す（入力内容は実行予定の処理に表示） | 実行する | 実行する |
| `agent.run`・読み込み操作・`destinations.get` | 実行する | 実行する | 実行する |
| `before` で返した値 | 渡さず、前後の違いを見せる | 渡さない | 渡す |
| `aw.preview` | `true` | `false` | `false` |
| `limits.perDay` への計上 | 数えない | 数えない | 数える |
| 結果の一覧表示と通知（`report`・`notify`） | しない | しない | する |
| 連続失敗による自動無効化 | 対象外 | 対象外 | 対象 |

- プレビューで発行された仮 ID（`preview-1`・`preview-run-1` など）への `tasks.get`・`tasks.wait` はすぐ返り、`runs.get` は仮の Run を返します。待った結果を使って後続処理をする場合は `if (aw.preview) return { summary: '...' };` で早めに終えます。
- プレビューの読み込み範囲は、プレビューを実行した呼び手が直接読める範囲に制限されます（範囲外は `forbidden`）。
- `agent.run` はプレビューでも AI が実際に動き費用が発生します。プレビューはプロジェクトごとに 1 日 50 回までで、ワークスペース全体の日次 200 回にも合算されます（テスト（`trial`）は日次 AI 呼び出し上限の判定対象外です）。
- `coordinator.run` はプレビューで AI は動きませんが、設定・引数の誤りや上限不足（`forbidden`・`invalid`・`not_found`・`limit`）はエラーになります。
- `fetch` や `node:fs` などで直接行う処理は、その箇所まで進めばプレビューでも実行されます。画面ではそうしたコードを検出するとプレビューを行わず、CLI でのプレビューを案内します。

## 連続失敗による自動無効化

有効化した後（現在の有効期間中）の本番実行（`mode: 'live'`）のうち、スキップ・中止を除いた直近 3 回がすべて未解消の失敗（`state: 'failed'`）になると、自動化は自動で無効になります（`disabledReason: 'consecutive_failures'`）。

- 同じプロジェクトで後の本番実行が成功（`done`）すると、過去の `run` の失敗が解消されます。
- 同じプロジェクトで `condition` の正常な判定を通過すると（結果がスキップであっても）、過去の `condition` の失敗が解消されます。
- 上限超過（`code: 'limit'`）によるスキップ・中止や、テスト実行の失敗は連続失敗に数えません。
- 自動無効化された場合は、履歴で原因を確認して修正し、再度有効にします。
