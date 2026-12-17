# @alpacakit/alpacawork-sdk (beta)

Node.js SDK for [alpacawork](https://github.com/alpacakit/alpacawork): create and request tasks, wait for results, answer questions, read AI runs and coordinator context, and signal or inspect automations. Use this package in programs outside alpacawork; inside an automation’s `main.ts`, use the second argument `aw` instead of importing this package. This beta package may change its public interface between releases.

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
const key = `build-${process.env.GITHUB_RUN_ID}`;
const sent = await aw.automations.signal({ automationId: 'A1', key, data: { status: 'failed' } });
const { runs } = await aw.automations.runs.list({ automationId: 'A1', limit: 20 });
const run = runs.find(row => row.event.ref === sent.receipt.id);
if (run) {
  const { run: detail } = await aw.automations.runs.get({ automationId: 'A1', runNumber: run.number });
  console.log(detail.state, detail.summary);
}
```

For CI jobs that should only call one automation, use the issued hook URL instead:

```ts
import { sendHook } from '@alpacakit/alpacawork-sdk';

await sendHook({ url: process.env.ALPACAWORK_HOOK_URL!, key: 'ci-42', data: { status: 'failed' } });
```

## Client surface and errors

- `aw.tasks`: `create`, `request`, `createAndRequest`, `wait`, `answer`, `comment`, `stop`, `get`, `list`
- `aw.runs`: `get`
- `aw.coordinator`: `getContext`
- `aw.automations`: `list`, `get`, `signal`, `runs.list`, `runs.get`, `runs.stop`
- Read methods accept `{ timeoutMs?, abortSignal? }` (`RequestOptions`); write methods also accept `opId` (`WriteOptions`, 1–256 visible ASCII characters sent in `X-Alpacawork-Op-Id`; a UUID is generated when omitted). `tasks.wait` requires `{ timeoutMs, abortSignal? }` (`WaitOptions`).
- Writes whose outcome is unconfirmed automatically retry up to 3 attempts (250 ms and 1,000 ms delays within `timeoutMs`) with the same `opId` (or `Idempotency-Key` for `sendHook`) before throwing `AlpacaworkError` with `code: 'unknown_result'`. Pass the same `opId` and input to retry safely later.
- Constructor and `sendHook` URL validation failures throw `TypeError`. Call failures (including invalid arguments/options, nonexistent `projectId` as `'not_found'`, and HTTP 3xx redirects as `'invalid'`) throw `AlpacaworkError` with `code` (`'invalid' | 'not_found' | 'forbidden' | 'conflict' | 'limit' | 'temporary' | 'unknown_result' | 'timeout' | 'aborted'`), `operation`, `opId`, and `detail`.

The Japanese guides cover setup, permissions, all operations, examples, errors, and retries:

- External SDK: [docs/ja/automation/sdk/README.md](https://github.com/alpacakit/alpacawork/blob/main/docs/ja/automation/sdk/README.md) ([reference](https://github.com/alpacakit/alpacawork/blob/main/docs/ja/automation/sdk/reference.md))
- Automation context API (`agent.run`, `coordinator.run`, `folder.*`, etc.): [docs/ja/automation/reference/context.md](https://github.com/alpacakit/alpacawork/blob/main/docs/ja/automation/reference/context.md)
