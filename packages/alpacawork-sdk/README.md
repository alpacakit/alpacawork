# @alpacakit/alpacawork-sdk (beta)

Call [alpacawork](https://github.com/alpacakit/alpacawork) automations from Node.js: signal them, read their runs, and stop a run. This beta package may change its public interface between releases.

```sh
npm install @alpacakit/alpacawork-sdk@beta
```

Node.js 22 or later is required. The package has no runtime dependencies.

```ts
import { AlpacaworkClient } from '@alpacakit/alpacawork-sdk';

const client = new AlpacaworkClient({ server: 'http://127.0.0.1:5499' });
const key = `build-${process.env.GITHUB_RUN_ID}`;
const sent = await client.automations.signal({ automation: 'A1', key, data: { status: 'failed' } });
const { runs } = await client.automations.runs.list({ automation: 'A1', limit: 20 });
const run = runs.find(row => row.event.ref === sent.receipt.id);
if (run) {
  const { run: detail } = await client.automations.runs.get({ automation: 'A1', number: run.number });
  console.log(detail.state, detail.summary);
}
```

For CI jobs that should only call one automation, use the issued hook URL instead:

```ts
import { sendHook } from '@alpacakit/alpacawork-sdk';

await sendHook({ url: process.env.ALPACAWORK_HOOK_URL!, key: 'ci-42', data: { status: 'failed' } });
```

The Japanese guide covers setup, the hook URL, every function, errors and retries: [docs/ja/automation/sdk.md](https://github.com/alpacakit/alpacawork/blob/main/docs/ja/automation/sdk.md).
