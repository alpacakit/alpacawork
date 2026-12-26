# @alpacakit/alpacawork-sdk (beta)

Node.js SDK for [alpacawork](https://github.com/alpacakit/alpacawork): create and request tasks, wait for results, answer questions, read AI runs and coordinator context, read and change the time zone and display language, and signal or inspect automations. Use this package in programs outside alpacawork; inside an automation’s `main.ts`, use the second argument `aw` instead of importing this package. This beta package may change its public interface between releases.

```sh
npm install @alpacakit/alpacawork-sdk@beta
```

Node.js 22 or later (ESM only) is required. The package has no runtime dependencies.

Find the local server URL (with port) with `alpacawork status`, and project IDs (such as `P1`) with `alpacawork task list --kind project`.

## Tasks and AI runs

```ts
import { AlpacaworkClient } from '@alpacakit/alpacawork-sdk';

const aw = new AlpacaworkClient({ server: 'http://127.0.0.1:5499' });

const { taskId } = await aw.tasks.createAndRequest({
  projectId: 'P1',
  title: 'Explain the failing tests on main',
  instruction: 'Run the quick tests on main and report which fail and why.',
  // Optional: omit `ai` to use the workspace default AI stack, or pass an `Ai` object / `readonly Ai[]` fallback list.
  ai: { agent: 'claude', model: 'sonnet', effort: 'high' },
});

for (;;) {
  const { task } = await aw.tasks.wait({ taskId }, { timeoutMs: 30 * 60_000 });
  if (task.waitingFor === 'answer' && task.question !== null) {
    await aw.tasks.answer({ questionId: task.question.id, answer: 'Decide yourself and proceed.' });
    continue;
  }
  if (task.state !== 'done' && task.waitingFor !== 'review') {
    throw new Error(`${task.id} ended in ${task.state} (${task.lastRun?.reason ?? 'no reason'})`);
  }
  console.log(task.report?.title, task.report?.description);
  if (task.lastRun !== null) {
    const { run } = await aw.runs.get({ runId: task.lastRun.id });
    if (run.replyStatus === 'present') console.log(run.reply);
  }
  break;
}
```

## Automations and hook URLs

```ts
import { AlpacaworkClient } from '@alpacakit/alpacawork-sdk';

const aw = new AlpacaworkClient({ server: 'http://127.0.0.1:5499' });
const key = `build-${process.env.GITHUB_RUN_ID ?? '42'}`;
const sent = await aw.automations.signal({ automationId: 'A1', key, data: { status: 'failed' } });

if (sent.receipt.status === 'skipped') {
  console.error('Skipped at receipt:', sent.receipt.reasonKind, `(run #${sent.receipt.runNumber})`);
} else {
  const { run } = await aw.automations.runs.wait(
    { automationId: 'A1', runNumber: sent.receipt.runNumber },
    { timeoutMs: 10 * 60_000 },
  );
  console.log(run.state, run.summary, run.report);
}
```

Resending with the same `key` and `data` returns the original `receipt.runNumber`. Skipped runs on the same day with the same reason may be folded into an earlier skipped run: you can still pass the received `receipt.runNumber` to `automations.runs.get` or `automations.runs.wait`, which returns the folded run (so the returned `run.number` may differ from `receipt.runNumber`, with an incremented `count`, and `run.event` / `event` belong to the folded run).

To keep CI configuration limited to one issued hook URL without constructing a client, use `sendHook` (the hook URL can only trigger that one automation, though it does not restrict network access to the server itself):

```ts
import { sendHook } from '@alpacakit/alpacawork-sdk';

const delivered = await sendHook({
  url: process.env.ALPACAWORK_HOOK_URL!,
  key: 'ci-42',
  data: { status: 'failed' },
});

if (!delivered.automationEnabled) {
  console.log('Automation is disabled');
} else {
  console.log(
    delivered.result.receipt.status,
    delivered.result.receipt.runNumber,
    delivered.result.duplicate,
  );
}
```

## Coordinator context

External clients can read the open coordinator conversation's memo and subsequent user messages (read-only; running the coordinator AI via `coordinator.run` is only available inside an automation's `context`):

```ts
import { AlpacaworkClient, type CoordinatorContext } from '@alpacakit/alpacawork-sdk';

const aw = new AlpacaworkClient({ server: 'http://127.0.0.1:5499' });
const ctx: CoordinatorContext = await aw.coordinator.getContext();
console.log(ctx.memo?.text ?? null, ctx.messages.length, ctx.truncated);
```

## Settings

Read or change the user's time zone and display language. Omitted settings stay as they are, and both are returned as saved:

```ts
import { AlpacaworkClient } from '@alpacakit/alpacawork-sdk';

const aw = new AlpacaworkClient({ server: 'http://127.0.0.1:5499' });
const { timezone, language } = await aw.settings.get();
console.log(timezone, language); // Asia/Tokyo ja
await aw.settings.set({ timezone: 'America/Los_Angeles' });
```

## Client surface and errors

- `aw.server`: validated server origin (`readonly string`)
- `aw.tasks`: `create`, `request`, `createAndRequest`, `wait`, `answer`, `comment`, `stop`, `get`, `list`
- `aw.runs`: `get` (`RunDetail` narrows `reply: string` when `replyStatus === 'present'`)
- `aw.coordinator`: `getContext` (type `Coordinator` → [`CoordinatorContext`](https://github.com/alpacakit/alpacawork/blob/main/docs/ja/automation/reference/context.md#coordinatorcontext))
- `aw.settings`: `get`, `set` (type `Settings`; `timezone` is an IANA name and `language` is one of `en`, `ja`, `zh-CN`, `es`, `pt-BR`)
- `aw.automations`: `list`, `get`, `signal`, `runs.list`, `runs.get`, `runs.wait`, `runs.stop`
- Default call budget is `65000` ms (each HTTP attempt is capped at `30000` ms). Read methods accept `{ timeoutMs?, abortSignal? }` (`RequestOptions`); write methods also accept `opId` (`WriteOptions`, 1–256 visible ASCII characters sent in `X-Alpacawork-Op-Id`; a UUID is generated when omitted). `tasks.wait` and `automations.runs.wait` require `{ timeoutMs, abortSignal? }` (`WaitOptions`) and keep polling across `temporary` errors and single-attempt timeouts until `timeoutMs`.
- Optional properties on both input types and option types (`AlpacaworkClientOptions`, `RequestOptions`, `WriteOptions`, `WaitOptions`, `SendHookOptions`) accept `undefined` (`?: T | undefined`), so callers using `exactOptionalPropertyTypes: true` can pass variables like `{ cursor }` or `{ timeoutMs, abortSignal }` directly.
- Writes whose outcome is unconfirmed (disconnects, post-send timeouts, or unreadable responses such as HTML/empty `503`) automatically retry up to 3 attempts (250 ms and 1,000 ms delays within `timeoutMs`) with the same `opId` (or `Idempotency-Key` for `sendHook`) before throwing `AlpacaworkError` with `code: 'unknown_result'`. Clear server refusals (such as structured problem responses without `retry: 'check'`, or HTTP `408`/`429` on `sendHook`) are not retried. Pass the same `opId` and input to retry safely later.
- `new AlpacaworkClient` validation failures (invalid `server`, `timeoutMs`, or non-function `fetch`) and `sendHook` non-object `input` / invalid `url` throw `TypeError`. Call failures — including invalid arguments/options, non-JSON or over-nested values (`NaN`, `Infinity`, `BigInt`, functions, symbols, circular references, JSON values nested deeper than 64 levels in write inputs such as task `data`, or 8 levels for signal `data` in `automations.signal` / `sendHook` (counting the value's own top-level array/object as level 1, not the enclosing input object; direct HTTP, CLI, and MCP requests are also rejected by input validation (HTTP 400, CLI exit code 2, or an MCP tool error with `isError: true`) with `error.code` `'invalid_input'` or `'too_deep'` depending on the path and depth, so treat both as input errors), non-plain objects, `undefined` in arrays, extra non-element properties on arrays (such as `Object.assign([1], { extra: 1 })`), or `data: undefined` in `sendHook`), invalid `sendHook` `fetch`, HTTP 3xx redirects (`'invalid'`), and missing targets (`'not_found'`) — throw `AlpacaworkError` with readonly `code` (`'invalid' | 'not_found' | 'forbidden' | 'conflict' | 'limit' | 'temporary' | 'unknown_result' | 'timeout' | 'aborted'`), `operation`, `opId` (`null` for reads, `sendHook`, and errors raised before the write was sent), and `detail`.

The Japanese guides cover setup, permissions, all operations, examples, errors, and retries:

- External SDK: [docs/ja/automation/sdk/README.md](https://github.com/alpacakit/alpacawork/blob/main/docs/ja/automation/sdk/README.md) ([reference](https://github.com/alpacakit/alpacawork/blob/main/docs/ja/automation/sdk/reference.md))
- Automation context API (`agent.run`, [`coordinator.run`](https://github.com/alpacakit/alpacawork/blob/main/docs/ja/automation/reference/context.md#coordinatorrun), `folder.*`, etc.): [docs/ja/automation/reference/context.md](https://github.com/alpacakit/alpacawork/blob/main/docs/ja/automation/reference/context.md)
