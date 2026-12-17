import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { holdReleases } from '../apps/backend/test-dist/release/layout.js';
import { automaticUpdatesEnabled, changeUpdatePolicyLocked, policyAfterInstallation, policyAfterUserChoice,
  readUpdatePolicy } from '../apps/backend/test-dist/release/update-settings.js';
import { canAutoApply, checkOverdue, clearsSuppressedFailure, controllerRecovery, observeQuiet, sameVersion, waitingOver24h,
  type SuppressedFailure } from '../apps/backend/test-dist/release/update-policy.js';

test('confirmed deploy supplies the default while setup and explicit choices preserve it', t => {
  const releases = mkdtempSync(join(tmpdir(), 'automatic-policy-'));
  t.after(() => rmSync(releases, { recursive: true, force: true }));
  const unlock = holdReleases(releases);
  try {
    assert.equal(readUpdatePolicy(releases), 'default-on');
    assert(automaticUpdatesEnabled(readUpdatePolicy(releases)));
    changeUpdatePolicyLocked(releases, policy => policyAfterInstallation(policy, 'deploy'));
    assert.equal(readUpdatePolicy(releases), 'default-off');
    changeUpdatePolicyLocked(releases, policy => policyAfterInstallation(policy, 'setup'));
    assert.equal(readUpdatePolicy(releases), 'default-off');
    for (const enabled of [true, false]) {
      changeUpdatePolicyLocked(releases, () => policyAfterUserChoice(enabled));
      changeUpdatePolicyLocked(releases, policy => policyAfterInstallation(policy, 'deploy'));
      assert.equal(readUpdatePolicy(releases), enabled ? 'enabled' : 'disabled');
    }
    writeFileSync(join(releases, '.updates/settings.json'), '{"version":1,"policy":"broken"}');
    assert.throws(() => readUpdatePolicy(releases), /could not be read/);
  } finally { unlock(); }
});

test('only automatic updates that require stopping wait for uninterrupted quiet', () => {
  const apply = (requiresNoRuns: boolean, runs: number, quietForMs: number, away = true) =>
    canAutoApply({ requiresNoRuns, runs, quietForMs, away });
  assert(apply(false, 4, 0));
  assert(!apply(false, 0, 60_000, false));
  assert(!apply(true, 0, 59_999));
  assert(apply(true, 0, 60_000));
  assert(!apply(true, 1, 60_000));
  assert(!apply(true, 0, 60_000, false));

  const first = observeQuiet(null, 11, 0, 0);
  assert(first);
  const shortRun = observeQuiet(first, 12, 0, 59_000);
  assert(shortRun);
  assert.equal(shortRun.since, 59_000, 'a Run allocated and completed between observations resets quiet');
  assert(!apply(true, 0, 60_000 - shortRun.since));
  assert.equal(observeQuiet(shortRun, 12, 1, 60_000), null);
  assert.equal(observeQuiet(null, 12, 0, 120_000)?.since, 120_000, 'a new serve has no previous observation');
});

test('an interrupted automatic operation gets one restart even when its failure cannot be saved', () => {
  const recover = controllerRecovery();
  assert.equal(recover('update', false), 'start');
  assert.equal(recover('update', false), 'start', 'a clean stop (such as toggling automatic updates off) does not consume the retry budget');
  assert.equal(recover('update', true), 'retry');
  for (let check = 0; check < 3; check++) {
    assert.equal(recover('update', true), 'fail', 'the previous failure was never persisted');
  }
  assert.equal(recover('next-update', true), 'retry');
});

test('attention deadlines use exact elapsed time and a permanent failure follows the version', () => {
  const since = '2026-12-01T00:00:00.000Z', start = Date.parse(since), day = 86_400_000;
  assert(!waitingOver24h(since, start + day - 1));
  assert(waitingOver24h(since, start + day));
  assert(!checkOverdue(since, start + 2 * day - 1));
  assert(checkOverdue(since, start + 2 * day));
  assert(!checkOverdue(null, start + 3 * day));
  const key = { source: 'a'.repeat(40), packageName: 'alpacawork', exactVersion: '0.2.1', edition: 'production' } as const;
  const failure: SuppressedFailure = { key, category: 'disk', at: since };
  assert(sameVersion(key, { ...key }));
  assert(!clearsSuppressedFailure(failure, { ...key, source: 'b'.repeat(40) }, 'auto'));
  assert(clearsSuppressedFailure(failure, { ...key, exactVersion: '0.2.2' }, 'auto'));
  assert(clearsSuppressedFailure(failure, key, 'manual'));
});
