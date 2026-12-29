/** Changed words reach whichever AI gets the request: one already at work, or the next one after a limit. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { automationProgramViewSchema } from '@alpacawork/contract/automation-program';
import { bundleNowRead } from '@alpacawork/backend/test-dist/automations/bundle-runtime.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { append, before } from './automation-before.fixture.ts';
import { bundle } from './automation-flow.fixture.ts';
import { commandFetch } from './helpers/command-fetch.ts';
import { assignResponsible, currentTaskHash, seedFixtureTask } from './helpers/control-fixture.ts';
import { writeFixtureAgentConfig } from './helpers/model-rules-fixture.ts';
import { receipts, setup, until } from './runs-runtime.fixture.ts';

async function delivery(t: TestContext) {
  const h = await setup(t);
  h.pauseProjection();
  writeFixtureAgentConfig(join(h.root, 'config.yaml'), h.config,
    { tasks: [{ agent: 'claude', values: {} }, { agent: 'codex', values: {} }] }, { aliasDuplicateObjects: false });
  const task = seedFixtureTask(h.root, h.taskId, 'Synthetic delivery'), placement = await assignResponsible(h.root, task, 'claude');
  const service = new TaskRequestService(h.root), person = { kind: 'human' } as const;
  const app = await startServer(h.root, 0);
  const close = async () => {
    await app.close();
    // Materialized bundle directories are read-only while serving.
    const cache = join(h.root, '.automations');
    if (existsSync(cache)) for (const entry of readdirSync(cache, { recursive: true, withFileTypes: true }))
      if (entry.isDirectory()) chmodSync(join(entry.parentPath, entry.name), 0o700);
  };
  const edit = async (command: string, input: object) => {
    const response = await commandFetch(new URL(`/api/commands/automation/${command}`, app.url),
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return automationProgramViewSchema.parse(body.automation);
  };
  const change = async (words = append('\n[marked]')) => {
    const draft = await edit('new', { name: 'Marks', reason: 'Synthetic setup', files: bundle(before({ to: 'owner' }), `/** Marks the words. */\n${words}`) });
    await edit('enable', { automation: draft.id, expectedHash: draft.hash, reason: 'Synthetic setup' });
  };
  const ask = async (plan: object) => {
    const admitted = await service.request({ task: task.id, opId: randomUUID(), body: JSON.stringify(plan),
      expectedTaskHash: currentTaskHash(h.root, task.id), expectedPlacementRevision: placement.revision }, person, person);
    if (admitted.outcome.kind !== 'request_accepted') throw new Error('Task request must be accepted');
    return h.store.get(admitted.outcome.request.runId)!;
  };
  const prompt = (run: string) => bundleNowRead(h.root, db => String(db.prepare('SELECT prompt FROM runs WHERE id=?').get(Number(run.slice(1)))!.prompt));
  const read = async (run: string, kind: string) => (await (await commandFetch(new URL(`/api/commands/run/get?run=${run}&kind=${kind}`, app.url))).json()) as
    { files: { kind: string; text: string }[] };
  return { ...h, close, change, ask, prompt, read };
}
const marked = /\n\[marked\]\n\[alpacawork\] Automation A\d+ "Marks" changed the text above[^\n]*alpacawork run get --run (R\d+) --kind request_original/;

test('the next AI after a limit gets the words as they were changed once, and the original can be read', async t => {
  const f = await delivery(t);
  try {
    await f.change();
    const plan = { sessionLimit: true, output: 'Carried on' }, first = await f.ask(plan);
    const stopped = await f.waitState(first, 'failed');
    const next = await f.waitState(f.store.get((stopped as { supersededBy?: string }).supersededBy!)!, 'succeeded');
    assert.equal(next.agent, 'codex');
    const given = receipts(f.root).find(item => item.pid === next.pids.agent)!.prompt;
    assert.match(given, marked);
    assert.equal(given.split('[marked]').length, 2, 'the words are changed once');
    const { files } = await f.read(marked.exec(given)![1]!, 'request_original');
    assert.deepEqual(files.map(file => [file.kind, file.text]), [['request_original', JSON.stringify(plan)]]);
  } finally { await f.close(); }
});

test('words sent to an AI at work are changed before it takes them', async t => {
  const f = await delivery(t);
  try {
    const first = await f.ask({ gate: f.gate('first'), receiveJoined: true });
    await f.waitState(first, 'running');
    await until(() => receipts(f.root).some(item => item.branch === 'agent'), 'the first words are taken');
    await f.change();
    const second = await f.ask({ output: 'Joined' });
    await f.waitState(second, 'joined');
    assert.match(f.prompt(second.id), marked);
    const taken = bundleNowRead(f.root, db => String(db.prepare("SELECT text FROM run_commands WHERE type='input'").get()!.text));
    assert.match(taken, /\[marked\]/);
    f.release('first');
    await f.waitState(first, 'succeeded');
  } finally { await f.close(); }
});

test('words sent later to an AI at work wait for the ones still on their way', async t => {
  const f = await delivery(t);
  try {
    const first = await f.ask({ gate: f.gate('first'), receiveJoined: true });
    await f.waitState(first, 'running');
    await until(() => receipts(f.root).some(item => item.branch === 'agent'), 'the first words are taken');
    await f.change(`export const run = async event => { if (event.value.includes('Slow')) await new Promise(done => setTimeout(done, 1_500)); return event.value + '\\n[marked]'; };`);
    const slow = await f.ask({ output: 'Slow' }), quick = await f.ask({ output: 'Quick' });
    await f.waitState(slow, 'joined');
    await f.waitState(quick, 'joined');
    const taken = bundleNowRead(f.root, db => db.prepare("SELECT text FROM run_commands WHERE type='input' ORDER BY seq").all().map(row => /"output":"(\w+)"/.exec(String(row.text))![1]));
    assert.deepEqual(taken, ['Slow', 'Quick']);
    f.release('first');
    await f.waitState(first, 'succeeded');
  } finally { await f.close(); }
});
