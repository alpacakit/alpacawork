import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { automationPassAsWrittenResultSchema } from '@alpacawork/contract/automation';
import { automationPassViewSchema } from '@alpacawork/contract/automation-program';
import { taskHistoryWindowSchema } from '@alpacawork/contract/control';
import { historyCursor } from '@alpacawork/contract';
import { touch } from '@alpacawork/db';
import { bundleNowWrite } from '@alpacawork/backend/test-dist/automations/bundle-runtime.js';
import { add, append, before, given, passFor, recorded, requestOf, sender } from './automation-before.fixture.ts';
import { automationFlow, eventually } from './automation-flow.fixture.ts';

type Flow = Awaited<ReturnType<typeof automationFlow>>;
const read = async <T extends z.ZodType>(f: Flow, command: string, input: Record<string, string>, schema: T) => {
  const response = await fetch(new URL(`/api/commands/automation/pass/${command}?${new URLSearchParams(input)}`, f.url));
  assert.equal(response.status, 200, await response.clone().text());
  return schema.parse(await response.json());
};
const history = async (f: Flow, task: string, window: Record<string, string> = { mode: 'latest' }) => {
  const response = await fetch(new URL(`/api/task/history?${new URLSearchParams({ task, ...window })}`, f.url));
  assert.equal(response.status, 200, await response.clone().text());
  return taskHistoryWindowSchema.parse(await response.json());
};
const marks = async (f: Flow, task: string) => (await history(f, task)).passes ?? [];
const never = 'export const run = async event => { await new Promise(done => setTimeout(done, 25_000)); return event.value + " late"; };';
const asWritten = async (f: Flow, pass: string) => automationPassAsWrittenResultSchema.parse((await sender(f)('automation/pass/as-written', { pass })).body).asWritten;

test('a changed request is marked under its record, with what was written and what arrived', async t => {
  const f = await automationFlow(t, true);
  const adds = await add(f, 'Adds', before({ to: 'owner' }), append(' [checked]'));
  await add(f, 'Leaves alone', before({ to: 'owner' }), 'export const run = async event => event.value;');
  const seat = await f.requestWork(await f.task('Marked'));
  await given(f);
  const [mark, ...others] = await marks(f, seat.id);
  assert.equal(others.length, 0);
  assert.deepEqual({ ...mark, id: null, at: null, steps: mark!.steps.map(({ automation, outcome }) => [automation.id, outcome]) },
    { id: null, at: null, kind: 'request', title: null, record: requestOf(f, seat.runId), passing: false, changed: true, steps: [[adds.id, 'changed']] });
  const { written, arrived } = await read(f, 'get', { pass: mark!.id }, automationPassViewSchema);
  assert.equal(arrived, `${written} [checked]`);
});

test('words nothing changed carry no mark; an automation that failed is named with why', async t => {
  const f = await automationFlow(t, true);
  const quiet = await add(f, 'Leaves alone', before({ to: 'owner' }), 'export const run = async event => event.value;');
  const first = await f.requestWork(await f.task('Quiet'));
  await given(f);
  assert.deepEqual(await marks(f, first.id), []);
  await f.edit('disable', { automation: quiet.id, reason: 'Synthetic change' });
  const breaks = await add(f, 'Breaks', before({ to: 'owner' }), 'export const run = async event => { throw new Error("no"); };');
  const from = f.prompts.length, second = await f.requestWork(await f.task('Failed'));
  await given(f, from);
  const [mark] = await marks(f, second.id);
  assert.deepEqual([mark!.changed, mark!.steps.map(({ automation, outcome, run }) => [automation.id, outcome, run])], [false, [[breaks.id, 'failed', 1]]]);
});

test('the user passes a waiting request on as it was written', async t => {
  const f = await automationFlow(t, true);
  await add(f, 'Adds', before({ to: 'owner' }), append(' [checked]'));
  await add(f, 'Never ends', before({ to: 'owner' }), never);
  const seat = await f.requestWork(await f.task('Hurried'));
  const waiting = await eventually(() => passFor(f, requestOf(f, seat.runId)), pass => pass?.steps[0]?.outcome === 'changed' && pass.steps[1]!.run !== null);
  assert.deepEqual((await marks(f, seat.id)).map(({ passing, changed }) => [passing, changed]), [[true, false]]);
  assert.equal(await asWritten(f, waiting!.id), true);
  const prompt = await given(f);
  assert.ok(!prompt.includes('[checked]') && prompt.includes(String(waiting!.event.value)));
  assert.equal(await asWritten(f, waiting!.id), false, 'words that have arrived stay as they are');
  assert.deepEqual((await marks(f, seat.id)).map(({ passing, changed, steps }) => [passing, changed, steps.map(({ reasonKind }) => reasonKind)]),
    [[false, false, ['passed_as_written', 'passed_as_written']]]);
});

test('a comment still on its way is listed without a record, and recorded as written once passed on', async t => {
  const f = await automationFlow(t, true);
  await add(f, 'Never ends', recorded('comment', {}, { valueWithinSeconds: 60 }), never);
  const task = await f.task('Commented'), sent = sender(f)('task/comment', { task: task.id, title: 'Noted', description: 'As written', expectedTaskHash: (await f.get(task.id)).hash });
  const [waiting] = await eventually(() => marks(f, task.id), found => found.length > 0);
  assert.deepEqual([waiting!.record, waiting!.passing, waiting!.title], [null, true, 'Noted']);
  assert.equal(await asWritten(f, waiting!.id), true);
  const { opId, status } = await sent;
  assert.equal(status, 200);
  const [mark] = await marks(f, task.id);
  assert.deepEqual([mark!.record, mark!.changed, mark!.steps.map(step => step.reasonKind)], [opId, false, ['passed_as_written']]);
});

test('marks come with the records of the page, however long before them their words set out', async t => {
  const f = await automationFlow(t);
  const adds = await add(f, 'Adds', recorded('comment', {}), "export const run = async event => ({ ...event.value, title: event.value.title + '!' });");
  const task = await f.task('Paged');
  const ids: string[] = [];
  for (const title of ['One', 'Two', 'Three']) {
    const { opId, status } = await sender(f)('task/comment', { task: task.id, title, expectedTaskHash: (await f.get(task.id)).hash });
    assert.equal(status, 200);
    ids.push(opId);
  }
  bundleNowWrite(f.root, db => {
    db.prepare("UPDATE automation_passes SET at='2020-01-01T00:00:00.000Z'").run();
    touch(db, { kind: 'automation_pass', id: 'all' });
  });
  const whole = await history(f, task.id);
  assert.deepEqual(new Set(whole.passes!.map(({ record }) => record)), new Set(ids));
  assert.deepEqual(whole.passes!.map(({ changed, steps }) => [changed, steps[0]!.automation.id]), ids.map(() => [true, adds.id]));
  const place = whole.events.findIndex(({ id }) => id === ids[1]);
  const older = await history(f, task.id, { mode: 'older', before: historyCursor(whole.events[place - 1]!), limit: '1' });
  assert.deepEqual(older.passes!.map(({ record }) => record), [ids[1]]);
});

test('a screen hears of words once their record is there, or once the command wrote none', async t => {
  const f = await automationFlow(t);
  await add(f, 'Adds', recorded('comment', {}), "export const run = async event => { await new Promise(done => setTimeout(done, 1_000)); return { ...event.value, title: event.value.title + '!' }; };");
  const task = await f.task('Heard');
  const version = async () => (await history(f, task.id)).sourcePv;
  const send = async (title: string) => sender(f)('task/comment', { task: task.id, title, expectedTaskHash: (await f.get(task.id)).hash });
  // A record written meanwhile makes the first command's hash old: it writes nothing, and its words leave the screen.
  const first = send('First');
  await eventually(() => marks(f, task.id), found => found.length === 1);
  await sender(f)('task/update', { task: task.id, title: 'Heard again', expectedTaskHash: (await f.get(task.id)).hash });
  const before = await version();
  assert.equal((await first).status, 409);
  await eventually(version, now => now > before);
  assert.deepEqual(await marks(f, task.id), []);
});
