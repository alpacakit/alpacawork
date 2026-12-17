/** Drive a detached controller and the real reservation endpoint against an isolated installation. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { updateStatusSchema } from '@alpacawork/contract';
import { backendBundleWith, prependBackendInstrumentation } from './helpers/backend-bundle.ts';
import { managedUpdateFixture } from './helpers/managed-update.ts';
import { simpleUpdateCandidate } from './helpers/simple-update-candidate.ts';

async function until<T>(read: () => T | Promise<T>, accept: (value: T) => boolean): Promise<T> {
  let last: unknown;
  for (const deadline = Date.now() + 45_000; Date.now() < deadline;) {
    try {
      const value = await read();
      if (accept(value)) return value;
      last = value;
    } catch (error) { last = String(error); }
    await delay(25);
  }
  throw new Error('Timed out: ' + JSON.stringify(last));
}
const ok = (response: { status: number; body: unknown }) => {
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
};

test('automatic staging survives a Run allocation racing reservation and applies after a fresh quiet period', {
  skip: process.platform !== 'linux' && 'linux release fixture', timeout: 150_000,
}, async t => {
  const f = await managedUpdateFixture(t, { automatic: true, prepare: built => {
    const root = join(built, '..');
    writeFileSync(join(built, 'apps/backend/dist/storage-format.js'), `console.log('${'a'.repeat(64)}');\n`);
    const controller = backendBundleWith(built, 'function reserveAutomaticSwitch(');
    const sample = 'const gate = eligibility(op, readUpdateRuns(workspace, op.requiresNoRuns));';
    const monitor = backendBundleWith(built, sample);
    const reserve = 'return updates.reserve(input.data.opId,';
    const source = readFileSync(monitor, 'utf8');
    assert(source.includes(sample) && source.includes(reserve));
    writeFileSync(monitor, source.replace(sample,
      `${sample}\nif (quiet) __quietSample(${JSON.stringify(join(root, 'quiet-observed'))}, String(quiet.sequence));`).replace(reserve,
      // Model a Run that already finished. Only the serving process may write the control database here.
      `if (__quietExists(${JSON.stringify(join(root, 'allocate-before-reserving'))})) {
         __quietUnlink(${JSON.stringify(join(root, 'allocate-before-reserving'))});
         store.write(() => store.connection.prepare('UPDATE run_sequence SET next_number=next_number+1 WHERE singleton=1').run());
       }\n${reserve}`));
    prependBackendInstrumentation(monitor, `import { writeFileSync as __quietSample, existsSync as __quietExists, unlinkSync as __quietUnlink } from 'node:fs';`);
    // Hold exactly the first outgoing request. The receiver still evaluates the genuine HTTP request and journal.
    prependBackendInstrumentation(controller, `
import { existsSync as __exists, writeFileSync as __write } from 'node:fs';
import { setTimeout as __delay } from 'node:timers/promises';
const __fetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const path = new URL(input instanceof Request ? input.url : input).pathname;
  const begun = ${JSON.stringify(join(root, 'reservation-requested'))};
  if (path !== '/api/runtime/reserve-update' || __exists(begun)) return __fetch(input, init);
  __write(begun, '');
  for (const deadline = Date.now() + 10000; Date.now() < deadline && !__exists(${JSON.stringify(join(root, 'allow-reservation'))});)
    await __delay(10);
  const response = await __fetch(input, init);
  __write(${JSON.stringify(join(root, 'first-reservation-response'))}, await response.clone().text());
  return response;
};
`);
  } });
  const candidate = await simpleUpdateCandidate(t, f);
  const clock = join(f.root, 'serve-elapsed'), preload = join(f.root, 'clock.mjs');
  writeFileSync(clock, '0');
  writeFileSync(preload, `import {readFileSync} from 'node:fs';
const now = performance.now.bind(performance);
Object.defineProperty(performance, 'now', {value: () => now() + Number(readFileSync(${JSON.stringify(clock)}, 'utf8'))});\n`);
  await f.start(f.workspace, [preload]);
  const status = async () => {
    const result = updateStatusSchema.parse(ok(await f.call('/api/update/status')));
    assert.equal(result.kind, 'managed');
    return result;
  };
  const presence = (seq: number, hiddenAgo: number | null, touchedAgo = 0) =>
    f.call('/api/presence', { screen: 'synthetic-page', seq, touchSeq: seq, touchedAgo, hiddenAgo });
  const readState = () => JSON.parse(readFileSync(join(f.releases, '.updates/state.json'), 'utf8'));
  const waiting = await until(status, value => value.phase.kind === 'ready');
  assert.equal(waiting.automatic, true);
  assert.equal(waiting.phase.kind, 'ready');
  assert.equal(waiting.phase.requiresNoRuns, true);
  const staged = readState().operation;
  await f.awaitUpdateControllers(staged.opId);
  assert.equal(readState().operation.controller, null);
  assert.equal(candidate.downloads(), 1);

  const quietSample = join(f.root, 'quiet-observed');
  const sequence = await until(() => Number(readFileSync(quietSample, 'utf8')), n => n > 0);
  // A visible screen has been idle for longer than the new threshold but less than the current one.
  writeFileSync(clock, '61000');
  unlinkSync(quietSample);
  const observed = ok(await presence(1, null, 150_000)) as { state: string };
  assert.equal(observed.state, 'present');
  await until(() => existsSync(quietSample), Boolean);
  assert.equal(existsSync(join(f.root, 'reservation-requested')), false);
  const settings = ok(await f.call('/api/commands/settings/get')) as { revision: number | null };
  ok(await f.call('/api/commands/settings/set', {
    key: 'push.awayAfter', value: '2', expectedRevision: settings.revision, timeZone: 'UTC',
  }, { 'X-Alpacawork-Op-Id': randomUUID() }));
  await until(() => existsSync(join(f.root, 'reservation-requested')), Boolean);
  const before = readFileSync(join(f.releases, 'switch.json'));
  writeFileSync(join(f.root, 'allocate-before-reserving'), '');
  writeFileSync(join(f.root, 'allow-reservation'), '');
  const response = await until(() => JSON.parse(readFileSync(join(f.root, 'first-reservation-response'), 'utf8')), Boolean);
  assert.deepEqual(response, { kind: 'deferred' });
  await f.awaitUpdateControllers(staged.opId);
  assert.deepEqual(readFileSync(join(f.releases, 'switch.json')), before);
  assert.equal((await status()).phase.kind, 'ready');
  assert.equal(readState().operation.stagedAt, staged.stagedAt);
  assert.equal(readState().suppressedFailure, null);
  assert.equal((await f.call('/api/runtime/readiness')).body.newRunLaunches, 'enabled');

  await until(() => Number(readFileSync(join(f.root, 'quiet-observed'), 'utf8')), n => n === sequence + 1);
  writeFileSync(clock, '122000');
  ok(await presence(2, 31_000));
  const complete = await until(status, value => value.completion?.opId === staged.opId);
  assert.equal(complete.completion?.version, '0.3.1');
  assert.equal(complete.completion?.requiresNoRuns, true);
  assert.equal(typeof complete.completion?.webBuild, 'string');
  await f.awaitUpdateControllers(staged.opId);
  assert.equal(readState().lastCompletion.webBuild, complete.completion?.webBuild);
  assert.equal(realpathSync(join(f.releases, 'current')), join(f.releases, candidate.sha));
  assert.equal(candidate.downloads(), 1, 'the staged artifact was reused');
});

test('automatic setting replays keep the latest selection and OFF invalidates a review obtained while ON', {
  skip: process.platform !== 'linux' && 'linux release fixture', timeout: 60_000,
}, async t => {
  const f = await managedUpdateFixture(t);
  const candidate = await simpleUpdateCandidate(t, f);
  await f.start();
  const set = (enabled: boolean, opId = randomUUID()) =>
    f.call('/api/update/automatic', { enabled }, { 'X-Alpacawork-Op-Id': opId });
  const on = randomUUID(), off = randomUUID();
  const offered = await until(async () => (await f.call('/api/update/status')).body.phase, p => p?.kind === 'available');
  const checks = candidate.observations();
  const check = () => fetch(`http://127.0.0.1:${f.port}/api/update/check`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(30_000),
  });
  const checked = await Promise.all([check(), check()]);
  for (const response of checked) {
    assert.equal(response.status, 200);
    assert.equal(updateStatusSchema.parse(await response.json()).kind, 'managed');
  }
  assert.equal(candidate.observations(), checks + 1);
  assert.equal((await set(true, on)).body.automatic, true);
  const review = (await f.call('/api/update/review?candidateId=' + offered.candidateId)).body;
  assert.equal(review.automatic, true);
  assert.equal(review.confirmationRequired, false);
  assert.equal((await set(false, off)).body.automatic, false);
  assert.equal((await set(true, on)).body.automatic, false, 'a replay cannot overwrite a later choice');
  assert.equal((await set(true, off)).status, 409);
  const approval = review.resume ?? { opId: randomUUID(), candidateId: review.candidateId, reviewDigest: review.reviewDigest };
  assert.equal((await f.call('/api/update/confirm', approval)).status, 409);
  assert.equal((await f.call('/api/update/review?candidateId=' + offered.candidateId)).body.confirmationRequired, true);
});
