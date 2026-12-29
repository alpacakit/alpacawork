import assert from 'node:assert/strict';
import { test } from 'node:test';
import { add, append, before, given, passFor, requestOf } from './automation-before.fixture.ts';
import { automationFlow, eventually } from './automation-flow.fixture.ts';

for (const [name, source, reasonKind] of [
  ['returns nothing', 'export const run = async () => {};', 'value_invalid'],
  ['returns an empty text', "export const run = async () => ' ';", 'value_invalid'],
  ['throws', "export const run = async () => { throw new Error('broken'); };", null],
  ['takes too long', 'export const run = async () => { await new Promise(done => setTimeout(done, 60_000)); return "late"; };', 'value_timeout'],
] as const) {
  test(`an automation that ${name} is left out, and the next one still gets the words`, async t => {
    const f = await automationFlow(t, true);
    await add(f, 'Broken', before({}, { valueWithinSeconds: 2 }), source);
    await add(f, 'Working', before({}), append(' [ok]'));
    const seat = await f.requestWork(await f.task('Skips'));
    assert.match(await given(f), /Do the work \[ok\]\n/);
    const { steps } = passFor(f, requestOf(f, seat.runId))!;
    assert.deepEqual(steps.map(step => step.outcome), ['failed', 'changed']);
    if (reasonKind) assert.equal(steps[0]!.reasonKind, reasonKind);
    else assert.ok(steps[0]!.reasonKind);
  });
}

test('the daily limit leaves an automation out and says so', async t => {
  const f = await automationFlow(t, true);
  await add(f, 'Once a day', before({}, { perDay: 1 }), append(' [ok]'));
  await f.requestWork(await f.task('First of the day'));
  assert.match(await given(f), /Do the work \[ok\]/);
  const seat = await f.requestWork(await f.task('Second of the day'));
  const prompt = await given(f, 1);
  assert.doesNotMatch(prompt, /\[ok\]/);
  assert.deepEqual(passFor(f, requestOf(f, seat.runId))!.steps.map(step => step.outcome), ['skipped']);
});

test('a condition that declines leaves the words alone', async t => {
  const f = await automationFlow(t, true);
  await add(f, 'Declines', before({}), `/** Never. */\nexport const condition = () => ({ run: false, reason: 'Not this one' });\n${append(' [no]')}`);
  const seat = await f.requestWork(await f.task('Declined'));
  assert.doesNotMatch(await given(f), /\[no\]/);
  assert.deepEqual(passFor(f, requestOf(f, seat.runId))!.steps.map(step => step.outcome), ['declined']);
});

test('a restart lets the words go on without the automation it cut short', async t => {
  const f = await automationFlow(t, true);
  await add(f, 'Cut short', before({}), 'export const run = async event => { await new Promise(done => setTimeout(done, 20_000)); return event.value + " [late]"; };');
  const seat = await f.requestWork(await f.task('Restarted'));
  const ref = requestOf(f, seat.runId);
  await eventually(() => passFor(f, ref)?.steps[0]?.run ?? null, run => run !== null);
  assert.equal(f.prompts.length, 0, 'the AI waits for the words');
  await f.restart();
  assert.match(await given(f), /Do the work/);
  const pass = passFor(f, ref)!;
  assert.deepEqual([pass.state, pass.steps[0]!.outcome, pass.steps[0]!.reasonKind], ['passed', 'skipped', 'restarted']);
});

test('a change the request could not carry is a failure, not a request the AI cannot read', async t => {
  const f = await automationFlow(t, true);
  await add(f, 'Too long', before({}), 'export const run = async event => event.value + "x".repeat(900_000);');
  const seat = await f.requestWork(await f.task('Long'));
  assert.doesNotMatch(await given(f), /xxxxx/);
  assert.equal(passFor(f, requestOf(f, seat.runId))!.steps[0]!.outcome, 'failed');
});
