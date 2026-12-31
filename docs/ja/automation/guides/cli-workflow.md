# CLI での作成と更新

自分で TypeScript / JavaScript のプログラムを書いて、CLI から登録・プレビュー・テスト・有効化・更新を行う手順です。各コマンドの全オプションは [CLI コマンド](../reference/cli.md)、`main.ts` の書式は [プログラムの書式](../reference/program.md) にあります。

コマンドの出力は JSON です。AI にコマンドを実行させると（Claude Code や Codex の会話からの実行など）、AI の操作として扱われます。

- `new`・`save`・`restore`・`enable`・`disable` には `--reason "変更の理由"` が必須になります。
- 送信先の登録（`destination set`）は断られます。自分の端末から実行します（署名鍵の無い送信先は [画面から登録](outgoing-webhook.md#画面から登録する署名鍵なし) もできます）。
- 「新しい版への切り替え」が `manual`（確認してから）のとき、新しい版の `enable` は断られます。`uses.coordinator: true` を宣言した新しい版は `try` も断られます。自分の端末から実行するか、画面の [テスト実行](../tutorial.md#3-テスト実行する)・[有効にする](../tutorial.md#4-有効にする) で行います。

## 1. 型定義を書き出し、`main.ts` を保存する

作業用フォルダに型定義とひな形を書き出します。

```sh
alpacawork automation types --dir ./my-automation
```

同じフォルダに `main.ts` を保存します。

- `limits.perDay` と `run` の直前の `/** … */` は必須で、無いと登録が断られます。
- 書き出した `.d.ts` ファイルと変更していない `examples/` は、登録時に自動で除かれます（ファイル数やサイズの上限は [ファイル構成と制約](../reference/program.md#ファイル構成と制約)）。

### 定期実行のとき

最小の定期実行プログラムです。`cron: '0 9 * * *'` は毎日 9 時を表し、時刻の基準は `config.timezone` で決まります（[定期実行（`schedule`）](../reference/triggers.md#定期実行schedule)）。

```ts
import type { Config, RunHandler } from 'alpacawork';

export const config = {
  on: { event: 'schedule', where: { cron: '0 9 * * *' } },
  limits: { perDay: 1 },
} satisfies Config;

/** 確認待ちのタスクを一覧にする。 */
export const run: RunHandler<typeof config> = async (_event, aw) => {
  const { tasks, nextCursor } = await aw.tasks.list({ state: 'waiting', limit: 100 });
  return {
    summary: `確認待ちは ${tasks.length}${nextCursor ? ' 件以上' : ' 件'}です`,
    report: tasks.map(task => `- ${task.id} ${task.title}`).join('\n') || 'なし',
  };
};
```

### 外部呼び出し（`signal`）のとき

SDK・CLI・受信 URL・MCP から呼び出し、渡した JSON を報告に出す最小のプログラムです。

```ts
import type { Config, RunHandler } from 'alpacawork';

export const config = {
  on: { event: 'signal' },
  limits: { perDay: 20 },
} satisfies Config;

/** 受け取った呼び出しの JSON を報告にまとめる。 */
export const run: RunHandler<typeof config> = async (event) => ({
  summary: `${event.count} 件の呼び出しを受け取りました`,
  report: JSON.stringify(event.items.map(item => item.data), null, 2),
});
```

### タスクの完了・質問などのとき

- ほかのトリガーの書き方は [トリガーと event](../reference/triggers.md)、報告と通知の返し方は [結果の届き方](../reference/program.md#結果の届き方) にあります。
- タスクの完了などで動かすときは [タスク（`task`）](../reference/triggers.md#タスクtask) を使い、タスクの題は `event.task.title`（[`EventTask`](../reference/triggers.md#eventtaskeventtask)）で読めます。
- AI の質問で動かすときは [質問（`question`）](../reference/triggers.md#質問question) を使い、質問の本文と選択肢は `event.description` で読めます。
- 質問や報告を含むタスクに関するトリガーは、既定では自動化が作ったタスクの出来事を含みません。含めるときは `includeAutomated: true` を付けます（[共通の絞り込み](../reference/triggers.md#共通の絞り込み)）。

## 2. 下書きとして登録する

プロジェクト ID（例 `P1`）を `alpacawork task list --kind project` で調べ、下書きとして登録します。出力の `automation.id`（例 `A2`）を控えます。

```sh
alpacawork automation new --under P1 --name "確認待ちの一覧" --dir ./my-automation
```

`--under` を省略すると全プロジェクト向けの自動化になります。全プロジェクト向けの自動化では送信先を使えません。

## 3. プレビューする

`config.uses.destinations` に宣言した送信先を使うときは、下書きを登録したプロジェクト（[下書きとして登録する](#2-下書きとして登録する)）に送信先を登録してからプレビューします（[送信先の登録](outgoing-webhook.md#送信先の登録)）。

手順 2 で控えた `automation.id` を使い、`--run` を付けてプレビューします。出力の `preview.outcome` にある `summary` と `report`（[`before`](../reference/triggers.md#渡る前の値before) では、渡るはずの値の `returned`）で想定どおりかを確かめ、`preview.hash` を控えます。`preview` が `null` のときは何も試されていません。

### 定期実行のとき

`--event` を省くと次の予定時刻でプレビューします。

```sh
AUTOMATION_ID=ここに手順2のautomation.idを入れる
alpacawork automation preview --automation "$AUTOMATION_ID" --run
```

### 定期実行以外のとき

#### 過去 7 日間に候補があるとき（`--event`）

まず `--event` なしで過去 7 日間の候補イベントを確認し、出力の `events[]` の `ref` を `--event` に渡します。

```sh
AUTOMATION_ID=ここに手順2のautomation.idを入れる
alpacawork automation preview --automation "$AUTOMATION_ID"
EVENT_REF=ここにevents[]のrefを入れる
alpacawork automation preview --automation "$AUTOMATION_ID" --run --event "$EVENT_REF"
```

#### 候補が無いとき（作ったばかりの `signal` など、`--event-file`）

過去 7 日間に候補が無いときや作ったばかりの `signal` 自動化では、イベント JSON をいまいるフォルダに `event.json` として保存し、`--event-file` で渡します。呼び出しのときに渡す JSON が入るのは `items[].data` だけです。

```json
{
  "kind": "signal",
  "ref": "manual-1",
  "at": "2026-12-13T04:00:00.000Z",
  "count": 1,
  "firstAt": "2026-12-13T04:00:00.000Z",
  "lastAt": "2026-12-13T04:00:00.000Z",
  "items": [
    {
      "at": "2026-12-13T04:00:00.000Z",
      "by": { "kind": "user" },
      "key": "build-42",
      "data": { "status": "failed" }
    }
  ]
}
```

```sh
AUTOMATION_ID=ここに手順2のautomation.idを入れる
alpacawork automation preview --automation "$AUTOMATION_ID" --run --event-file ./event.json
```

`signal` 以外のトリガーでは、[トリガーと event](../reference/triggers.md) の各トリガーの節にある JSON 例を `event.json` に保存します。タスクに関するトリガー（`task`・`question` など）では、JSON の `task.id` を実在するタスク ID に書き換えます。タスク ID は `alpacawork task list --under P1`（`P1` は自分のプロジェクト ID）で調べます。項目ごとの決まりは [--event-file と画面の手動入力の形式](../reference/triggers.md#--event-file-と画面の手動入力の形式) にあります。

## 4. テストとして 1 回実行する

控えた `preview.hash` を渡してテスト（`mode: 'trial'`）として 1 回実行します。画面の「テスト実行」で「実行」を押したときと同じ動作で、タスク作成や外部送信がある場合は実際に動きます（[プレビューとテストの違い](../reference/program.md#プレビューとテストの違い)）。

```sh
AUTOMATION_ID=ここに手順2のautomation.idを入れる
PREVIEW_HASH=ここにpreview.hashを入れる
alpacawork automation try --automation "$AUTOMATION_ID" --preview-hash "$PREVIEW_HASH"
```

`try` は実行の終わりを待たずに返ります。出力の `run.number` を控え、`run.finishedAt` に時刻が入るまで `run get` を繰り返して結果を確認します（画面の「実行結果」タブでも確認できます）。

```sh
RUN_NUMBER=ここに出力のrun.numberを入れる
alpacawork automation run get --automation "$AUTOMATION_ID" --number "$RUN_NUMBER"
```

## 5. 内容を確認して有効にする

現在の `automation.hash` を確認し、有効化します。

```sh
AUTOMATION_ID=ここに対象のautomation.idを入れる
alpacawork automation get --automation "$AUTOMATION_ID"
```

```sh
HASH=ここにautomation.hashを入れる
alpacawork automation enable --automation "$AUTOMATION_ID" --expected-hash "$HASH"
```

有効にすると、定期実行では次の予定時刻を `automation get` の `automation.nextAt`（UTC）で確認できます（定期実行以外は `null`）。動いた後は、報告か通知のある回が終わると、タスク一覧の「自動化」タブでその自動化が未読になります。

自動化を止めるときは無効にします。もう一度動かすときは、`automation get` で `automation.hash` を取り直し、`enable` で有効にします。

```sh
alpacawork automation disable --automation "$AUTOMATION_ID"
```

## 稼働中の自動化の取り出しと更新

### 最新の保存版を取り出す

空のフォルダを指定して、編集用の最新の保存版を取り出します。

```sh
AUTOMATION_ID=ここに更新対象のautomation.idを入れる
alpacawork automation pull --automation "$AUTOMATION_ID" --dir ./my-automation-pull
```

### 修正して試してから新しい版を保存する

稼働中の自動化では、次の両方を満たすと `save` で保存すると同時に新しい版へ切り替わります。どちらかでも当てはまらない版は保存だけされ、前の版が動き続けます。期限（`limits.until`）が過ぎた版と、指定した AI が使えない版も切り替わりません。

- その版が使う送信先がすべて登録済みである
- その自動化に効いている「新しい版への切り替え」（プロジェクトや全体から引き継いだ設定を含む、[`automation approval set`](../reference/cli.md#作成更新管理)）が `manual` でない

次の 1〜3 の順で試してから保存します（2・3 のコマンド例には `jq` が要ります）。

1. 保存する前に、`--automation` と `--dir` を両方指定して手元のフォルダの内容をプレビューで試します。出力の `preview` が `null` のときは何も試されていません。定期実行以外で過去の候補が無いときは、`--event "$EVENT_REF"` の代わりに `--event-file ./event.json` を渡します（用意の仕方は [定期実行以外のとき](#定期実行以外のとき)）。

   ```sh
   AUTOMATION_ID=ここに更新対象のautomation.idを入れる

   # 定期実行のとき
   alpacawork automation preview --automation "$AUTOMATION_ID" --dir ./my-automation-pull --run

   # 定期実行以外のとき
   alpacawork automation preview --automation "$AUTOMATION_ID"
   EVENT_REF=ここにevents[]のrefを入れる
   alpacawork automation preview --automation "$AUTOMATION_ID" --dir ./my-automation-pull --run --event "$EVENT_REF"
   ```

2. `preview.outcome` の `summary` と `report` が想定どおりなら、最新の `automation.hash` を取得し、`save` で新しい版を保存します。

   ```sh
   HASH=$(alpacawork automation get --automation "$AUTOMATION_ID" | jq -er '.automation.hash')
   alpacawork automation save --automation "$AUTOMATION_ID" --expected-hash "$HASH" --dir ./my-automation-pull
   ```

3. 新しい版が動いているか確かめます。出力の `latest` と `live` が同じなら新しい版に切り替わっています。違うときは保存だけされて前の版が動いているため、[プレビューする](#3-プレビューする)〜[内容を確認して有効にする](#5-内容を確認して有効にする) を行います。

   ```sh
   alpacawork automation get --automation "$AUTOMATION_ID" | jq '.automation | {latest: .latest.digest, live: .live.digest}'
   ```

### 稼働中の版・過去の版を取り出して戻す

稼働中の版を取り出すときは `automation.live.digest` を、過去の版を取り出すときは `alpacawork automation versions --automation "$AUTOMATION_ID"` で確認した `digest` を `--version` に渡します（コマンド例には `jq` が要ります）。

```sh
AUTOMATION_ID=ここに対象のautomation.idを入れる
LIVE_DIGEST=$(alpacawork automation get --automation "$AUTOMATION_ID" | jq -er '.automation.live.digest')
alpacawork automation pull --automation "$AUTOMATION_ID" --version "$LIVE_DIGEST" --dir ./my-automation-live
```

過去の版を最新版へ戻すときは `restore` を実行します。`restore` だけでは稼働中の版は変わらず、続く `enable`（画面では「新しい版に切り替え」）で切り替わります。`restore` のあとに `automation.hash` を取り直してから `enable` を実行します。

```sh
AUTOMATION_ID=ここに対象のautomation.idを入れる
DIGEST=ここにversionsで確認したdigestを入れる
HASH=$(alpacawork automation get --automation "$AUTOMATION_ID" | jq -er '.automation.hash')
alpacawork automation restore --automation "$AUTOMATION_ID" --expected-hash "$HASH" --version "$DIGEST"
HASH=$(alpacawork automation get --automation "$AUTOMATION_ID" | jq -er '.automation.hash')
alpacawork automation enable --automation "$AUTOMATION_ID" --expected-hash "$HASH"
```

有効化したあと、[修正して試してから新しい版を保存する](#修正して試してから新しい版を保存する) の手順 3 のコマンドで `latest` と `live` が一致していることを確認します。
