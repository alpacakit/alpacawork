import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { routingDriver } from './helpers/projection/routing-driver.ts';
import { coreDriver } from './helpers/projection/core-driver.ts';
import { auditReplay, coverageSteps, operationKinds } from './helpers/projection/harness.ts';

test('seeded small-fixture writes keep records, read resources, routing and freshness proofs equivalent', async t => {
  const fixture = await coreDriver(); t.after(() => fixture.close());
  const routing = await routingDriver(); t.after(() => routing.close());
  const steps = coverageSteps;
  const result = await auditReplay({ ...fixture.driver, routing: routing.adapter }, 901, steps);
  if (process.env.PROJECTION_REPLAY_REPORT) writeFileSync(process.env.PROJECTION_REPLAY_REPORT, JSON.stringify(result, null, 2) + '\n');
  t.diagnostic(JSON.stringify({ ...result, issues: result.issues.length }));
  assert.ok(result.dependencyChecks > 0, 'the actual recorded reads activated dependency checks');
  assert.deepEqual([...fixture.executed].sort(), [...operationKinds].sort());
  assert.equal(result.written, steps);
  assert.equal(result.routingSteps, steps);
  assert.equal(result.publicationSteps, steps);
  assert.deepEqual(result.pending, []);
  assert.ok(result.routingCoverage.automaticRequests! > 0, 'the routing comparison includes automatic continuations');
  assert.equal(result.issues.length, 0, JSON.stringify(result.issues.slice(0, 6), null, 2));
});
