# 自動化

自動化は、決めたタイミングで動く小さなプログラムです。タスクが完了したら Slack に送る、毎朝まとめを報告する、といった事に使います。

ふつうは画面の入力欄で頼んで作ります。コーディネーターがプログラムを書き、下書きとして保存します。自分で書いてコマンドから入れることもできます。

このページは、動かせるタイミング、プログラムの読み方、有効にするまでの手順です。詳しい一覧は、次の2ページにあります。

- [トリガーと event](automation-triggers.md) — 絞り込む条件と `event` の中身
- [context の操作](automation-context.md) — できる操作と、その入力・戻り値・エラー

## 動かせるタイミング

| 画面の名前 | 動くとき | 使い道の例 |
| --- | --- | --- |
| [定期実行](automation-triggers.md#定期実行schedule) | 決めた時刻になったとき | 毎朝、確認待ちのタスクをまとめる |
| [状態変更](automation-triggers.md#状態変更taskstate_changed) | タスクの状態が変わったとき | 完了したら Slack に知らせる |
| [指示・質問](automation-triggers.md#指示質問taskmessage) | タスクに指示や質問が届いたとき | 質問が来たら外部へ通知する |
| [AI の実行](automation-triggers.md#ai-の実行runstate_changed) | AI の実行が始まった・終わったとき | 実行が失敗したらメモを残す |
| [外部呼び出し](automation-triggers.md#外部呼び出しsignal) | CLI か HTTP で呼ばれたとき | CI の失敗から調査タスクを作る |

## プログラムの形

責任者の AI の実行が失敗したら、そのタスクにメモを残す自動化です。

```ts
import type { Config, RunHandler } from 'alpacawork';

export const config = {
  on: { event: 'run.state_changed', where: { to: 'failed', role: 'owner' } },
  limits: { perDay: 10 },
} satisfies Config;

export const run: RunHandler<typeof config> = async (event, context) => {
  await context.tasks.comment({
    taskId: event.task.id,
    title: 'AI run failed',
    description: `Run ${event.run.id} failed.`,
  });
  return { summary: 'Recorded the failed run.' };
};
```

プログラムは `main.ts` に書き、次の3つを書き出します。

| 名前 | 要るか | 役目 |
| --- | --- | --- |
| `config` | 要る | いつ動くか、1日に何回までか、何を使うか |
| `trigger` | 省略できる | 起きた事を見て、`run` へ進むかを決める |
| `run` | 要る | 自動化の処理をする |

`trigger` と `run` は、どちらも `(event, context)` を受け取ります。

- `event` は、起きた事の中身です。中身はトリガーごとに決まっています。
- `context` は、タスクを読む・作る、送信先へ送る、などの操作です。

`run` には `RunHandler<typeof config>` の型を付けます。`event` の型が、トリガーに合わせて絞られます。`trigger` には `TriggerHandler<typeof config>` を使います。

### trigger で絞り込む

`config.on.where` で絞れない条件は、`trigger` で判定します。`trigger` では読む操作だけが使え、60秒で打ち切られます。

上の例で、時間切れ（`timeout`）のときだけ進む書き方です。`event.run` の項目は [AI の実行](automation-triggers.md#ai-の実行runstate_changed) にあります。

```ts
export const trigger: TriggerHandler<typeof config> = event => {
  const timedOut = event.run.reason === 'timeout';
  return { run: timedOut, reason: timedOut ? 'Timed out.' : 'Other failure.' };
};
```

`trigger` が返す値です。

| 項目 | 型 | 中身 |
| --- | --- | --- |
| `run` | `boolean` | `run` へ進むか |
| `reason` | `string` | 履歴に出す1行の理由（300字まで） |
| `data` | `Json` | `run` に渡す値。省略できる |

`data` は、`run` の中で `context.triggerData` として読めます。`Json` は、文字列・数値・真偽値・`null`・配列・オブジェクトです。

### run が返す値

| 項目 | 型 | 中身 |
| --- | --- | --- |
| `summary` | `string` | 履歴に出す1行のまとめ（300字まで） |
| `report` | `string` | 詳しい報告。省略できる |
| `notify` | `boolean` | 終わったら通知するか。省略すると `false` |

### config の項目

| 項目 | 要るか | 中身 |
| --- | --- | --- |
| `on` | 要る | トリガーと絞り込む条件 |
| `limits` | 要る | 回数・間隔・時間の上限 |
| `uses` | 省略できる | 使う AI と送信先の名前 |
| `timezone` | 省略できる | 時刻と「1日」を数えるタイムゾーン |

`on` に書ける物は [トリガーと event](automation-triggers.md) にあります。

`limits` の項目です。

| 項目 | 省略した時 | 中身 |
| --- | --- | --- |
| `perDay` | 省略できない | 1日に動く回数の上限（1〜200） |
| `cooldownMinutes` | `0` | 次に動くまで空ける分数 |
| `waitForPrevious` | `true` | 前の回が作ったタスクが終わるまで待つか |
| `until` | 期限なし | この日まで動く（`YYYY-MM-DD`） |
| `timeoutMinutes` | `10` | `run` の時間の上限（1〜60分） |
| `aiCallsPerDay` | `20` | 1日に `ai.ask` を呼べる回数 |
| `tasksPerRun` | `0` | 1回に作れるタスクの数（0〜5） |

`perDay` に達した後に起きた事は、実行されずスキップになります。

`uses` の項目です。

| 項目 | 中身 |
| --- | --- |
| `ai` | 名前と、その名前で使う AI の設定 |
| `destinations` | 使う送信先の名前の一覧 |

`ai.ask` と `tasks.create` では、ここで付けた名前で AI を指します。

```ts
uses: {
  ai: { investigator: { agent: 'claude', model: 'sonnet', effort: 'high' } },
  destinations: ['slack'],
},
```

### 型と例を手元に置く

次のコマンドで、型定義（`alpacawork.d.ts`）と動く例をフォルダに書き出せます。エディタで補完と型の検査が使えます。

```sh
alpacawork automation types --dir ./automation-types
```

## 作ってから有効にするまで

1. 入力欄で、作りたい自動化を言葉で頼みます。たとえば「タスクが完了したら Slack に送って」と送ります。下書きが「自動化」の一覧に並びます。
2. 自動化を開き、「コード」タブでプログラムを読みます。「概要」タブには、保存時に自動で走る「AI レビュー」の指摘が出ます。
3. 送信先を使う自動化では、「概要」タブの「設定する」で URL と認証ヘッダーを入れます。
4. 「テスト実行」を押し、対象イベントを選びます。ここではまだ送らず、プレビューだけが出ます。
5. 「条件」と「実行予定の処理」を確かめます。タスクの作成や送信はまだ行われません。
6. 「実行する」を押すと、1回だけ本当に動きます。結果は「履歴」タブに「テスト」として残ります。
7. 結果がよければ「有効にする」を押します。

直したいときは、入力欄でコーディネーターに頼みます。直すと新しい版になり、有効にし直すまでは前の版が動きます。

過去7日に合うイベントが無いときは、「JSON を手動入力してテスト」で `event` を書いて試せます。

### プレビューとテスト実行の違い

「テスト実行」を押した直後はプレビューで、「実行する」を押してからテスト実行が動きます。

| | プレビュー | テスト実行 |
| --- | --- | --- |
| タスクの作成・コメント | しない | する |
| 送信先への送信 | しない | する |
| `ai.ask` | 本当に聞く | 本当に聞く |
| `context.preview` | `true` | `false` |
| 1日の上限 | 数えない | 数えない |

プレビューの中では、作成や送信の操作は `preview: true` を返します。`ai.ask` は本当に呼ぶため、AI の費用がかかります。

### コマンドで作る

自分で書いたプログラムは、コマンドで保存して有効にします。

1. 型定義と例を書き出し、同じフォルダに `main.ts` を作ります。
   ```sh
   alpacawork automation types --dir ./my-automation
   ```
2. 下書きとして保存します。`--under` にはプロジェクトの ID を入れます。出力の `id`（例 `A1`）と `hash` を控えます。
   ```sh
   alpacawork automation new --under P1 --name "通知" --dir ./my-automation
   ```
3. 送信先を使うときは、同じプロジェクトに URL を登録します。認証ヘッダーは `--header` で付けます。
   ```sh
   alpacawork automation destination set --under P1 --name slack --url https://...
   ```
4. プレビューを動かします。定期実行以外は、まず `--event` 無しで候補の `ref` を見ます。出力の `preview.hash` を控えます。
   ```sh
   alpacawork automation preview --automation A1 --run --event <ref>
   ```
5. 控えた `preview.hash` を `--preview-hash` に渡し、1回だけ本当に動かします。確認済みの内容と一致するか確かめる値です。
   ```sh
   alpacawork automation try --automation A1 --preview-hash <値>
   ```
6. 控えた `hash` を `--expected-hash` に渡して有効にします。保存後に版が変わっていないか確かめる値です。
   ```sh
   alpacawork automation enable --automation A1 --expected-hash <値>
   ```

- プロジェクトに属さない自動化は、`new` の `--under` を省けます。
- `preview` では、`--event-file` で自分で書いた `event` の JSON を渡せます。
- 最新の `hash` は `alpacawork automation get` で見られます。AI レビューに指摘があるときは `--acknowledge-review` を付けます。

## 動いた後に確かめる

動いた結果は、自動化を開いた「履歴」タブに並びます。

| 結果 | そうなる時 |
| --- | --- |
| 完了 | `run` が最後まで成功した |
| スキップ | `trigger` が `false` を返した、または上限や間隔に当たった |
| 停止 | 手で止めた、時間切れになった、または実行中に上限へ達した |
| 失敗 | プログラムや操作がエラーで終わった |

3回続けて失敗すると、自動化は自動で無効になります。履歴で原因を直してから有効にし直します。
