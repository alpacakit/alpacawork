/** Switch owns incompatibility; the controller preserves its typed reason through saved status. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { platform, Problem } from '@alpacawork/core';
import { readPackageVersion } from '@alpacawork/core/package-version';
import { updateStatusSchema } from '@alpacawork/contract';
import { managedUpdateFixture } from './helpers/managed-update.ts';
import { assembleFixtureDistribution, fixtureCommit } from './helpers/distribution-fixture.ts';

test('DB and FORMAT conflicts preserve unfinished Run counts through controller failure and public status without stopping', { skip: process.platform !== 'linux' && 'runs a linux-x64-glibc fixture image (Koffi native)', timeout: 60000 }, async t => {
  const f = await managedUpdateFixture(t), pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
  const prepare = (version: string) => {
    const sha = fixtureCommit(resolve('.'), join(f.root, 'objects'), 'run-conflict', { 'package.json': JSON.stringify({ ...pkg, version }) });
    const target = join(f.releases, sha);
    assembleFixtureDistribution(resolve('.'), join(f.root, 'candidate-build'), target, sha);
    const facts = readPackageVersion(target);
    return { kind: 'prepared' as const, origin: 'synthetic test', candidateId: randomUUID(),
      exactVersion: facts.version, facts, edition: 'production' as const, expectedActive: f.release };
  };
  const first = prepare('0.3.1');
  const schema = JSON.parse(readFileSync(join(f.release, 'SCHEMA.json'), 'utf8'));
  const format = readFileSync(join(f.release, 'FORMAT'), 'utf8').trim();
  let reason: 'format' | 'database' | 'stops' = 'format';
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ workspace: f.workspace, schema: schema.control.version,
      control: reason === 'database' ? { ...schema.control, history: schema.control.history.slice(0, -1) } : schema.control,
      host: schema.host, unfinishedRuns: ['R1', 'R2', 'R3'], unpublishedStops: reason === 'stops' ? 1 : 0,
      contractUsers: reason === 'format' ? [{ runId: 'R1', attemptId: 'pending', format: format + '-different' }] : [] }));
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }));
  const address = server.address(); assert(address && typeof address === 'object');
  writeFileSync(join(f.workspace, '.alpacawork/connection.json'), JSON.stringify({ url: `http://127.0.0.1:${address.port}/`, publicUrl: null, generation: randomUUID(), runManager: join(f.release, 'apps/backend/dist/run-manager.js') }));
  const savedEnv = { ...process.env };
  Object.assign(process.env, f.installationEnvironment);
  t.after(() => { for (const key of Object.keys(f.installationEnvironment)) { if (savedEnv[key] === undefined) delete process.env[key]; else process.env[key] = savedEnv[key]; } });
  t.mock.method(platform.service, 'observe', () => ({ state: 'matching', running: true, registrationStarts: false }));
  t.mock.method(platform.service, 'stop', () => assert.fail('a conflicting update must never stop the service'));
  const controller = await import(pathToFileURL(join(f.output, 'release/update-controller.js')).href);
  const records = await import(pathToFileURL(join(f.output, 'release/update-record.js')).href);
  const status = await import(pathToFileURL(join(f.output, 'release/update-status.js')).href);
  const installation = JSON.parse(readFileSync(join(f.home, '.config/alpacawork/installation.json'), 'utf8'));
  const deploy = (candidate: typeof first, expectedCurrent = f.release) =>
    f.operation.acceptPreparedUpdate(f.runtime, { ...candidate, expectedActive: expectedCurrent },
      { root: f.skills, place: ['alpacawork'] }, expectedCurrent, installation);
  const opId = deploy(first);
  const before = readFileSync(join(f.releases, 'switch.json'), 'utf8');
  for (reason of ['format', 'database', 'stops'] as const) {
    const conflict = { reason, runs: reason === 'stops' ? 1 : 3 };
    await assert.rejects(controller.runUpdateController(f.runtime, opId), (error: any) => {
      assert.deepEqual(error.runConflict, conflict);
      if (reason === 'format') {
        assert.deepEqual(error.detail.users, [{ runId: 'R1', attemptId: 'pending', format: format + '-different' }]);
        assert.equal(error.detail.remaining, 3);
      }
      return true;
    });
    const failure = records.readUpdateRecord(f.releases).operation.failure;
    assert.deepEqual(failure.runConflict, conflict);
    const observed = updateStatusSchema.parse(status.updateStatus(f.workspace));
    assert.equal(observed.kind, 'managed');
    assert.equal(observed.phase.kind, 'failed');
    assert.deepEqual(observed.phase.runConflict, conflict);
    assert.equal(readFileSync(join(f.releases, 'switch.json'), 'utf8'), before);
  }
  const replacement = prepare('0.3.2'), recordPath = join(f.releases, '.updates', 'state.json');
  const failed = records.readUpdateRecord(f.releases).operation, failedRecord = readFileSync(recordPath);
  assert.throws(() => deploy(replacement, join(f.releases, first.facts.source)), error =>
    error instanceof Problem && error.reason?.kind === 'update_refused' && error.reason.reason === 'stale');
  assert.deepEqual(readFileSync(recordPath), failedRecord);

  const newOpId = deploy(replacement);
  const saved = records.readUpdateRecord(f.releases);
  assert.notEqual(newOpId, opId);
  assert.equal(saved.operation.opId, newOpId);
  assert.equal(saved.operation.phase, 'staged');
  assert.equal(saved.operation.candidate.facts.source, replacement.facts.source);
  assert.deepEqual(saved.lastResult, { opId, candidateId: failed.candidate.candidateId, reviewDigest: failed.reviewDigest,
    version: first.exactVersion, result: 'cancelled' });
  assert.equal(readFileSync(join(f.releases, 'switch.json'), 'utf8'), before);
});
