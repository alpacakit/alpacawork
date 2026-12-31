import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readBundleAutomation } from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { bundleNowRead } from '@alpacawork/backend/test-dist/automations/bundle-runtime.js';
import { add, passFor, recorded, recordOf, sender, working } from './automation-before.fixture.ts';
import { bundleRunResults } from '@alpacawork/backend/test-dist/automations/bundle-run-results.js';
import { automationFlow, bundle, eventually } from './automation-flow.fixture.ts';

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

const slowly = `export const run = async event => {
  await new Promise(done => setTimeout(done, 1_500)); return { ...event.value, description: event.value.description + ' [checked]' }; };`;
const comment = (task: string, hash: string, description: string) => ({ task, title: 'Note', description, expectedTaskHash: hash });

test('an operation ID given again with other words never takes the words of the command before it', async t => {
  const f = await automationFlow(t);
  const slow = await add(f, 'Slow', recorded('comment', { by: 'ai' }), slowly);
  const seat = await working(t, f, 'Same ID'), send = sender(f, seat.runId), hash = async () => (await f.get(seat.id)).hash;
  const first = send('task/comment', comment(seat.id, await hash(), 'Mine'));
  await eventually(() => f.runs(slow.id), runs => runs.length === 1);
  const opId = bundleNowRead(f.root, db => String(db.prepare('SELECT ref FROM automation_passes').get()!.ref));
  const meanwhile = await send('task/comment', comment(seat.id, await hash(), 'Other'), opId);
  assert.deepEqual([meanwhile.status, meanwhile.body.error!.reason?.kind], [409, 'operation_id_already_used']);
  // Another record makes the first command's hash old, so it records nothing and leaves its ID free.
  assert.equal((await sender(f)('task/comment', comment(seat.id, await hash(), 'Yours'))).status, 200);
  assert.equal((await first).status, 409);
  assert.equal((await send('task/comment', comment(seat.id, await hash(), 'Other'), opId)).status, 200);
  assert.equal((await recordOf(f, seat.id, opId))!.description, 'Other [checked]');
  assert.notEqual((await send('task/comment', comment(seat.id, await hash(), 'Third'), opId)).status, 200);
  assert.equal((await recordOf(f, seat.id, opId))!.description, 'Other [checked]', 'what is recorded stays');
});

test('a value that waited for a slot keeps to the time of the version it runs in', async t => {
  const f = await automationFlow(t);
  const source = `export const run = async event => { await new Promise(done => setTimeout(done, 1_800)); return { ...event.value, title: 'Late' }; };`;
  const slow = await add(f, 'Slow', recorded('comment', {}), source);
  const tasks = await Promise.all(['One', 'Two', 'Three', 'Four', 'Five'].map(title => f.task(title)));
  const sent = [];
  for (const task of tasks) {
    sent.push(sender(f)('task/comment', comment(task.id, (await f.get(task.id)).hash, 'Mine')));
    if (sent.length < 5) await eventually(() => f.runs(slow.id), runs => runs.length === sent.length);
  }
  await eventually(() => bundleNowRead(f.root, db => Number(db.prepare('SELECT count(*) AS n FROM automation_passes').get()!.n)), count => count === 5);
  const saved = await f.save(slow, bundle(recorded('comment', {}, { valueWithinSeconds: 1 }), source.replace('export const run', '/** Changes the words. */\nexport const run')));
  await f.enable(saved);
  const last = (await Promise.all(sent)).at(-1)!;
  assert.equal(last.status, 200, JSON.stringify(last.body));
  assert.equal(passFor(f, last.opId)!.changed, false);
  assert.equal((await recordOf(f, tasks[4]!.id, last.opId))!.title, 'Note');
});

test('two commands with the same words at the same time each keep their own way', async t => {
  const f = await automationFlow(t);
  const slow = await add(f, 'Slow', recorded('comment', { by: 'ai' }), slowly);
  const seat = await working(t, f, 'Twice'), send = sender(f, seat.runId), { hash } = await f.get(seat.id);
  const first = send('task/comment', comment(seat.id, hash, 'Same'));
  await eventually(() => f.runs(slow.id), runs => runs.length === 1);
  const second = send('task/comment', comment(seat.id, hash, 'Same'));
  await eventually(() => f.runs(slow.id), runs => runs.length === 2);
  const [one, two] = await Promise.all([first, second]);
  assert.deepEqual([one.status, two.status].sort(), [200, 409]);
  const recordedOne = one.status === 200 ? one : two;
  assert.equal((await recordOf(f, seat.id, recordedOne.opId))!.description, 'Same [checked]');
  assert.equal(passFor(f, recordedOne.opId)!.state, 'passed');
});

test('a value that comes back as it was counts as unchanged, whatever characters it holds', async t => {
  const f = await automationFlow(t);
  await add(f, 'Same', recorded('comment', {}), 'export const run = async event => JSON.parse(JSON.stringify(event.value));');
  const task = await f.task('Characters'), words = 'A "quote" \\ / <b> \t 日本語 é 😀 \u2028 \u007f end';
  const sent = await sender(f)('task/comment', comment(task.id, (await f.get(task.id)).hash, words));
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const pass = passFor(f, sent.opId)!;
  assert.deepEqual([pass.changed, pass.steps.map(step => step.outcome)], [false, ['unchanged']]);
  assert.equal((await recordOf(f, task.id, sent.opId))!.description, words);
});

test('the results say what became of the value, and a value that was changed is a result', async t => {
  const f = await automationFlow(t);
  await add(f, 'Cost', recorded('report', { action: 'progress' }), describe(' Cost: 3 USD.'));
  await add(f, 'Same', recorded('report', { action: 'progress' }), 'export const run = async event => event.value;');
  await add(f, 'Sends back', recorded('report', { action: 'progress' }), "export const run = async ({ value }, aw) => value.title === 'Too short' ? aw.reject('Say more') : value;");
  for (const title of ['One', 'Another']) {
    const seat = await working(t, f, title);
    const sent = await sender(f, seat.runId)('task/report', report((await f.get(seat.id)).hash));
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    if (title === 'Another') await sender(f, seat.runId)('task/report', report((await f.get(seat.id)).hash, { title: 'Too short' }));
  }
  const results = (id: string) => bundleNowRead(f.root, db => bundleRunResults(db, { automation: readBundleAutomation(db, id), scope: null, timezone: 'UTC', now: new Date(), show: 'all', days: 7 }));
  const rows = (id: string) => results(id).days.flatMap(day => day.rows.map(row => [row.outcome, row.run.passed, row.count]));
  // A run's record ends a moment after its value has gone on.
  await eventually(() => rows('A3'), found => !found.some(([outcome]) => outcome === 'active'));
  // One row for each task whose words it changed; those it left alone share one.
  assert.deepEqual(rows('A1'), [['result', 'changed', 2], ['result', 'changed', 1]]);
  assert.deepEqual(rows('A2'), [['quiet', 'unchanged', 3]]);
  assert.deepEqual(rows('A3'), [['result', 'rejected', 1], ['quiet', 'unchanged', 2]]);
  assert.equal(results('A3').counts!.result, 1);
});
