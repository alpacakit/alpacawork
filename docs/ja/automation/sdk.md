# SDK（ベータ）

Node.js の外部プログラムや CI のスクリプトから alpacawork サーバーへ接続し、外部呼び出し（`signal`）の自動化の実行、自動化の一覧と詳細の取得、実行履歴と結果の読み取り、実行中の回の中止、受信 URL への送信を行うための SDK（`@alpacakit/alpacawork-sdk`）の使い方と仕様です。

このパッケージはベータ版です。公開する関数や型の形は今後変わりえます。

## 使う場所と権限

接続の入口は2つあります。権限の範囲で選びます。

| 入口 | 使う場所 | 必要な情報 | 権限の範囲 |
| --- | --- | --- | --- |
| `new AlpacaworkClient({ server })` | 手元のツールや信頼できる環境 | サーバーの URL（オリジン） | サーバーに届く環境から全 API を呼べる（認証なし） |
| `sendHook({ url, key, data })` | CI や権限を絞りたい外部サービス | 発行済みの受信 URL | 発行先の1つの自動化を呼び出すだけ |

認証機能はありません。サーバーの URL に届く環境からは、タスクや設定の変更を含め、alpacawork のすべての API を呼び出せます（CLI に `--server` を付けて使う場合と同じ権限です）。CI のジョブなど権限を絞りたい場所では、1つの自動化を呼ぶことしかできない受信 URL と `sendHook` だけを使います。

`AlpacaworkClient` と `sendHook` はどちらも、alpacawork と同じ PC か、非公開の HTTPS 接続を用意した別の PC から使えます。別の PC から接続する準備は [ネットワーク要件とリモート接続手順](external-calls.md#ネットワーク要件とリモート接続手順) にあります。

## インストール

```sh
npm install @alpacakit/alpacawork-sdk@beta
```

SDK を動かす側では Node.js 22 以上が必要です。型定義を含んでおり、本体の `alpacawork` パッケージは不要です。

## 最初の例: 呼び出して結果を読む

事前に、トリガーが外部呼び出し（`signal`）の自動化を作成して有効にしておきます（[作成から有効化までの手順](README.md#作成から有効化までの手順)）。自動化の ID（例 `A1`）は画面または `client.automations.list()` で調べます。

同じ PC で動いている alpacawork サーバー（既定は `http://127.0.0.1:5499`）へ自動化 `A1` の呼び出しを送り、対応する回の結果を読む例です。

```ts
import { AlpacaworkClient } from '@alpacakit/alpacawork-sdk';

const client = new AlpacaworkClient({ server: 'http://127.0.0.1:5499' });

// 1. 自動化を呼び出す（同じ出来事を送り直すときも同じ key を使う）
const key = 'build-42';
const sent = await client.automations.signal({
  automation: 'A1',
  key,
  data: { status: 'failed' },
});

if (sent.receipt.status === 'skipped') {
  console.log('受付時にスキップ:', sent.receipt.reasonKind);
  process.exit(0);
}

// 2. 対応する回を探す
const { runs } = await client.automations.runs.list({ automation: 'A1', limit: 20 });
let runNumber: number | null = null;

if (sent.receipt.status === 'accepted') {
  runNumber = runs.find(row => row.event.ref === sent.receipt.id)?.number ?? null;
} else {
  // coalesced のときは、送った key と各回の event.items[].key を照合する
  for (const row of runs) {
    if (row.event.kind !== 'signal') continue;
    const detail = await client.automations.runs.get({ automation: 'A1', number: row.number });
    if (detail.event?.kind === 'signal' && detail.event.items.some(item => item.key === key)) {
      runNumber = row.number;
      break;
    }
  }
}

if (runNumber === null) {
  console.error('履歴に対応する回が見つかりませんでした');
  process.exit(1);
}

// 3. 終了するまで待ち（終了すると finishedAt に時刻が入る）、結果を読む
for (;;) {
  const { run } = await client.automations.runs.get({ automation: 'A1', number: runNumber });
  if (run.finishedAt !== null) {
    console.log({ state: run.state, summary: run.summary, report: run.report, error: run.error });
    break;
  }
  await new Promise(resolve => setTimeout(resolve, 2000));
}
```

`sent.receipt.status` に応じた回の見方です。

- `accepted`: 受付と同時に回が作られるため、直後の `runs.list` で `event.ref` が `sent.receipt.id` と一致する回を探せます。受付後にスキップされて既存の履歴にまとまると、一致する行が残らないことがあります。
- `coalesced`: 待機中の回に今回の呼び出しがまとめられています。まとめられた呼び出しは1回分としてまとめて実行されるため、その回の状態や結果はまとめられた呼び出しすべてに共通です。`receipt.id` はまとめ先の `event.ref` とは異なるため、送った `key` と `runs.get` の `event.items[].key` を照合します。`items` に保持されるのは最新20件までのため、履歴から見つからないことがあります。
- `skipped`: 受付の時点でスキップされており、回は始まりません。`sent.receipt.reasonKind` で理由を確認します（1日の上限の `daily_limit` または有効期限切れの `automation_expired`）。

受付結果の仕様は [受付結果](incoming-webhook.md#受付結果)、対応する回の探し方の詳細は [呼び出しに対応する回の検索](external-calls.md#呼び出しに対応する回の検索) にあります。

## サーバーを指定する

`new AlpacaworkClient(options)` でクライアントを作ります。

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `server` | `string \| URL` | 必須 | サーバーのオリジン（スキーム・ホスト・必要ならポート） |
| `timeoutMs` | `number` | `65000` | 1回のメソッド呼び出しの制限時間（正の整数、ミリ秒。再送と待ち時間を含む） |
| `fetch` | `typeof globalThis.fetch` | グローバルの `fetch` | 通信に使う `fetch` 実装 |

- 同じ PC では `http://127.0.0.1:5499`（ポートを変更していればそのポート）を指定します。ループバック（`localhost`・`127.0.0.0/8`・`[::1]`）のみ `http:` を許可します。
- 別の PC から接続する場合は、`https://work.example.ts.net` のように `https:` のオリジンを指定します。ループバック以外の `http:` や、パス・クエリ・フラグメント・認証情報を含む URL は、送信前に `TypeError` になります。
- 環境変数 `ALPACAWORK_SERVER` は自動では読みません。環境変数から渡す場合は `server` に明示して渡します。
- リダイレクト（HTTP 3xx）は追いかけず、`AlpacaworkConnectionError`（`kind: 'redirected'`）になります。
- 検証済みのオリジンは `client.server` で参照できます。

`AlpacaworkClient` の各メソッドと `sendHook` の第2引数には、その呼び出しだけに効くオプション（`RequestOptions`）を渡せます。

| 項目 | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `abortSignal` | `AbortSignal` | なし | 呼び出しを中断するシグナル |
| `timeoutMs` | `number` | クライアントの `timeoutMs`（`sendHook` は `65000`） | 1回の呼び出しの制限時間（正の整数、ミリ秒） |

## 自動化を呼び出す

`client.automations.signal(input, options?)` で、有効な外部呼び出し（`signal`）の自動化へ呼び出しを送信します。`alpacawork automation signal` と同じ操作です。

```ts
const sent = await client.automations.signal({
  automation: 'A1',
  key: 'build-42',
  data: { status: 'failed' },
});
```

### 入力（`AutomationSignalInput`）

| 項目 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `automation` | `string` | 必須 | 自動化の ID（例 `A1`） |
| `key` | `string` | 任意 | 重複防止キー（1〜512文字）。自動化側では `event.items[].key` に渡る |
| `data` | [`Json`](README.md#json) | 任意 | 自動化へ渡す JSON（64 KiB まで、入れ子8段まで）。省略時は `null`。自動化側では `event.items[].data` に渡る |

### 戻り値（`AutomationSignalResult`）

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `automation` | `{ id: string; project: string \| null }` | 対象の自動化 ID とプロジェクト ID |
| `receipt.id` | `string` | 今回の呼び出しの UUID。`accepted` では開始された回の `event.ref` と一致する |
| `receipt.at` | `string` | 受付時刻（ISO 8601、UTC） |
| `receipt.status` | `'accepted' \| 'coalesced' \| 'skipped'` | 受付結果 |
| `receipt.reasonKind` | `string \| null` | `skipped` のときの理由。それ以外は `null` |
| `duplicate` | `boolean` | 同じキーの受付記録と一致して前の結果を返したとき `true` |

受付記録が残っている間に同じ `key` と同じ `data` で送ると新しい回は始まらず前の受付結果が返るため、新しく実行したいときは別の `key` を使います。`key` を省略しても SDK 内部の自動再送では二重になりませんが、呼び出しをまたいで送り直すときは重複を防げません。再送の可能性がある場合は、出来事ごとに一意で再送時に変わらない `key` を付けます。キーの選び方と重複照合・1分の受付上限の規則は [重複防止と上限](incoming-webhook.md#重複防止と上限) にあります。

## 受信 URL へ送る

`sendHook(input, options?)` は、`AlpacaworkClient` を作らずに発行済みの受信 URL へ JSON を送信する関数です。CI など、1つの自動化を呼ぶ権限だけを渡したい場所で使います。受信 URL の作成・再発行手順は [受信 Webhook（HTTP 受信 URL）](incoming-webhook.md) にあります。

```ts
import { sendHook } from '@alpacakit/alpacawork-sdk';

const delivered = await sendHook({
  url: process.env.ALPACAWORK_HOOK_URL!,
  key: `ci-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`,
  data: { status: 'failed' },
});

if (!delivered.automationEnabled) {
  console.log('自動化は無効です');
} else {
  console.log(delivered.result.receipt.status, delivered.result.duplicate);
}
```

### 入力（`SendHookInput`）

| 項目 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `url` | `string \| URL` | 必須 | 発行済みの受信 URL（`<オリジン>/hooks/<トークン>`）。他のパス、クエリ、フラグメント、認証情報、ループバック以外の `http:` は送信前に `TypeError` |
| `key` | `string` | 必須 | 重複防止キー（印刷可能な ASCII 1〜512文字、前後の空白なし）。`Idempotency-Key` ヘッダーで送信する。新しく実行したいときは別の値にする。規則外は送信前に `TypeError` |
| `data` | [`Json`](README.md#json) | 必須 | 自動化へ渡す JSON（64 KiB まで、入れ子8段まで）。自動化側では `event.items[].data` に渡る |

第2引数 `options`（`SendHookOptions`）には、`abortSignal`・`timeoutMs` に加えて `fetch` を指定できます。

### 戻り値（`SendHookResult`）

- 自動化が有効で受け付けた場合（HTTP `202`、再送の重複は `200`）: `{ automationEnabled: true, result: AutomationSignalResult }`。再送で前の受付結果が返った場合は `result.duplicate` が `true` です。
- 自動化が無効な場合（HTTP `204`）: `{ automationEnabled: false, result: null }`。何も受け付けていません。

同じ `key` で異なる `data` を送ると `AlpacaworkApiError`（`code: 'idempotency_conflict'`）になります。HTTP `408` と `429` は `AlpacaworkApiError`（`code: 'busy'`、`retry: 'later'`）として返ります。先に結果の分からない試行があった後に `204` が返った場合は、`AlpacaworkUnconfirmedWriteError` になります。

サーバーのリストア後は受信 URL のトークンが変わり、古い URL は `404` になります。受付記録の保持期間（対応する回の終了から7日）は [重複防止と上限](incoming-webhook.md#重複防止と上限)、HTTP ステータスの詳細は [HTTP ステータスコード](incoming-webhook.md#http-ステータスコード) にあります。

## 自動化の一覧と詳細を読む

`client.automations.list(input?, options?)` で一覧、`client.automations.get(input, options?)` で1件の詳細を取得します。

```ts
const { automations } = await client.automations.list({ under: 'P1' });
const { automation } = await client.automations.get({ automation: 'A1' });
```

- `automations.list`: `under?: string` にプロジェクト ID を渡すとそのプロジェクトに絞ります。省略すると全自動化を `{ automations: AutomationListEntry[] }` で返します。
- `automations.get`: `automation: string`（必須）を指定し、`{ automation: Automation }` を返します。

`AutomationListEntry` と `Automation` の主な項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `id`・`project`・`name` | `string` / `string \| null` / `string` | 自動化の ID、プロジェクト ID、名前 |
| `enabled`・`disabledReason` | `boolean` / `string \| null` | 有効か、無効になった理由 |
| `awaitingEnable`・`everEnabled` | `boolean` | 未有効の新しい版があるか、一度でも有効になったことがあるか |
| `nextAt` | `string \| null` | 次の予定時刻 |
| `hook` | `{ exists: boolean }` | 受信 URL が作成済みか |
| `pendingSignal` | `{ count: number; firstAt: string; lastAt: string } \| null` | 待機中の外部呼び出しのまとめ情報 |
| `lastRun` | `AutomationLastRun \| null` | 最後の実行の要約（`number`・`state`・`at`・`lastAt`・`httpStatus`・`tasks`。`get` では `event` も含む） |
| `latest`・`live` | `{ when, timezone }` / `AutomationVersionSummary`（`live` は `null` 可） | 保存した最新の版と有効な版（未有効なら `live` は `null`）。`get` では `digest`・`savedAt`・`facts.limits` も含む |

## 実行の履歴と結果を読む

`client.automations.runs.list(input?, options?)` で新しい順に履歴一覧を取得し、`client.automations.runs.get(input, options?)` で1回分の詳細とイベントを取得します。

```ts
const page = await client.automations.runs.list({ automation: 'A1', limit: 20 });
if (page.nextCursor !== null) {
  const nextPage = await client.automations.runs.list({
    automation: 'A1',
    limit: 20,
    cursor: page.nextCursor,
  });
}

const { run, event } = await client.automations.runs.get({ automation: 'A1', number: 1 });
```

### `runs.list` の入力（`AutomationRunListInput`）

| 項目 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `automation` | `string` | 任意 | 自動化 ID で絞り込む |
| `task` | `string` | 任意 | 作成したタスク ID で絞り込む |
| `under` | `string` | 任意 | プロジェクト ID で絞り込む |
| `limit` | `number` | 任意 | 取得件数（1〜200、既定 `50`） |
| `cursor` | `string` | 任意 | 前ページの `nextCursor` |

戻り値（`AutomationRunListResult`）は `{ runs: AutomationRunSummary[], nextCursor: string | null }` です。次ページがないとき `nextCursor` は `null` になります。

### `runs.get` の入力と戻り値

入力（`AutomationRunGetInput`）は `{ automation: string, number: number }`（どちらも必須）です。戻り値（`AutomationRunGetResult`）は `{ run: AutomationRun, event: AutomationEvent | null }` で、保持されているイベントがない場合 `event` は `null` になります。`event` のトリガーごとの項目は [トリガーと event](triggers.md) にあります。

`AutomationRun` で結果を読む主な項目です。

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `number`・`version` | `number` | 実行番号と、実行の状態が変わるたびに増える版番号（`runs.stop` の `expectedRunVersion` に渡す） |
| `state`・`phase` | `AutomationRunState` / `'trigger' \| 'run' \| 'stopping' \| null` | 実行の状態と現在の段階 |
| `finishedAt` | `string \| null` | 終了時刻。終了していなければ `null` |
| `summary`・`report` | `string \| null` | `run` が返した要約と詳細な報告 |
| `reasonKind`・`reason` | `string \| null` | スキップや中止の理由 |
| `trigger` | `{ run: boolean; reason: string } \| null` | `trigger` 関数の判定結果 |
| `error` | `AutomationRunError \| null` | 失敗時の `code`・`message`・`file`・`line` |
| `operations` | `AutomationRunOperation[]` | `context` の各操作の記録（`name`・`outcome`・`result`・`code`・`taskState` など） |
| `output` | `{ stream: 'stdout' \| 'stderr'; text: string }[]` | プログラムの標準出力・標準エラー |

`runs.list` の各行（`AutomationRunSummary`）には `report`・`operations`・`output` は含まれず、`automationId`・`tasks`・`httpStatus` が含まれます。`operations[].taskState` と `tasks[].state` は保留（`held`）を含む `TaskState | null` で、イベント内のタスク状態は `held` を含まない `TaskBaseState` です。

### 実行の状態

`run.state`（`AutomationRunState`）の値です。`finishedAt` が `null` でなければ、その回は終了しています。

| `state` | 意味 |
| --- | --- |
| `waiting` | 待機中 |
| `running` | 実行中 |
| `done` | 完了（`run` が正常に終了した。自動化が作成したタスクの成否は含まない） |
| `skipped` | スキップ（`trigger` が `run: false` を返した、上限に該当した、または動き出す前に中止した） |
| `failed` | 失敗（プログラムの例外、操作エラー、起動失敗、時間切れなどで終了した） |
| `stopped` | 中止（`run` の実行中に中止した、または操作上限に達した） |

## 実行を止める

`client.automations.runs.stop(input, options?)` で、待機中（`waiting`）または実行中（`running`）の回を中止します。

```ts
const { run } = await client.automations.runs.get({ automation: 'A1', number: 1 });
if (run.state === 'waiting' || run.state === 'running') {
  const stopped = await client.automations.runs.stop({
    automation: 'A1',
    number: run.number,
    expectedRunVersion: run.version,
  });
  console.log(stopped.run.state, stopped.run.phase);
}
```

入力（`AutomationRunStopInput`）は `automation: string`、`number: number`、`expectedRunVersion: number` の3つで、すべて必須です。戻り値（`AutomationRunStopResult`）は `{ automation: { id: string; project: string | null }, run: AutomationRun }` です。

実行が実際に動き出す前（`phase` が `run` になる前）に止めた場合、状態は `stopped` ではなく `skipped`（`reasonKind: 'cancelled'`）になります。`run` の実行中に止めた場合は `phase` が `stopping` に変わり、処理が終わると `state` が `stopped` になります。

`expectedRunVersion` には事前に読んだ `run.version` を渡します。サーバー側の `version` が変わっていた場合は `AlpacaworkApiError`（`code: 'conflict'`、`retry: 'reread'`）で拒否されます。最新の `run` を読み直してから判断します。

## 失敗したとき

送信前の入力検証で断る場合（`server` や `url` の形式違反、ループバック以外の `http:`、正の整数でない `timeoutMs`、`sendHook` の `key` の形式違反や JSON にできない `data` など）は、項目名を示した標準の `TypeError` を投げます。

呼び出し中の失敗はすべて `AlpacaworkRequestError` のサブクラスとして投げられます。すべての失敗に、次の行動を示す `retry` と、書き込みコマンドの操作 ID である `operationId`（読み取りと `sendHook` では `null`）が付きます。

| クラス | 起きるとき | 保存の可能性 | 主なプロパティ |
| --- | --- | --- | --- |
| `AlpacaworkRequestError` | すべての呼び出し失敗の基底クラス | サブクラスによる | `retry`、`operationId` |
| `AlpacaworkApiError` | サーバーが応答して拒否した（`sendHook` の `408`・`429` を含む） | なし | `status`、`code`、`reason`、`issues`、`detail` |
| `AlpacaworkConnectionError` | 読み取りや送信前の書き込みで、接続不能・応答なし・型と合わないまたは不正な応答・時間切れ・中断・リダイレクトが起きた | なし | `kind`（`AlpacaworkConnectionErrorKind`: `'unreachable' \| 'no_answer' \| 'invalid_answer' \| 'timeout' \| 'aborted' \| 'redirected'`）。`redirected`（と書き込み前確認の `invalid_answer`）は `retry: 'fix'`、それ以外は `retry: 'later'` |
| `AlpacaworkUnconfirmedWriteError` | 書き込みを送った後に結果が分からなくなった（応答切断・時間切れ・中断・alpacawork の形式でない応答や型と合わない成功応答・壊れた本文・`retry: 'check'`。後の試行が拒否された場合や `sendHook` で後から `204` が返った場合も含む） | あり | `retry`（常に `'check'`）、`operationId`、`cause`（最後の試行のエラー） |

`retry` の値に応じた対処です。

| `retry` | 対処 |
| --- | --- |
| `fix` | 入力や設定の誤り、リダイレクト、またはリストア後の不整合（`restore_changed`）などで拒否された。内容は保存されていない。原因を直してから呼び直す |
| `reread` | 対象の状態が変わった（`conflict`）か、同じキーに別の本文が登録済み（`idempotency_conflict`）。内容は保存されていない。最新の状態を読み直して判断する |
| `later` | 一時的な混雑（`busy`、`sendHook` の `408`・`429`）、接続不能（`unreachable`）や時間切れなどの通信失敗（`redirected` を除く）。内容は保存されていない。時間をおいて同じ内容で呼び直せる |
| `check` | `AlpacaworkUnconfirmedWriteError` のみで返る。保存されたか未確認のため、`AlpacaworkUnconfirmedWriteError` の対処（`operation get` や同じ `key` での再送）に従う |

```ts
import {
  AlpacaworkApiError,
  AlpacaworkConnectionError,
  AlpacaworkUnconfirmedWriteError,
} from '@alpacakit/alpacawork-sdk';

try {
  await client.automations.signal({ automation: 'A1', key: 'build-42', data: { status: 'failed' } });
} catch (error) {
  if (error instanceof AlpacaworkUnconfirmedWriteError) {
    console.error('保存結果が未確認:', error.operationId, error.cause);
  } else if (error instanceof AlpacaworkApiError) {
    console.error('サーバー拒否:', error.status, error.code, error.retry, error.issues);
  } else if (error instanceof AlpacaworkConnectionError) {
    console.error('通信エラー:', error.kind, error.retry);
  } else {
    throw error;
  }
}
```

`AlpacaworkUnconfirmedWriteError` が出たときの対処は操作ごとに決まっています。

- `automations.signal`: 最初の呼び出しで `key` を明示しており、受付記録が残っている間（対応する回の終了から7日以内、かつリストア前）は、同じ `key` と同じ `data` で呼び直すと二重になりません。`key` を省略した場合や、リストア後・保持期間の経過後は、先に実行履歴または CLI の `operation get` で結果を確認します。
  ```sh
  alpacawork --server https://work.example.ts.net operation get --op-id <operationId>
  ```
- `automations.runs.stop`: `automations.runs.get` で最新の状態を読み、まだ止まっていなければ新しい `run.version` で呼び直します。`operation get` でも確認できます。
- `sendHook`: 受付記録が残っている間は、同じ `url`・`key`・`data` で送り直せます。サーバーのリストア後や受付記録の保持期間を過ぎた後は、先に実行履歴で結果を確認します。

### 送り直しと重複

- 1回の呼び出しの中で、送った後に結果が分からなくなった場合のみ、初回を含め最大3回、全体の制限時間（既定 65 秒、1回の送信は最大 30 秒）の範囲で自動再送します（間隔は 250ms・1000ms）。`retry` が `fix`・`reread`・`later` のエラーは自動再送しません。
- `automations.signal` と `automations.runs.stop` の自動再送では、呼び出しごとに発行した同じ操作 ID と同じ本文を使うため二重になりません。`sendHook` は渡された `key` と同じ本文で再送します。
- 呼び出しをまたいで送り直す場合、`automations.signal`（最初の呼び出しで `key` を指定したとき）と `sendHook` は、受付記録が残っている間に同じ `key` と同じ `data` を渡せば二重になりません。リストア後や受付記録の保持期間を過ぎた後は、先に実行履歴を確認します。`automations.runs.stop` は `expectedRunVersion` の照合により二重に中止しません。
- リストアからの保護は1回の書き込みの中だけで、呼び出しをまたいでは保証しません。

## 関数と型の一覧

公開する値（クラスと関数）は `AlpacaworkClient`、`sendHook`、`AlpacaworkRequestError`、`AlpacaworkApiError`、`AlpacaworkConnectionError`、`AlpacaworkUnconfirmedWriteError` です。

| 関数 | 用途 | 入力の型 | 戻り値の型（`Promise` の中身） |
| --- | --- | --- | --- |
| `client.automations.list` | 自動化の一覧を取得する | `AutomationListInput`（省略可） | `AutomationListResult` |
| `client.automations.get` | 自動化の詳細を取得する | `AutomationGetInput` | `AutomationGetResult` |
| `client.automations.signal` | 外部呼び出しの自動化を呼ぶ | `AutomationSignalInput` | `AutomationSignalResult` |
| `client.automations.runs.list` | 実行履歴の一覧を取得する | `AutomationRunListInput`（省略可） | `AutomationRunListResult` |
| `client.automations.runs.get` | 実行の詳細とイベントを取得する | `AutomationRunGetInput` | `AutomationRunGetResult` |
| `client.automations.runs.stop` | 待機中・実行中の回を止める | `AutomationRunStopInput` | `AutomationRunStopResult` |
| `sendHook` | 発行済みの受信 URL へ送信する | `SendHookInput` | `SendHookResult` |

すべての入力・出力・イベント・エラーの型定義は、パッケージに含まれる型宣言ファイル（`dist/index.d.ts`）を参照してください。自動化の作成・有効化やタスクの操作はこの SDK には含まれていないため、CLI または MCP を使います。

## 対応する環境

- SDK を動かす環境は Node.js 22 以上（`>=22`）、ESM（`import`）専用です（alpacawork 本体のサーバーや CLI が求める Node.js の版とは別です）。CommonJS の `require` には対応していません。
- ブラウザからは使えません。alpacawork サーバーは異なる `Origin` からのリクエストを拒否します。
