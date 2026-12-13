# 自動化

自動化は、決めたタイミングで動く小さなプログラムです。タスクが完了したら Slack に送る、毎朝まとめを報告する、といったことに使います。

画面の入力欄で頼めばコーディネーターが下書きを作ります。自分で書いてコマンドから入れることもできます。このページは、作られたコードを読むときと、自分で書いて有効にするときに使います。

詳しい一覧は、次の3ページにあります。

- [トリガーと event](automation-triggers.md) — 絞り込む条件と `event` の説明
- [context の操作](automation-context.md) — できる操作と、その入力・戻り値・エラー
- [外から呼ぶ・外へ送る](automation-integrations.md) — CI・CLI・HTTP（Webhook）・MCP からの呼び方と、外への送り方

## 動かせるタイミング

自動化を動かすきっかけを「トリガー」と呼びます。トリガーは次の5種類です。

| トリガー | 動くとき | 使い道の例 |
| --- | --- | --- |
| [定期実行](automation-triggers.md#定期実行schedule) | 決めた時刻になったとき | 毎朝、確認待ちのタスクをまとめる |
| [状態変更](automation-triggers.md#状態変更taskstate_changed) | タスクの状態が変わったとき | 完了したら Slack に知らせる |
| [指示・質問](automation-triggers.md#指示質問taskmessage) | タスクに指示や質問が届いたとき | 質問が来たら外部へ通知する |
| [AI の実行](automation-triggers.md#ai-の実行runstate_changed) | AI の実行が始まった・終わったとき | 実行が失敗したらコメントを残す |
| [外部呼び出し](automation-triggers.md#外部呼び出しsignal) | CLI・HTTP（受信 URL）・MCP で呼ばれたとき（[呼び方](automation-integrations.md#外から自動化を動かす)） | CI の失敗から調査タスクを作る |

## プログラムの形

責任者の AI の実行が失敗したら、そのタスクにコメントを書く自動化です。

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

| 名前 | 必須 | 役目 |
| --- | --- | --- |
| `config` | 必須 | 動くきっかけ・上限・使うものをリテラルで書く |
| `trigger` | 任意 | 起きたことを見て、`run` へ進むかを決める関数 |
| `run` | 必須 | 自動化の処理をする関数 |

`config.on.event` で選ぶきっかけの種類が「トリガー」、さらに絞り込む関数が `trigger` です。`trigger` と `run` の直前には JSDoc の要約（1〜80字、日本語でもよい）が必要です。「概要」タブに表示されます。

`trigger` と `run` は、どちらも `(event, context)` を受け取ります。

- `event` は、起きたことの内容です。項目はトリガーごとに決まっています。
- `context` は、タスクを読む・作る、登録した外部の HTTPS URL（送信先）へ送る、などの操作です。

`run` に `RunHandler<typeof config>` を付けると、`event` がそのトリガーの型に絞られます。`trigger` には `TriggerHandler<typeof config>` を使います。

### trigger で絞り込む

`config.on.where` で絞れない条件は、`trigger` で判定します。`trigger` では読み込みと `ai.ask` だけが使え、60秒で打ち切られます。

「プログラムの形」の最初の例に足して、時間切れ（`timeout`）のときだけ進む書き方です。`event.run` の項目は [AI の実行](automation-triggers.md#ai-の実行runstate_changed) にあります。

```ts
/** Continue only when the failure reason is a timeout. */
export const trigger: TriggerHandler<typeof config> = event => {
  const timedOut = event.run.reason === 'timeout';
  return { run: timedOut, reason: timedOut ? 'Timed out.' : 'Other failure.' };
};
```

`trigger` が返す値です。

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `run` | `boolean` | 必須 | `run` へ進むか |
| `reason` | `string` | 必須 | 履歴に出す1行の理由（300字まで） |
| `data` | [`Json`](#json) | `null` | `run` へ渡す JSON 値 |

`data` は `run` の中で `context.triggerData` として読めます。

#### Json

`Json` は、文字列・数値・真偽値・`null`・配列・オブジェクトです。

### run が返す値

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `summary` | `string` | 必須 | 履歴に出す1行のまとめ（300字まで） |
| `report` | `string` | なし | 詳しい報告 |
| `notify` | `boolean` | `false` | 終わったら通知するか（テストは対象外） |

### config の項目

| 項目 | 必須 | 説明 |
| --- | --- | --- |
| `on` | 必須 | トリガーと絞り込む条件 |
| `limits` | 必須 | 回数・間隔・時間の上限 |
| `uses` | 任意 | 使う AI と送信先の名前 |
| `timezone` | 任意 | 時刻と「1日」を数えるタイムゾーン |

`on` に書けるものは [トリガーと event](automation-triggers.md) にあります。`timezone` を省くと、alpacawork を動かしている PC のタイムゾーンが使われます。

`limits` の項目です。

| 項目 | 既定値 | 説明 |
| --- | --- | --- |
| `perDay` | 必須 | 1日に動く回数の上限（1〜200） |
| `cooldownMinutes` | `0` | 次に動くまで空ける分数 |
| `waitForPrevious` | `true` | 前の回が依頼したタスクを待つか |
| `until` | 期限なし | この日まで動く（`YYYY-MM-DD`） |
| `timeoutMinutes` | `10` | `run` の時間の上限（1〜60分） |
| `aiCallsPerDay` | `20` | 1日に `ai.ask` を呼べる回数 |
| `tasksPerRun` | `0` | 1回に作れるタスクの数（0〜5） |

`waitForPrevious` が `true` だと、前の回が依頼したタスクが未着手・作業中・エラーなどの間は、次の回は動きません。この待ちと `cooldownMinutes` の間隔の間に起きたことは、スキップになります。ただし外部呼び出しは、待機中に受け付けた分を、実行できるようになったときに1回にまとめます。1日の上限に達しているときは、外部呼び出しもスキップになります。

`uses` の項目です。

| 項目 | 説明 |
| --- | --- |
| `ai` | 名前と、その名前で使う AI の設定 |
| `destinations` | 使う送信先の名前の一覧 |

`ai.ask` と `tasks.create` では、`uses.ai` に付けた名前で AI を指します。

```ts
uses: {
  ai: { investigator: { agent: 'claude', model: 'sonnet', effort: 'high' } },
  destinations: ['slack'],
},
```

## 作ってから有効にするまで

1. 入力欄で、作りたい自動化を言葉で頼みます。たとえば「タスクが完了したら Slack に送って」と送ります。下書きが「自動化」の一覧に並びます。
2. 自動化を開き、「コード」タブでプログラムを読みます。「概要」タブには、保存時に自動でコードの危険や説明とのずれを調べる「AI レビュー」が出ます。
3. 送信先を使う自動化では、「概要」タブの「設定する」で URL と認証ヘッダーを入れます。送信先はプロジェクトごとに共有されます。Slack は Incoming Webhook の URL を登録し、本文は `{ text: ... }` で送ります。
4. 「テスト実行」ボタンを押します。すぐには動かず、定期実行はプレビューが出ます。定期実行以外は、対象のイベントを選ぶとプレビューが出ます。
5. 「条件」と「実行予定の処理」を確かめます。このプレビューでは、`context` の作成・コメント・送信は行われません。
6. 「実行する」を押すと、テストとして1回だけ本当に動きます。送信処理まで進むと、送信先への実際の送信を試みます。結果は「履歴」タブに「テスト」として残ります。
7. 結果がよければ「有効にする」を押します。

直したいときは、入力欄でコーディネーターに頼みます。直すと新しい版になり、有効にし直すまでは前の版が動きます。

過去7日に該当するイベントがないときは、定期実行以外は「JSON を手動入力してテスト」で試せます。外部呼び出しでは呼び出しの本文を書き、タスクのイベントでは画面に出る JSON の項目を書き換えます。タスクの ID は実在するものにします。自動化がプロジェクトに属するときは、そのプロジェクトのタスクにします。

### プレビューとテストの違い

「テスト実行」ボタンを押した直後はプレビューで、「実行する」を押すとテストとして1回動きます。表は、プログラムがそれぞれの操作を呼んだときの違いです。

| | プレビュー | テスト（「実行する」の後） |
| --- | --- | --- |
| `context` の作成・コメント・送信 | しない | する |
| `ai.ask`・`destinations.get` | 実行する | 実行する |
| `context.preview` | `true` | `false` |
| 1日の上限（`perDay`） | 数えない | 数えない |

- プレビューでは、`context` の作成・コメント・送信は何もせず、戻り値の `preview` が `true` になります。
- `ai.ask` はプレビューでも費用がかかり、プレビュー用の1日上限があります。
- プログラムが `fetch` などで直接行う通信や書き込みは、その処理まで進めばプレビューでも実際に起きます。画面は、こうしたコードを検出するとプレビューをせず、コマンドでのプレビューを案内します。

### コマンドで作る

自分で書いたプログラムは、コマンドで保存して有効にします。`try`・`enable`・送信先の登録は人が端末で打ち、AI の担当からは打てません。コマンドの出力は JSON です。`automation.id` のような書き方は、出力の中の項目を指します。

1. 型定義（`alpacawork.d.ts`・`alpacawork-zod.d.ts`）と `examples/` を書き出します。`examples/` の例を参考に、型定義と同じフォルダに `main.ts` を新しく作ります。エディタで補完と型の検査が使えます。
   ```sh
   alpacawork automation types --dir ./my-automation
   ```
2. 下書きとして保存し、出力の `automation.id`（例 `A1`）を控えます。プロジェクト ID は `alpacawork task list --kind project` で調べます。
   ```sh
   alpacawork automation new --under P1 --name "通知" --dir ./my-automation
   ```
3. 送信先を使うときは、手順2と同じプロジェクトに、届く HTTPS URL を登録します。認証ヘッダーが要れば `--header` で付けます。
   ```sh
   alpacawork automation destination set --under P1 --name slack \
     --url https://hooks.example.com/... --header "Authorization: Bearer ..."
   ```
4. 定期実行以外は、まず `--event` なしで候補のイベント ID（`ref`）を見ます。過去7日のうち、条件に合うイベントが候補になります。ここではプログラムは動きません。
   ```sh
   alpacawork automation preview --automation A1
   ```
   候補がないときは、`event` の JSON を自分でファイルに書き、手順5で `--event <ref>` の代わりに `--event-file <ファイル>` を渡します。形は、[トリガーと event](automation-triggers.md) の各トリガーの節にある「event の例」と同じです。タスクの ID は実在するものにします。自動化がプロジェクトに属するときは、そのプロジェクトのタスクを指定します。
5. 候補の `ref` を選んでプレビューし、このプレビューの結果を指す値（`preview.hash`）を控えます。`--run` を付けると `run` までプレビューします。`--run` を省くと `run` は呼ばれません。`trigger` が `run: false` を返したときは、`--run` を付けても `run` へ進みません。定期実行は `--event` なしで次の予定が使われます。
   ```sh
   alpacawork automation preview --automation A1 --run --event <ref>
   ```
6. 手順5で成功したプレビューの `preview.hash` を渡し、テストとして1回だけ本当に動かします。画面の「実行する」と同じです。
   ```sh
   alpacawork automation try --automation A1 --preview-hash <値>
   ```
7. 有効にするときに渡す `automation.hash` と、`automation.latest.review.state` に出る AI レビューの状態を見ます。
   ```sh
   alpacawork automation get --automation A1
   ```
   状態が `running` の間は有効にできません。`ok` ならそのまま `automation.hash` を渡して有効にします。`fix`（指摘あり）か `unavailable`（レビュー不可）のときは、同じ出力の `automation.latest.review` で内容を確かめたうえで `--acknowledge-review` を付けます。取得した `automation.hash` が現在の値と一致しないと、有効にできません。
   ```sh
   alpacawork automation enable --automation A1 --expected-hash <値>
   ```

- `main.ts` を直したら、次のコマンドで保存し直し、手順4からやり直します。定期実行は手順5へ進みます。`--expected-hash` には、`automation get` で見た `automation.hash` を渡します。
  ```sh
  alpacawork automation save --automation A1 --expected-hash <値> --dir ./my-automation
  ```
- `new` の `--under` を省くと、どのプロジェクトにも属さない自動化になります。送信先は使えません。

## 動いた後に確かめる

動いた結果は、自動化を開いた「履歴」タブに並びます。

| 結果 | 意味 |
| --- | --- |
| 完了 | `run` が最後まで成功した |
| スキップ | `trigger` が `run: false` を返した、または上限・間隔・前の回のタスクの待ちに当たった |
| 中止 | 手で止めた、または実行中に上限へ達した |
| 失敗 | プログラムや操作がエラーで終わった、または時間切れになった |

有効な自動化の失敗が、間に成功を挟まずに3回たまると、自動で無効になります。`trigger` の失敗は、`trigger` が正常に判定できた時点で数え直します。テストは数えません。履歴で原因を確かめて直してから、有効にし直します。
