/** Rehearse a stopped repository deploy while the previous CLI still reads both handoff records. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { ControlStore } from '@alpacawork/db';
import { readPackageVersion } from '@alpacawork/core/package-version';
import { assertUpdateCompatibility } from '../apps/backend/test-dist/release/update-capabilities.js';
import { installationPath } from '../apps/backend/test-dist/installation/store.js';
import { saveJournal, type SwitchJournal } from '../apps/backend/test-dist/release/journal.js';
import { previousJournalSchema, previousRecordVersions, previousUpdateRecordSchema } from './fixtures/pre-automatic-update-records.ts';
import { assembleFixtureDistribution, fixtureCommit } from './helpers/distribution-fixture.ts';
import { managedUpdateFixture } from './helpers/managed-update.ts';
import { prepareUpdateFixtureRuntime } from './helpers/update-service.ts';

const runFile = promisify(execFile);
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));

test('a v3 deploy reads every publication during a failed and then successful v4 continuation', {
  skip: process.platform !== 'linux' && 'linux release fixture', timeout: 90_000,
}, async t => {
  const f = await managedUpdateFixture(t, { automatic: true });
  const repo = resolve('.');
  const source = fixtureCommit(repo, join(f.root, 'objects'), 'update record handoff');
  const target = join(f.releases, source);
  assembleFixtureDistribution(repo, join(f.root, 'target-build'), target, source, built => prepareUpdateFixtureRuntime(built, f.root));
  const opId = randomUUID(), facts = readPackageVersion(target);
  const { releases, workspace } = f;
  const stateFile = join(releases, '.updates', 'state.json'), settingsFile = join(releases, '.updates', 'settings.json');
  const journalFile = join(releases, 'switch.json');
  const installationFile = installationPath(f.installationEnvironment), installation = json(installationFile);
  const { owner, ...installationFields } = installation;
  const receipt = json(join(f.control, 'installed.json'));
  assert.equal(receipt.version, previousRecordVersions.receipt);
  const schema = json(join(f.release, 'SCHEMA.json'));
  const stopped: SwitchJournal = { version: 4, opId, workspace, old: f.release, target, previous: null,
    phase: 'old_stopped', skillsWriteStarted: false, schema: schema.control.version, control: schema.control, host: null };
  saveJournal(f.runtime.place, stopped);
  mkdirSync(join(releases, '.updates'), { recursive: true });
  writeFileSync(stateFile, JSON.stringify(previousUpdateRecordSchema.parse({
    version: 3, offer: null, lastResult: null, operation: {
      opId, workspace, candidate: { kind: 'prepared', origin: 'synthetic repository', candidateId: randomUUID(),
        facts, exactVersion: facts.version, edition: facts.edition, expectedActive: f.release },
      reviewDigest: 'a'.repeat(64), skills: { root: f.skills, place: ['alpacawork'] },
      phase: 'staged', controller: null, failure: null,
    },
  })));

  const audit = join(f.root, 'handoff-publications.jsonl'), preload = join(f.root, 'handoff-publications.mjs');
  // Observe the actual bytes after each atomic publication, even writes shorter than the old CLI's poll interval.
  writeFileSync(preload, `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const state = ${JSON.stringify(stateFile)}, journal = ${JSON.stringify(journalFile)}, audit = ${JSON.stringify(audit)};
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  rename(from, to);
  if (to === state || to === journal) fs.appendFileSync(audit, JSON.stringify({
    file: to, state: fs.readFileSync(state, 'utf8'), journal: fs.readFileSync(journal, 'utf8'),
  }) + '\\n');
};
syncBuiltinESMExports();
`);
  const publications = () => readFileSync(audit, 'utf8').trim().split('\n').map(line => {
    const { file, state, journal } = JSON.parse(line);
    return { file, state: previousUpdateRecordSchema.parse(JSON.parse(state)), journal: previousJournalSchema.parse(JSON.parse(journal)) };
  });
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('ALPACAWORK_'))),
    ...f.installationEnvironment, ALPACAWORK_MANAGED_RELEASES: releases,
    NODE_OPTIONS: `--import=${f.adapter} --import=${preload}` };
  const resume = () => runFile(process.execPath, [join(target, 'apps/backend/dist/release/update-controller.js'), 'continue', workspace, opId],
    { env, timeout: 30_000 });
  const assertHandoff = () => {
    const observed = previousJournalSchema.parse(json(journalFile));
    // The old assertJournalUpdateHandoff uses its writers' versions and the journal version it loaded.
    assertUpdateCompatibility(json(join(target, 'package.json')).alpacawork.update,
      { ...previousRecordVersions, installation: json(installationFile).version, receipt: receipt.version, journal: observed.version });
  };
  const changeStop = (pending: boolean) => {
    const store = new ControlStore(workspace);
    try {
      store.write(db => {
        // Keep the fixture Run ended. Its unpublished command is the only stop barrier.
        if (pending) {
          db.prepare(`INSERT INTO run_attempts(run_no,attempt_id,launch_json,completed_digest)
            VALUES ((SELECT min(id) FROM runs), 'synthetic-attempt', '{}', ?)`).run('a'.repeat(64));
          db.exec(`INSERT INTO run_commands(attempt_id,seq,command_id,type)
            VALUES ('synthetic-attempt', 1, 'synthetic-stop', 'stop')`);
        } else {
          db.exec("DELETE FROM run_commands WHERE command_id='synthetic-stop'");
          db.exec("DELETE FROM run_attempts WHERE attempt_id='synthetic-attempt'");
        }
      });
    } finally { store.close(); }
  };

  const originalInstallation = JSON.stringify({ ...installationFields, version: previousRecordVersions.installation, uid: Number(owner) });
  writeFileSync(installationFile, originalInstallation);
  assertHandoff();
  changeStop(true);
  await assert.rejects(resume(), /Committed stops have not all been published/);
  const failed = publications();
  assert.equal(failed[0]?.state.operation?.opId, opId);
  assert.ok(failed[0]?.state.operation?.controller, 'the claim is readable by the old poller');
  assert.equal(failed[0]?.journal.phase, 'old_stopped');
  const afterFailure = previousUpdateRecordSchema.parse(json(stateFile));
  assert.equal(afterFailure.operation?.controller, null);
  assert.equal(afterFailure.operation?.failure?.kind, 'application_failed');
  assert.match(afterFailure.operation?.failure?.cause ?? '', /Committed stops have not all been published/);
  assert.equal(afterFailure.operation?.failure?.runConflict, undefined);
  assert.equal(existsSync(settingsFile), false);

  changeStop(false);
  assert.equal(readFileSync(installationFile, 'utf8'), originalInstallation);
  assertHandoff();
  const { stdout } = await resume();
  assert.equal(readFileSync(installationFile, 'utf8'), originalInstallation);
  const ready = JSON.parse(stdout);
  assert.equal(typeof ready.webBuild, 'string');
  const completed = publications().slice(failed.length);
  assert.equal(completed[0]?.state.operation?.opId, opId);
  assert.ok(completed[0]?.state.operation?.controller);
  assert.equal(completed[0]?.journal.phase, 'old_stopped');
  assert.ok(completed.some(sample => sample.file === journalFile && sample.journal.phase === 'committed'
    && sample.state.operation?.opId === opId), 'the old CLI can observe commit before compaction');
  const finalState = previousUpdateRecordSchema.parse(json(stateFile));
  assert.equal(finalState.operation, null);
  assert.equal(finalState.lastResult?.opId, opId);
  assert.equal(finalState.lastResult?.result, 'committed');
  assert.deepEqual(previousJournalSchema.parse(json(journalFile)).ready,
    { release: ready.release, url: ready.url, generation: ready.generation });
  assert.equal(realpathSync(join(releases, 'current')), target);
  assert.deepEqual(json(settingsFile), { version: 1, policy: 'default-off' });

  f.operation.updateDecision(releases, () => f.operation.offerUpdateLocked(releases, null, json(journalFile)));
  assert.equal(json(stateFile).version, 4);
  assert.deepEqual(json(stateFile).lastResult, finalState.lastResult);
});
