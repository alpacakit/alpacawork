# 自動化

自動化は、指定したきっかけ（トリガー）で動く小さなプログラムです。タスクの完了通知、毎週の完了タスクの集計、CI の失敗を受けた調査タスクの作成などに使います。

画面の入力欄から言葉で依頼すると、コーディネーターが下書きを作成します。自分で TypeScript / JavaScript を書いて CLI から登録することもできます。

## 目的別の目次

| 目的 | 読むページ |
| --- | --- |
| 画面から初めて自動化を作り、試して有効にする | [はじめての自動化（チュートリアル）](tutorial.md) |
| `main.ts` の書式・`config`・`condition`・`run`・上限を引く | [プログラムの書式](reference/program.md) |
| トリガーの種類・`where` 条件・`event` の項目を引く | [トリガーと event](reference/triggers.md) |
| `aw`（context）の操作・戻り値・エラーを引く | [context の操作](reference/context.md) |
| 自動化の CLI コマンドとオプションを引く | [CLI コマンド](reference/cli.md) |
| 自分でプログラムを書いて CLI で登録・テスト・更新する | [CLI での作成と更新](guides/cli-workflow.md) |
| 自動化から AI に仕事を任せる方法を選ぶ | [AI に仕事を任せる](guides/ai-delegation.md) |
| CI や外部ツールから自動化を実行する方法を選ぶ・結果を追う | [外部からの実行](guides/external-calls.md) |
| CLI・MCP から自動化を実行する | [CLI・MCP からの実行](guides/cli-and-mcp.md) |
| HTTP 受信 URL（受信 Webhook）で実行する | [受信 Webhook（HTTP 受信 URL）](guides/incoming-webhook.md) |
| 外部の HTTPS サービスへ送信する（送信先登録・送信 Webhook） | [送信 Webhook（外部への送信）](guides/outgoing-webhook.md) |
| 別の PC や CI から alpacawork へ接続する準備をする | [リモート接続の設定](guides/remote-connection.md) |
| 自動化プログラムの全体例を見る | [見本のプログラム](guides/examples.md) |
| 外部の Node.js プログラムから SDK（ベータ）を使う | [SDK のはじめ方](sdk/README.md) / [SDK リファレンス](sdk/reference.md) |

## トリガーの種類

自動化を実行するきっかけは 6 種類あります。各トリガーの絞り込み条件（`where`）と `event` の詳細は [トリガーと event](reference/triggers.md)、「最初に始まったとき」「質問に答えたとき」などの場面からの選び方は [動かしたい場面から選ぶ](reference/triggers.md#動かしたい場面から選ぶ) にあります。

| トリガー | `config.on.event` | 実行のきっかけ | 利用例 |
| --- | --- | --- | --- |
| [定期実行](reference/triggers.md#定期実行schedule) | `schedule` | 指定した曜日・時刻になったとき | 毎週金曜の夕方に完了タスクをまとめる |
| [状態変更](reference/triggers.md#状態変更taskstate_changed) | `task.state_changed` | タスクの状態が変わったとき | 完了したら Slack に通知する |
| [指示・質問](reference/triggers.md#指示質問taskmessage) | `task.message` | タスクに指示・質問・AI の作業報告・回答・受け入れ・差し戻しが届いたとき | AI から質問が来たら外部へ通知する |
| [タスクの変化](reference/triggers.md#タスクの変化taskchanged) | `task.changed` | タスクが作成・保留・保留の解除・アーカイブ・復元されたとき、質問が回答なしで終わったとき | アーカイブしたタスクの記録を外部に残す |
| [AI の実行](reference/triggers.md#ai-の実行runstate_changed) | `run.state_changed` | タスクに紐づく AI の実行が開始または終了したとき | 実行が失敗したらコメントを残す |
| [外部呼び出し](reference/triggers.md#外部呼び出しsignal) | `signal` | SDK・CLI・HTTP（受信 URL）・MCP から呼ばれたとき | CI の失敗から調査タスクを作成する |
