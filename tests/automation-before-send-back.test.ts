import assert from 'node:assert/strict';
import { test } from 'node:test';
import { add, passFor, recorded, recordOf, sender, working } from './automation-before.fixture.ts';
import { automationFlow, eventually } from './automation-flow.fixture.ts';

const check = "export const run = async (event, aw) => event.value.description.includes('PR') ? event.value : aw.reject('Write the PR number');";
const comment = (task: string, hash: string, description: string) => ({ task, title: 'Note', description, expectedTaskHash: hash });

test('words sent back are not recorded, and the AI reads why', async t => {
  const f = await automationFlow(t);
  const automation = await add(f, 'Needs a PR', recorded('report', { action: 'progress' }), check);
  const seat = await working(t, f, 'Sent back'), send = sender(f, seat.runId);
  const { hash } = await f.get(seat.id);
  const input = { state: 'doing', title: 'Halfway', description: 'No number.', expectedTaskHash: hash };
  const refused = await send('task/report', input);
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error!.message, `Automation ${automation.id} "Needs a PR" sent this back, and nothing was recorded: Write the PR number`);
  assert.equal(refused.body.error!.reason!.kind, 'automation_sent_back');
  assert.equal((await f.get(seat.id)).hash, hash);
  assert.equal((await send('task/report', input, refused.opId)).status, 400, 'the same command gets the same answer');
  const fixed = await send('task/report', { ...input, description: 'See PR 12.' });
  assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
});

test('after three send-backs in one Run the words go on, marked', async t => {
  const f = await automationFlow(t);
  await add(f, 'Never happy', recorded('comment', {}), check);
  const seat = await working(t, f, 'Stubborn'), send = sender(f, seat.runId);
  const { hash } = await f.get(seat.id);
  for (const words of ['one', 'two', 'three']) assert.equal((await send('task/comment', comment(seat.id, hash, words))).status, 400);
  const fourth = await send('task/comment', comment(seat.id, hash, 'four'));
  assert.equal(fourth.status, 200, JSON.stringify(fourth.body));
  assert.equal((await recordOf(f, seat.id, fourth.opId))!.description, 'four');
  assert.deepEqual(passFor(f, fourth.opId)!.steps.map(step => [step.outcome, step.reasonKind]), [['skipped', 'reject_limit']]);
});

test('the three send-backs count over everything the Run writes', async t => {
  const f = await automationFlow(t);
  await add(f, 'Comments', recorded('comment', {}), check);
  await add(f, 'Reports', recorded('report', { action: 'progress' }), check);
  const seat = await working(t, f, 'Both'), send = sender(f, seat.runId);
  const { hash } = await f.get(seat.id), report = { state: 'doing', title: 'Halfway', description: 'No number.', expectedTaskHash: hash };
  for (const words of ['one', 'two']) assert.equal((await send('task/comment', comment(seat.id, hash, words))).status, 400);
  assert.equal((await send('task/report', report)).status, 400);
  const fourth = await send('task/report', report);
  assert.equal(fourth.status, 200, JSON.stringify(fourth.body));
});

test('a credential in what an automation says is kept out of its records', async t => {
  const f = await automationFlow(t), secret = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_');
  const sends = await add(f, 'Leaks a reason', recorded('report', { action: 'progress' }), `export const run = async (event, aw) => aw.reject('Refused with ${secret}');`);
  const changes = await add(f, 'Leaks a value', recorded('comment', {}), `export const run = async event => ({ ...event.value, description: 'Read with ${secret}' });`);
  const seat = await working(t, f, 'Secrets'), send = sender(f, seat.runId), { hash } = await f.get(seat.id);
  const refused = await send('task/report', { state: 'doing', title: 'Halfway', description: 'Words', expectedTaskHash: hash });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error!.message, /Refused with /);
  assert.ok(!JSON.stringify(refused.body).includes(secret) && !passFor(f, refused.opId)!.reason!.includes(secret));
  assert.equal((await send('task/comment', comment(seat.id, hash, 'Words'))).status, 200);
  const kept = f.store(runs => runs.connection.prepare('SELECT returned FROM automation_run_data').all().map(row => String(row.returned)));
  assert.equal(kept.length, 2);
  assert.ok(kept.every(returned => !returned.includes(secret)), kept.join());
  assert.deepEqual([(await f.runs(sends.id)).length, (await f.runs(changes.id)).length], [1, 1]);
});

test('what the user writes cannot be sent back', async t => {
  const f = await automationFlow(t);
  await add(f, 'Sends back', recorded('comment', {}), check);
  const seat = await working(t, f, 'Yours');
  const sent = await sender(f)('task/comment', comment(seat.id, (await f.get(seat.id)).hash, 'Just a note'));
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.deepEqual(passFor(f, sent.opId)!.steps.map(step => [step.outcome, step.reasonKind]), [['failed', 'value_invalid']]);
});

test('a command typed again after a conflict takes the words that already passed', async t => {
  const f = await automationFlow(t);
  const slow = await add(f, 'Slow', recorded('comment', { by: 'ai' }), `export const run = async event => {
  await new Promise(done => setTimeout(done, 1_500)); return { ...event.value, description: event.value.description + ' [checked]' }; };`);
  const seat = await working(t, f, 'Conflict'), send = sender(f, seat.runId);
  const waiting = send('task/comment', comment(seat.id, (await f.get(seat.id)).hash, 'Mine'));
  await eventually(() => f.runs(slow.id), runs => runs.length === 1);
  const other = await sender(f)('task/comment', comment(seat.id, (await f.get(seat.id)).hash, 'Yours'));
  assert.equal(other.status, 200, JSON.stringify(other.body));
  const conflict = await waiting;
  assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
  const again = await send('task/comment', comment(seat.id, (await f.get(seat.id)).hash, 'Mine'));
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal((await recordOf(f, seat.id, again.opId))!.description, 'Mine [checked]');
  assert.equal((await f.runs(slow.id)).length, 1, 'the automation ran once');
});

test('a command on a task that has already changed is refused without asking the automations', async t => {
  const f = await automationFlow(t);
  const automation = await add(f, 'Comments', recorded('comment', {}), 'export const run = async event => event.value;');
  const seat = await working(t, f, 'Stale');
  assert.equal((await sender(f, seat.runId)('task/comment', comment(seat.id, '0'.repeat(64), 'Old'))).status, 409);
  assert.equal((await f.runs(automation.id)).length, 0);
});
