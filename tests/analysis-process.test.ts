import assert from 'node:assert/strict';
import { test } from 'node:test';
import { revisionsAtAcceptance } from '@alpacawork/backend/test-dist/analysis/deliverable-metrics.js';
import type { FactLaunch } from '@alpacawork/backend/test-dist/analysis/facts.js';
import { failureCause } from '@alpacawork/backend/test-dist/analysis/failure-cause.js';
import { followUpOf, launchTotals } from '@alpacawork/backend/test-dist/analysis/operation-metrics.js';

test('revision bands use the first acceptance and separate imports and removals', () => {
  const draft = { task: 'T1', id: 'D1', name: 'Draft', created: 5, dropped: null };
  const version = (number: number, at: number, imported = false) => ({ number, at, imported });
  const at = 100;
  const imported = [version(1, 10, true)];
  const native = [version(1, 10), version(2, 50), version(3, 100), version(4, 150)];
  const cases = [
    [{ ...draft, versions: native }, { kind: 'measured', versions: 3, latest: 3, later: 1 }],
    [{ ...draft, dropped: 100, versions: native }, { kind: 'droppedBeforeAcceptance', later: 0 }],
    [{ ...draft, dropped: 101, versions: native }, { kind: 'measured', versions: 3, latest: 3, later: 1 }],
    [{ ...draft, versions: imported }, { kind: 'importedWithoutHistory', later: 0 }],
    [{ ...draft, versions: [...imported, version(2, 50)] }, { kind: 'measured', versions: 2, latest: 2, later: 0 }],
    [{ ...draft, created: 125, versions: [version(1, 125, true)] }, { kind: 'importedTimingUnknown', later: 0 }],
    [{ ...draft, created: 125, versions: [version(1, 125)] }, { kind: 'addedAfterAcceptance', later: 1 }],
    [{ ...draft, versions: [version(1, 125)] }, { kind: 'withoutVersions', later: 1 }],
  ] as const;
  for (const [deliverable, expected] of cases)
    assert.deepEqual(revisionsAtAcceptance({ ...deliverable, versions: [...deliverable.versions] }, at), expected);
});

const tokens = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 };
function launch(overrides: Partial<FactLaunch> = {}): FactLaunch {
  return { id: 'R1', task: 'T1', agent: 'codex', model: null, effort: null, role: 'owner', provider: 'codex', session: null,
    state: 'failed', requestId: 'original', resumes: null, supersededBy: null, started: 10, ended: 20,
    tokens, live: false, tallyEligible: false, failure: null, ...overrides };
}

test('a live Run contributes time and a launch while only ended Runs can contribute measured tokens', () => {
  const ended = launch();
  const unknown = launch({ id: 'R2', tokens: null, ended: 25 });
  const live = launch({ id: 'R3', state: 'running', live: true, ended: null });
  assert.deepEqual(launchTotals([ended, unknown, live], 40),
    { launches: 3, measured: 1, tokensUnknown: 1, live: 1, runMs: 55, tokens: 10 });
});

test('a later Run in the same task is only a retry when a recorded relationship supports it', () => {
  const failed = launch();
  const later = launch({ id: 'R2', requestId: 'different', started: 20, ended: 25, state: 'succeeded' });
  const unrelated = launch({ ...later, id: 'R3', task: 'T2', resumes: 'R1' });
  const continuation = launch({ ...later, id: 'R4', started: 30, ended: 40, resumes: 'R1' });
  assert.deepEqual(followUpOf(failed, [failed, unrelated, later]), { run: 'R2', state: 'succeeded', relation: 'laterInTask' });
  assert.deepEqual(followUpOf(failed, [later, continuation]), { run: 'R4', state: 'succeeded', relation: 'retry' });
  assert.equal(followUpOf(failed, [unrelated]), null);
});

test('structured limits and common adapter failure causes are counted independently', () => {
  assert.equal(failureCause('exit', { cause: 'weekly_limit' }), 'weekly_limit');
  assert.equal(failureCause('exit', { cause: 'signed_out' }), 'authentication');
  assert.equal(failureCause('exit', undefined, { message: 'HTTP 404', cause: 'agent_unavailable' }), 'not_found');
  assert.equal(failureCause('exit', { cause: 'agent_unavailable' }, { message: 'Quota exhausted', cause: 'model_limit' }), 'model_limit');
  assert.equal(failureCause('exit', { cause: 'agent_unavailable' }, { message: 'Capacity reached', cause: 'model_capacity' }), 'overload');
  assert.equal(failureCause('output'), 'no_result');
});
