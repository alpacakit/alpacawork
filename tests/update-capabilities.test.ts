/** Every persisted handoff record uses the same target compatibility rule. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { controlSchemaManifest } from '@alpacawork/db';
import { updateCapabilities, assertUpdateCompatibility, assertUpdateHandoff, UpdateCompatibilityError } from '../apps/backend/test-dist/release/update-capabilities.js';
import { loadJournal, saveJournal, type SwitchJournal } from '../apps/backend/test-dist/release/journal.js';
import { readUpdateRecord, type PreparedCandidate } from '../apps/backend/test-dist/release/update-record.js';
import type { NpmCandidate } from '../apps/backend/test-dist/release/npm-records.js';
import { introducedRecordVersions, previousJournalSchema, previousRecordVersions, previousUpdateRecordSchema, type PreviousUpdateRecord } from './fixtures/pre-automatic-update-records.ts';

test('every existing and newly introduced handoff record has a declared path to the current version', () => {
  const capabilities = updateCapabilities();
  const expected = [...Object.keys(previousRecordVersions), ...Object.keys(introducedRecordVersions)];
  assert.deepEqual(Object.keys(capabilities.records).sort(), expected.sort());
  assert.doesNotThrow(() => assertUpdateCompatibility(capabilities, previousRecordVersions));
  assert.doesNotThrow(() => assertUpdateCompatibility(capabilities, introducedRecordVersions));
});

test('the update reader migrates valid v3 records and rejects mixed or invalid records', t => {
  const releases = mkdtempSync(join(tmpdir(), 'update-record-migration-'));
  t.after(() => rmSync(releases, { recursive: true, force: true }));
  mkdirSync(join(releases, '.updates'));
  const file = join(releases, '.updates', 'state.json');
  const write = (record: unknown) => writeFileSync(file, JSON.stringify(record));
  const idle = { version: 3, offer: null, operation: null, lastResult: null } as const;
  const digest = 'a'.repeat(64), control = controlSchemaManifest(), target = 'linux-x64-glibc';
  const facts: NpmCandidate['facts'] = { source: 'b'.repeat(40), edition: 'production', format: 'synthetic',
    schema: { control, host: control.history }, update: updateCapabilities(), skills: { sha256: digest }, targets: [target] };
  const npm: NpmCandidate = { version: 1, candidateId: 'npm-candidate', exactVersion: '0.1.15', facts, edition: 'production',
    registryOrigin: 'http://127.0.0.1:9', packageName: 'alpacawork', tarball: 'http://127.0.0.1:9/package.tgz',
    integrity: 'sha512-' + Buffer.alloc(64).toString('base64'), metadataDigest: digest,
    engines: { node: '>=24.16.0' }, environment: { managedNodeVersion: '24.16.0', target, edition: 'production' },
    expectedActive: null, changes: 'unknown' };
  const prepared: PreparedCandidate = { kind: 'prepared', origin: 'synthetic deploy', candidateId: 'prepared-candidate',
    exactVersion: npm.exactVersion, facts, edition: npm.edition, expectedActive: null };
  const operation: NonNullable<PreviousUpdateRecord['operation']> = { opId: 'synthetic-operation', workspace: join(releases, 'workspace'),
    candidate: npm, reviewDigest: digest, skills: { root: join(releases, 'skills'), place: ['alpacawork'] },
    phase: 'fetching', controller: null, failure: null };
  const defaults = { version: 4, suppressedFailure: null, unreachableSince: null, lastCompletion: null };
  const failure = { kind: 'application_failed', category: 'other', cause: 'Database differs',
    runConflict: { reason: 'database', runs: 1 } } as const;
  const deployed = { ...operation, candidate: prepared, phase: 'staged' } as const;
  const failed = { ...operation, phase: 'failed', failure } as const;
  for (const record of [idle, { ...idle, offer: npm, operation }, { ...idle, operation: deployed }, { ...idle, operation: failed }]) {
    previousUpdateRecordSchema.parse(record);
    write(record);
    const op = record.operation;
    assert.deepEqual(readUpdateRecord(releases), { ...record, ...defaults, operation: op && {
      ...op, origin: 'manual', stagedAt: null, requiresNoRuns: false,
      ...(op === deployed ? { installationMethod: 'deploy' } : {}),
    } });
    assert.equal(readFileSync(file, 'utf8'), JSON.stringify(record));
  }
  for (const extra of [{ suppressedFailure: null }, { unreachableSince: null }, { lastCompletion: null }]) {
    write({ ...idle, ...extra });
    assert.throws(() => readUpdateRecord(releases), { kind: 'record_invalid' });
  }
  for (const extra of [{ origin: 'manual' }, { stagedAt: null }, { requiresNoRuns: false }, { installationMethod: 'deploy' },
    { failure: { ...failure, runConflict: { reason: 'stops', runs: 1 } } }, { controller: { pid: 0, started: 'invalid' } }]) {
    write({ ...idle, operation: { ...operation, ...extra } });
    assert.throws(() => readUpdateRecord(releases), { kind: 'record_invalid' });
  }
});

test('a committed v4 journal retains the previous release’s strict readiness shape', t => {
  const releases = mkdtempSync(join(tmpdir(), 'update-journal-'));
  t.after(() => rmSync(releases, { recursive: true, force: true }));
  const workspace = join(releases, 'workspace'), place = { releases, workspace };
  mkdirSync(join(workspace, '.alpacawork'), { recursive: true });
  const journal: SwitchJournal = { version: 4, opId: 'synthetic-operation', workspace, old: null,
    target: join(releases, 'target'), previous: null, phase: 'committed', skillsWriteStarted: false,
    schema: null, ready: { release: 'target', url: 'http://127.0.0.1:9', generation: 'synthetic-generation' } };
  saveJournal(place, journal);
  const file = join(releases, 'switch.json');
  assert.deepEqual(previousJournalSchema.parse(JSON.parse(readFileSync(file, 'utf8'))).ready, journal.ready);
  writeFileSync(file, JSON.stringify({ ...journal, ready: { ...journal.ready, webBuild: 'synthetic-build' } }));
  assert.throws(() => loadJournal(place), /webBuild/);
});

test('handoff checks each record, accepts declared migrations and preserves unknown target records', t => {
  const root = mkdtempSync(join(tmpdir(), 'update-capabilities-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const place = {releases:root, workspace:join(root, 'workspace')};
  const put = (update:unknown) => writeFileSync(join(root, 'package.json'), JSON.stringify({alpacawork:{update}}));
  const current = updateCapabilities();
  for (const saved of [false, true]) {
    if (saved) writeFileSync(join(root, 'switch.json'), JSON.stringify({version:4, skillsWriteStarted:false, opId:'synthetic', workspace:place.workspace,
      old:null, target:'/synthetic-target', previous:null, phase:'committed', schema:null}));
    put(current); assert.doesNotThrow(() => assertUpdateHandoff(root, place));
    for (const name of Object.keys(current.records)) {
      const missing:any = structuredClone(current); delete missing.records[name]; put(missing);
      assert.throws(() => assertUpdateHandoff(root, place), new RegExp(name));
      const future:any = structuredClone(current), from = future.records[name].write;
      future.records[name] = {read:[from,999], write:999, migrate:[]}; put(future);
      assert.throws(() => assertUpdateHandoff(root, place), UpdateCompatibilityError);
      future.records[name].migrate = [{from,to:999}]; put(future);
      assert.doesNotThrow(() => assertUpdateHandoff(root, place));
      future.records[name].read = [999]; put(future);
      assert.throws(() => assertUpdateHandoff(root, place), UpdateCompatibilityError);
    }
  }
  const extra:any = structuredClone(current); extra.records.service = {read:[3],write:3,migrate:[]}; put(extra);
  assert.doesNotThrow(() => assertUpdateHandoff(root, place));
  put({...current,handoff:999}); assert.throws(() => assertUpdateHandoff(root, place), /handoff/);
  put({}); assert.throws(() => assertUpdateHandoff(root, place), UpdateCompatibilityError);
  writeFileSync(join(root, 'switch.json'), JSON.stringify({version:3})); put(current);
  assert.throws(() => assertUpdateHandoff(root, place), /Unsupported switch journal/);
});
