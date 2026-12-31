# 自動化

自動化は、指定したきっかけ（トリガー）で動く小さなプログラムです。タスクの完了通知、毎週の集計、CI の失敗を受けた調査タスクの作成などに使います。

## 目的別の入口

| やりたいこと | 読むページ |
| --- | --- |
| 画面から言葉で頼んで自動化を作る | [はじめての自動化（チュートリアル）](tutorial.md) |
| 自分で `main.ts` を書いて CLI で登録する | [CLI での作成と更新](guides/cli-workflow.md) |
| 端末やシェルスクリプトから自動化を呼ぶ | [CLI・MCP からの実行](guides/cli-and-mcp.md) |
| 外の Node.js プログラムや CI から呼ぶ | [SDK のはじめ方](sdk/README.md) |

## リファレンスとガイド

### リファレンス

| 知りたいこと | ページ |
| --- | --- |
| `main.ts` の書式・`config`・`condition`・`run`・上限 | [プログラムの書式](reference/program.md) |
| トリガーの種類・`where` 条件・`event` の項目 | [トリガーと event](reference/triggers.md) |
| `aw`（context）の操作・戻り値・エラー | [context の操作](reference/context.md) |
| 自動化の CLI コマンドとオプション | [CLI コマンド](reference/cli.md) |
| 外部 SDK のクラス・関数・型・エラー | [SDK リファレンス](sdk/reference.md) |

### 用途別のガイド

| 知りたいこと | ページ |
| --- | --- |
| 自動化から AI に仕事を任せる方法を選ぶ | [AI に仕事を任せる](guides/ai-delegation.md) |
| CI や外部ツールから実行する方法を選ぶ・結果を追う | [外部からの実行](guides/external-calls.md) |
| AI ツール（MCP クライアント）から自動化を実行する | [CLI・MCP からの実行](guides/cli-and-mcp.md#mcp-からの実行) |
| HTTP 受信 URL（受信 Webhook）で実行する | [受信 Webhook（HTTP 受信 URL）](guides/incoming-webhook.md) |
| 外部の HTTPS サービスへ送信する（送信先登録・送信 Webhook） | [送信 Webhook（外部への送信）](guides/outgoing-webhook.md) |
| 別の PC や CI から alpacawork へ接続する | [リモート接続の設定](guides/remote-connection.md) |
| 自動化プログラムの全体例を見る | [見本のプログラム](guides/examples.md) |

## トリガーの種類

自動化を動かすきっかけは 9 種類あります。詳細は [トリガーと event](reference/triggers.md)、場面からの選び方は [動かしたい場面から選ぶ](reference/triggers.md#動かしたい場面から選ぶ) にあります。

| トリガー | `config.on.event` | 実行のきっかけ | 利用例 |
| --- | --- | --- | --- |
| [依頼](reference/triggers.md#依頼request) | `request` | タスクの AI に依頼が届いたとき | あなたの指示から決まりを拾う |
| [質問](reference/triggers.md#質問question) | `question` | AI が質問したとき、答えが出たとき、回答なしで終わったとき | AI から質問が来たら外部へ通知する |
| [報告](reference/triggers.md#報告report) | `report` | AI が途中や完了の報告をしたとき、成果を受け入れた・差し戻したとき | 差し戻しの理由を書き留める |
| [コメント](reference/triggers.md#コメントcomment) | `comment` | タスクにコメントが書かれたとき | 目印を付けたコメントを外部に送る |
| [返事](reference/triggers.md#返事reply) | `reply` | コーディネーターが返事したとき、作業者の結果が責任者に届いたとき | 返事の後で用語集を更新する |
| [AI の実行](reference/triggers.md#ai-の実行run) | `run` | タスクの AI の実行が始まった・終わったとき | 実行が失敗したらコメントを残す |
| [タスク](reference/triggers.md#タスクtask) | `task` | タスクが作成・完了・中止・保留・アーカイブされたときなど | 完了したら Slack に通知する |
| [定期実行](reference/triggers.md#定期実行schedule) | `schedule` | 指定した曜日・時刻になったとき | 毎週金曜の夕方に完了タスクをまとめる |
| [外部呼び出し](reference/triggers.md#外部呼び出しsignal) | `signal` | SDK・CLI・HTTP（受信 URL）・MCP から呼ばれたとき | CI の失敗から調査タスクを作成する |

## 渡る前に変える

`config.on` に `event` の代わりに `before` と書くと、依頼・返事・報告・質問・コメントが相手に渡る前に動きます。`run` が返した値が、元の値の代わりに渡ります。使えるのは `request`・`question`・`report`・`comment`・`reply` です。詳細は [渡る前の値（`before`）](reference/triggers.md#渡る前の値before)、全体例は [見本 5](guides/examples.md#見本-5-依頼に今の状況を足して渡す) にあります。
