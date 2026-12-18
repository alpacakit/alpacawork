# CLI での作成と更新

自分で TypeScript / JavaScript のプログラムを書いて、CLI から下書き登録・プレビュー・テスト・有効化・更新を行う手順です。各コマンドの全オプションは [CLI コマンド](../reference/cli.md)、`main.ts` の書式は [プログラムの書式](../reference/program.md) にあります。

`try`・`enable`・送信先の登録（`destination set`）は、AI の実行や会話に紐づかない自分の端末から実行します。コマンドの出力は JSON です。

## 1. 型定義とひな形を書き出す

作業用フォルダに型定義（`alpacawork.d.ts`・`alpacawork-zod.d.ts`）と `examples/` を書き出します。

```sh
alpacawork automation types --dir ./my-automation
```

同じフォルダに `main.ts` を作ると、エディタで補完と型検査が効きます。書き出した `.d.ts` ファイルと変更していない `examples/` は、登録や保存のときに自動で除かれます（ファイル数やサイズの上限は [ファイル構成と制約](../reference/program.md#ファイル構成と制約) にあります）。

## 2. 下書きとして登録する

プロジェクト ID（例 `P1`）は `alpacawork task list --kind project` で調べます。登録後の出力から `automation.id`（例 `A2`）を控えます。

```sh
alpacawork automation new --under P1 --name "通知" --dir ./my-automation
```

- `--under` を省略すると、どのプロジェクトにも属さない全プロジェクト向けの自動化になります（送信先は使えません）。

## 3. 送信先を登録する（使う場合のみ）

`config.uses.destinations` に宣言した送信先を、手順 2 と同じプロジェクトに登録します。画面または CLI での登録手順（署名鍵の指定を含む）は [送信先の登録](outgoing-webhook.md#送信先の登録) にあります。

## 4. 候補イベントを確認し、プレビューする

定期実行以外の自動化は、まず `--event` なしで過去 7 日間の候補イベント（最大 5 件）を確認します（この段階ではプログラムは実行されません）。出力の `events[]` の各要素にある `ref` を次の手順で使います。なお、未保存の `signal` 自動化（`--dir`・`--files` でプレビューするとき）には履歴候補がないため、`--event-file` を渡します。

```sh
AUTOMATION_ID=A2
alpacawork automation preview --automation "$AUTOMATION_ID"
```

`events[]` から選んだ `ref` を `--event` に渡してプレビューを実行し、出力の `preview.hash` を控えます。`--run` を付けると `run` までプレビューし、省略すると `condition` だけ実行します（`condition` が `run: false` を返すと `--run` を付けても `run` は実行されません）。

```sh
EVENT_REF=L123
alpacawork automation preview --automation "$AUTOMATION_ID" --run --event "$EVENT_REF"
```

- 定期実行の場合: `--event` を省略すると次の予定時刻でプレビューします。
- 過去 7 日に候補がない場合: `event` の JSON をファイルに書き、`--event` の代わりに `--event-file ./event.json` を渡します。書き方と画面の手動入力との違いは [--event-file と画面の手動入力の形式](../reference/triggers.md#--event-file-と画面の手動入力の形式) にあります。
- プレビューとテストの挙動の違いは [プレビューとテストの違い](../reference/program.md#プレビューとテストの違い) にあります。

## 5. テストとして 1 回実行する

手順 4 で成功したプレビュー（最新版に対する 7 日以内の完了済みプレビューで、`condition` を通過したもの）の `preview.hash` を渡すと、テスト（`mode: 'trial'`）として 1 回だけ実際に実行されます。プレビュー時のイベントは `preview.hash` に紐づくため、`--event` の再指定は不要です（`--run` なしで `condition` を通過したプレビューでも実行できますが、予定の処理を確認するため手順 4 で `--run` を付けます。`condition` が `run: false` で止まったプレビューは `conflict` になります）。画面の「実行」と同じ動作で、タスクの作成・依頼・コメント・送信先への送信も実際に動きます。

```sh
PREVIEW_HASH=ここにpreview.hashを入れる
alpacawork automation try --automation "$AUTOMATION_ID" --preview-hash "$PREVIEW_HASH"
```

出力の `run.number` を控え、実行結果を CLI または画面の「履歴」タブで確認します。

```sh
RUN_NUMBER=1
alpacawork automation run get --automation "$AUTOMATION_ID" --number "$RUN_NUMBER"
```

## 6. AI レビューを確認して有効にする

現在の `automation.hash` と `automation.latest.review.state`（AI レビュー状態）を取得します。

```sh
alpacawork automation get --automation "$AUTOMATION_ID"
```

- `review.state` が `running` の間は有効化できません。完了するまで待ちます。
- `ok` ならそのまま有効化します。

```sh
HASH=ここにautomation.hashを入れる
alpacawork automation enable --automation "$AUTOMATION_ID" --expected-hash "$HASH"
```

- `fix`（指摘あり）または `unavailable`（レビュー不可）の場合は、`automation.latest.review` の内容を確認したうえで `--acknowledge-review` を付けて有効化します。

```sh
alpacawork automation enable --automation "$AUTOMATION_ID" --expected-hash "$HASH" --acknowledge-review
```

## 稼働中の自動化の取り出しと更新

### 既存のソースを手元に取り出す

書き出すパスが既存のファイルと重なると `conflict` で失敗するため、取り出し先には空のフォルダを指定します。`--version` を省略すると**最新の保存版**が取り出されます（未有効の新しい版がある場合、稼働中の版とは異なります）。

```sh
alpacawork automation pull --automation "$AUTOMATION_ID" --dir ./my-automation-pull
```

稼働中の版を取り出したいときは、`automation get` の `automation.live.digest` を `--version` に渡します。過去の版を取り出すときは、`alpacawork automation versions --automation "$AUTOMATION_ID"` で確認した `digest` を渡します。

```sh
LIVE_DIGEST=$(alpacawork automation get --automation "$AUTOMATION_ID" | jq -er '.automation.live.digest')
alpacawork automation pull --automation "$AUTOMATION_ID" --version "$LIVE_DIGEST" --dir ./my-automation-live
```

### 修正して新しい版を保存する

`automation get` で最新の `automation.hash` を確認し、`save` で新しい版を保存します。

```sh
HASH=$(alpacawork automation get --automation "$AUTOMATION_ID" | jq -er '.automation.hash')
alpacawork automation save --automation "$AUTOMATION_ID" --expected-hash "$HASH" --dir ./my-automation-pull
```

保存した時点では稼働中の版は切り替わりません。手順 4〜6（プレビュー → テスト → 有効化）を実行すると新しい版に切り替わります。過去の版を最新版へ戻す場合は `restore` を実行してから有効化します。

```sh
DIGEST=ここにversionsで確認したdigestを入れる
HASH=$(alpacawork automation get --automation "$AUTOMATION_ID" | jq -er '.automation.hash')
alpacawork automation restore --automation "$AUTOMATION_ID" --expected-hash "$HASH" --version "$DIGEST"
```
