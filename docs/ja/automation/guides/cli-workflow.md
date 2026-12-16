# CLI での作成と更新

自分で TypeScript / JavaScript のプログラムを書いて、CLI から下書き登録・プレビュー・テスト・有効化・更新を行う手順です。各コマンドの全オプションは [CLI コマンド](../reference/cli.md)、`main.ts` の書式は [プログラムの書式](../reference/program.md) を参照してください。

`try`・`enable`・送信先の登録（`destination set`）は、AI の実行や会話に紐づかない自分の端末から実行します。コマンドの出力は JSON です。

## 1. 型定義とひな形を書き出す

作業用ディレクトリに型定義（`alpacawork.d.ts`・`alpacawork-zod.d.ts`）と `examples/` を書き出します。

```sh
alpacawork automation types --dir ./my-automation
```

同じディレクトリに `main.ts` を作成すると、エディタで補完と型検査が効きます。プログラムの制約（ファイル数・サイズ・構文）は [ファイル構成と制約](../reference/program.md#ファイル構成と制約) を参照してください。

## 2. 下書きとして登録する

プロジェクト ID（例 `P1`）は `alpacawork task list --kind project` で調べます。登録後の出力から `automation.id`（例 `A1`）を控えます。

```sh
alpacawork automation new --under P1 --name "通知" --dir ./my-automation
```

- `--under` を省略すると、どのプロジェクトにも属さない全プロジェクト向けの自動化になります（送信先は使えません）。

## 3. 送信先を登録する（使う場合のみ）

`config.uses.destinations` に宣言した送信先を、手順 2 と同じプロジェクトに登録します。URL は alpacawork サーバーから接続できる公開 IP の HTTPS ホストが必要です。

```sh
alpacawork automation destination set --under P1 --name slack \
  --url https://hooks.example.com/... --header "Authorization: Bearer ..."
```

署名鍵を付ける場合は [送信 Webhook（外部への送信）](outgoing-webhook.md#署名鍵の生成と登録) の手順で `--signing-key` を指定します。

## 4. 候補イベントを確認し、プレビューする

定期実行以外の自動化は、まず `--event` なしで過去 7 日間の候補イベント（`ref`）を確認します（この段階ではプログラムは実行されません）。

```sh
alpacawork automation preview --automation A1
```

候補の `ref` を選んでプレビューを実行し、出力の `preview.hash` を控えます。`--run` を付けると `run` までプレビューし、省略すると `condition` のみ実行します（`condition` が `run: false` を返すと `--run` を付けても `run` は実行されません）。

```sh
alpacawork automation preview --automation A1 --run --event <ref>
```

- **定期実行の場合**: `--event` を省略すると次の予定時刻でプレビューします。
- **過去 7 日に候補がない場合**: `event` の JSON をファイルに書き、`--event <ref>` の代わりに `--event-file ./event.json` を渡します。形式は [トリガーと event](../reference/triggers.md) の各 JSON 例と同じです。タスクのイベントでは実在するタスク ID（プロジェクトに属する自動化ならそのプロジェクトのタスク）を指定します。
- プレビューとテストの挙動の違いは [プレビューとテストの違い](../reference/program.md#プレビューとテストの違い) を参照してください。

## 5. テストとして 1 回実行する

手順 4 で成功したプレビューの `preview.hash` を渡すと、テスト（`mode: 'trial'`）として 1 回だけ実際に実行されます。画面の「実行」と同じ動作です。

```sh
alpacawork automation try --automation A1 --preview-hash <hash>
```

実行結果は `alpacawork automation run get --automation A1 --number <N>` または画面の「履歴」タブで確認します。

## 6. AI レビューを確認して有効にする

現在の `automation.hash` と `automation.latest.review.state`（AI レビュー状態）を取得します。

```sh
alpacawork automation get --automation A1
```

- `review.state` が `running` の間は有効化できません。完了するまで待ちます。
- `ok` ならそのまま有効化します。

```sh
alpacawork automation enable --automation A1 --expected-hash <hash>
```

- `fix`（指摘あり）または `unavailable`（レビュー不可）の場合は、`automation.latest.review` の内容を確認したうえで `--acknowledge-review` を付けて有効化します。

```sh
alpacawork automation enable --automation A1 --expected-hash <hash> --acknowledge-review
```

## 稼働中の自動化を更新・取り出しする

### 既存のソースを手元に取り出す

```sh
alpacawork automation pull --automation A1 --dir ./my-automation
```

過去の版を取り出すときは、`alpacawork automation versions --automation A1` で確認した `digest` を `--version <digest>` で渡します。

### 修正して新しい版を保存する

`automation get` で最新の `automation.hash` を確認し、`save` で新しい版を保存します。

```sh
alpacawork automation save --automation A1 --expected-hash <hash> --dir ./my-automation
```

保存した時点では稼働中の版は切り替わりません。手順 4〜6（プレビュー → テスト → 有効化）を実行すると新しい版に切り替わります。過去の版を最新版へ戻す場合は `alpacawork automation restore --automation A1 --expected-hash <hash> --version <digest>` を実行してから有効化します。
