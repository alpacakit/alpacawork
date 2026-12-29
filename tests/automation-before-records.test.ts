import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readBundleAutomation } from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { bundleNowRead } from '@alpacawork/backend/test-dist/automations/bundle-runtime.js';
import { add, passFor, recorded, recordOf, sender, working } from './automation-before.fixture.ts';
import { automationFlow } from './automation-flow.fixture.ts';

const describe = (words: string) => `export const run = async event => ({ ...event.value, description: event.value.description + ${JSON.stringify(words)} });`;
const report = (hash: string, extra: object = {}) => ({ state: 'doing', title: 'Halfway', description: 'Two of four.', expectedTaskHash: hash, ...extra });

test('a report is recorded as the automations left it, and the words as written stay readable', async t => {
  const f = await automationFlow(t);
  await add(f, 'Cost', recorded('report', { action: 'progress' }), describe(' Cost: 3 USD.'));
  await add(f, 'Only the end', recorded('report', { action: 'done' }), describe(' [end]'));
  const seat = await working(t, f, 'Reports');
  const sent = await sender(f, seat.runId)('task/report', report((await f.get(seat.id)).hash));
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal((await recordOf(f, seat.id, sent.opId))!.description, 'Two of four. Cost: 3 USD.');
  const pass = passFor(f, sent.opId)!;
  assert.deepEqual(pass.event.value, { title: 'Halfway', description: 'Two of four.' });
  assert.deepEqual(pass.event.by, { kind: 'ai', role: 'owner', taskId: seat.id });
  assert.deepEqual(pass.steps.map(step => step.outcome), ['changed']);
});

test('a report without a description keeps that, and the same command sent again records nothing twice', async t => {
  const f = await automationFlow(t);
  await add(f, 'Same', recorded('report', { action: 'progress' }), 'export const run = async event => event.value;');
  const seat = await working(t, f, 'Title only'), send = sender(f, seat.runId);
  const input = report((await f.get(seat.id)).hash, { description: undefined });
  const sent = await send('task/report', input);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal((await send('task/report', input, sent.opId)).status, 200);
  assert.equal((await f.get(seat.id)).meta.log.filter(entry => entry.kind === 'reported').length, 1);
  assert.deepEqual(passFor(f, sent.opId)!.steps.map(step => step.outcome), ['unchanged']);
});

test('a question changes in its wording, in the record and in the task alike, and its answers still fit', async t => {
  const f = await automationFlow(t);
  await add(f, 'Plainer', recorded('question', { action: 'asked', askedTo: 'user' }), `export const run = async ({ value }) => ({ ...value, title: 'Pick one',
    items: value.items.map(item => ({ ...item, text: item.text + ' (plain)', choices: item.choices.map(choice => ({ ...choice, description: 'Plain words' })) })) });`);
  const decide = [{ decide_kind: 'choose', decide_question: 'Which way?', decide_note: 'A note', decide_stop: 'Give up',
    decide_choices: [{ decide_choice: 'Left', decide_choice_recommended: 'Shorter' }, { decide_choice: 'Right', decide_choice_detail: 'Longer' }] }];
  const seat = await working(t, f, 'Asks', { userRequested: true });
  const sent = await sender(f, seat.runId)('task/report', report((await f.get(seat.id)).hash, { state: 'waiting', askTo: 'user', values: { decide } }));
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const plain = [{ ...decide[0], decide_question: 'Which way? (plain)', decide_choices: [
    { decide_choice: 'Left', decide_choice_detail: 'Plain words', decide_choice_recommended: 'Shorter' }, { decide_choice: 'Right', decide_choice_detail: 'Plain words' }] }];
  const asked = (await recordOf(f, seat.id, sent.opId))!, task = await f.get(seat.id);
  assert.equal(asked.title, 'Pick one');
  assert.deepEqual(asked.decide, plain);
  assert.deepEqual(task.values.decide, plain);
  const answered = await sender(f)('task/answer', { task: seat.id, question: sent.opId, instruction: '1-Left' });
  assert.equal(answered.status, 200, JSON.stringify(answered.body));
});

test('a change of the choices themselves is a failure, and the question goes out as it was written', async t => {
  const f = await automationFlow(t);
  await add(f, 'Drops a choice', recorded('question', { action: 'asked' }), 'export const run = async ({ value }) => ({ ...value, items: [...value.items, ...value.items] });');
  const seat = await working(t, f, 'Asks', { userRequested: true });
  const question = await sender(f, seat.runId)('task/report', report((await f.get(seat.id)).hash, { state: 'waiting', askTo: 'user' }));
  assert.equal(question.status, 200, JSON.stringify(question.body));
  assert.equal((await recordOf(f, seat.id, question.opId))!.title, 'Halfway');
  assert.deepEqual(passFor(f, question.opId)!.steps.map(step => [step.outcome, step.reasonKind]), [['failed', 'value_invalid']]);
});

test('comments change whoever writes them, and media that is not there is a failure', async t => {
  const f = await automationFlow(t);
  await add(f, 'Comments', recorded('comment', {}), describe(' [checked]'));
  const seat = await working(t, f, 'Comments');
  for (const send of [sender(f), sender(f, seat.runId)]) {
    const sent = await send('task/comment', { task: seat.id, title: 'Note', description: 'Seen.', expectedTaskHash: (await f.get(seat.id)).hash });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal((await recordOf(f, seat.id, sent.opId))!.description, 'Seen. [checked]');
  }
  await add(f, 'Broken picture', recorded('comment', {}), describe(' ![picture](missing.png)'));
  const sent = await sender(f)('task/comment', { task: seat.id, title: 'Note', description: 'Seen.', expectedTaskHash: (await f.get(seat.id)).hash });
  assert.equal((await recordOf(f, seat.id, sent.opId))!.description, 'Seen. [checked]');
  assert.deepEqual(passFor(f, sent.opId)!.steps.map(step => step.outcome), ['changed', 'failed']);
});

test('a comment an automation writes goes through the others only when they ask for it', async t => {
  const f = await automationFlow(t);
  await add(f, 'People only', recorded('comment', {}), describe(' [people]'));
  await add(f, 'Automations too', recorded('comment', { includeAutomated: true }), describe(' [all]'));
  const writer = await f.create('Writes', [{ path: 'main.ts', source: `export const config = ${JSON.stringify({ on: { event: 'task', where: { action: 'done' } }, timezone: 'UTC', limits: { perDay: 5 } })};
/** Writes a comment. */
export const run = async (event, aw) => { await aw.tasks.comment({ taskId: event.task.id, title: 'From an automation', description: 'Done.' }); return 'ok'; };` }]);
  await f.enable(writer);
  const id = await f.complete('Triggers');
  await f.waitForEvents(writer.id);
  const deadline = Date.now() + 8_000;
  let entry;
  while (!(entry = (await f.get(id)).meta.log.find(each => each.title === 'From an automation'))) {
    assert.ok(Date.now() < deadline, JSON.stringify(await f.runs(writer.id)));
    await new Promise(done => setTimeout(done, 50));
  }
  assert.equal(entry.description, 'Done. [all]');
  assert.equal(bundleNowRead(f.root, db => readBundleAutomation(db, writer.id)).live !== null, true);
});
