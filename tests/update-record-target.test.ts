/** A pending record names only the target this host runs, so an older reader can still read it. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { hostTarget, PACKAGE_TARGETS } from '@alpacawork/core/host-target';
import { holdReleases } from '../apps/backend/test-dist/release/layout.js';
import { readUpdateRecord, saveUpdateRecord, type UpdateOperation, type UpdateRecord } from '../apps/backend/test-dist/release/update-record.js';

const manifest = JSON.parse(readFileSync(new URL('./fixtures/npm-candidate-manifest.json', import.meta.url), 'utf8'));

test('a saved pending record lists only this host target when the package lists several', t => {
  const releases = mkdtempSync(join(tmpdir(), 'update-record-target-'));
  t.after(() => rmSync(releases, { recursive: true, force: true }));
  const target = hostTarget();
  assert(target, 'this test needs a supported host');
  assert(PACKAGE_TARGETS.length > 1, 'the package must list several targets');
  const candidate = {
    version: 1 as const, candidateId: randomUUID(), registryOrigin: 'http://127.0.0.1:9', packageName: manifest.name,
    exactVersion: manifest.version, tarball: 'http://127.0.0.1:9/alpacawork.tgz',
    integrity: 'sha512-' + Buffer.alloc(64).toString('base64'), metadataDigest: 'a'.repeat(64), edition: 'production' as const,
    facts: { ...manifest.alpacawork, targets: [...PACKAGE_TARGETS] }, engines: manifest.engines,
    environment: { managedNodeVersion: process.version, target, edition: 'production' as const }, expectedActive: null, changes: 'unknown' as const,
  };
  const operation: UpdateOperation = { opId: randomUUID(), workspace: releases, candidate, reviewDigest: 'b'.repeat(64),
    skills: { root: join(releases, 'skills'), place: ['alpacawork'] }, origin: 'manual', stagedAt: null, requiresNoRuns: false, phase: 'fetching', controller: null, failure: null };
  const state: UpdateRecord = { version: 4, offer: null, operation, lastResult: null, suppressedFailure: null, unreachableSince: null, lastCompletion: null };
  const unlock = holdReleases(releases);
  try { saveUpdateRecord(releases, state); } finally { unlock(); }

  const saved = JSON.parse(readFileSync(join(releases, '.updates', 'state.json'), 'utf8'));
  assert.deepEqual(saved.operation.candidate.facts.targets, [target]);
  assert.deepEqual(readUpdateRecord(releases).operation?.candidate.facts.targets, [target]);
});
