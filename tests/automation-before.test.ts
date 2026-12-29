import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { performance } from 'node:perf_hooks';
import type { AutomationConfig } from '@alpacawork/contract/automation-program';
import { coordinatorSnapshotSchema } from '@alpacawork/contract/coordinator';
import { bundleNowRead } from '@alpacawork/backend/test-dist/automations/bundle-runtime.js';
import { passOf } from '@alpacawork/backend/test-dist/automations/passes.js';
import { add, append, before, given, passFor, requestOf } from './automation-before.fixture.ts';
import { automationFlow, bundle, eventually } from './automation-flow.fixture.ts';

test('a request goes through its automations in order, and the AI is told what changed', async t => {
  const f = await automationFlow(t, true);
  await add(f, 'First', before({ to: 'owner' }), append(' [one]'));
  await add(f, 'Second', before({ to: 'owner' }), append(' [two]'));
  await add(f, 'Not for this', before({ to: 'member' }), append(' [member]'));
  const seat = await f.requestWork(await f.task('Ordered'));
  const prompt = await given(f);
  assert.match(prompt, /Do the work \[one\] \[two\]\n\[alpacawork\] Automations A\d+ "First", A\d+ "Second" changed the text above/);
  assert.equal(prompt.split('changed the text above').length, 2);
  assert.doesNotMatch(prompt, /\[member\]/);
  const ref = requestOf(f, seat.runId), pass = passFor(f, ref)!;
  assert.deepEqual([pass.state, pass.value, pass.event.value], ['passed', 'Do the work [one] [two]', 'Do the work']);
  assert.deepEqual(pass.steps.map(step => step.outcome), ['changed', 'changed']);
});

test('a request that comes back as it was carries no note', async t => {
  const f = await automationFlow(t, true);
  await add(f, 'Same', before({}), 'export const run = async event => event.value;');
  await f.requestWork(await f.task('Unchanged'));
  const prompt = await given(f);
  assert.match(prompt, /Do the work/);
  assert.doesNotMatch(prompt, /changed the text above/);
});

test('requests go through the same automation side by side', async t => {
  const f = await automationFlow(t, true);
  await add(f, 'Slow', before({}), 'export const run = async event => { await new Promise(done => setTimeout(done, 1_500)); return event.value + " [ok]"; };');
  const tasks = [await f.task('One'), await f.task('Two'), await f.task('Three')];
  const started = performance.now();
  const seats = await Promise.all(tasks.map(task => f.requestWork(task)));
  await eventually(() => seats.map(seat => passFor(f, requestOf(f, seat.runId))?.state), states => states.every(state => state === 'passed'));
  assert.ok(performance.now() - started < 4_400, 'three values must not wait for one another');
});

test('a change that outlives the value it returned does not hold the AI', async t => {
  const f = await automationFlow(t, true);
  const slow = await add(f, 'Goes on', before({}), `import { setTimeout as wait } from 'node:timers/promises';
export const run = async event => { void wait(3_000); return event.value + ' [ok]'; };`);
  await f.requestWork(await f.task('Background'));
  assert.match(await given(f), /Do the work \[ok\]/);
  const row = await eventually(() => f.runs(slow.id), runs => runs.length === 1);
  assert.equal(row[0]!.phase, 'background');
  await eventually(() => f.runs(slow.id), runs => runs[0]!.phase === null && runs[0]!.state === 'done');
});

test('the words of an answer change where the woken owner reads them', async t => {
  const f = await automationFlow(t);
  await add(f, 'Answers', { on: { before: 'question', where: { action: 'answered' } }, timezone: 'UTC', limits: { perDay: 5 } } as AutomationConfig, append(' [checked]'));
  const seat = await f.work(await f.task('Asks'));
  const question = await f.ask(seat);
  f.end(seat);
  const answered = await f.answer(seat.id, question);
  assert.equal(answered.outcome.kind, 'answered');
  const pass = await eventually(() => bundleNowRead(f.root, db => {
    const row = db.prepare("SELECT ref FROM automation_passes WHERE kind='question'").get();
    return row ? passOf(db, 'delivery', String(row.ref)) : null;
  }), value => value?.state === 'passed');
  assert.deepEqual([pass!.event.value, pass!.value], ['This way', 'This way [checked]']);
  const prompt = await eventually(() => f.store(runs => String(runs.connection.prepare('SELECT prompt FROM runs ORDER BY id DESC LIMIT 1').get()!.prompt)),
    text => text.includes('[checked]'));
  assert.match(prompt, /This way \[checked\]\n\[alpacawork\] Automation A\d+ "Answers" changed the text above/);
});

test('what sends a result back changes like a request does', async t => {
  const f = await automationFlow(t);
  await add(f, 'Sent back', { on: { before: 'report', where: { action: 'sent_back' } }, timezone: 'UTC', limits: { perDay: 5 } } as AutomationConfig, append(' [checked]'));
  const task = await f.task('Reviewed', { userRequested: true }), seat = await f.work(task);
  await f.report(seat, 'done');
  f.end(seat);
  const again = await f.requestWork(task);
  const pass = await eventually(() => passFor(f, requestOf(f, again.runId)), value => value?.state === 'passed');
  assert.deepEqual([pass!.event.kind, pass!.event.action, pass!.value], ['report', 'sent_back', 'Do the work [checked]']);
});

test("the user's words to the coordinator change on their way, and stay as written on the screen", async t => {
  const f = await automationFlow(t, true);
  const draft = await f.edit('new', { name: 'Chat', reason: 'Synthetic setup',
    files: bundle(before({ to: 'coordinator' }), `/** Changes the words. */\n${append(' [checked]')}`) });
  await f.enable(draft);
  const snapshot = async () => coordinatorSnapshotSchema.parse(await (await fetch(new URL('/api/coordinator', f.url))).json()).conversation;
  const id = randomUUID();
  const sent = await fetch(new URL('/api/coordinator/messages', f.url), { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ conversationId: (await snapshot()).id, id, text: 'What is left?', attachments: [] }) });
  assert.equal(sent.status, 200, await sent.clone().text());
  assert.match(await given(f), /What is left\? \[checked\]\n\[alpacawork\] Automation A\d+ "Chat" changed the text above/);
  const turn = await eventually(async () => (await snapshot()).turns.find(each => each.id === id), each => each?.status === 'succeeded');
  assert.equal(turn!.ask, 'What is left?');
});

test('changed texts that no longer fit one prompt together do not all go in, and the one left out says so', async t => {
  const f = await automationFlow(t);
  const long = `export const run = async event => event.value + 'x'.repeat(140 * 1024);`;
  await add(f, 'Long', { on: [{ before: 'question', where: { action: 'answered' } }, { before: 'request' }], timezone: 'UTC', limits: { perDay: 5 } } as AutomationConfig, long);
  const task = await f.task('Asks'), seat = await f.work(task), question = await f.ask(seat);
  const passes = () => bundleNowRead(f.root, db => db.prepare('SELECT ref FROM automation_passes ORDER BY at').all().map(({ ref }) => passFor(f, String(ref))!));
  const before = passes().length;
  await f.answer(seat.id, question);
  await f.requestWork(task);
  f.end(seat);
  const done = await eventually(passes, all => all.length === before + 2 && all.every(pass => pass.state === 'passed') && all.some(pass => pass.steps[0]!.reasonKind !== null));
  assert.deepEqual(done.slice(before).map(pass => pass.steps[0]!.reasonKind).sort(), ['landing_failed', null]);
  const prompt = f.store(runs => String(runs.connection.prepare('SELECT prompt FROM runs ORDER BY id DESC LIMIT 1').get()!.prompt));
  assert.ok(Buffer.byteLength(prompt) <= 256 * 1024 && prompt.includes('changed the text above'));
});
