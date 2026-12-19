import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { HistoryDetail } from '@alpacawork/contract';
import { formatReportDiff } from '@alpacawork/contract/report-diff';
import { RUN_FILES, runFolder } from '@alpacawork/contract/run';
import { listChangeHistory, readChangeHistory } from '@alpacawork/backend/test-dist/control/change-history.js';
import { prepareVersion } from '@alpacawork/backend/test-dist/control/deliverable-versions.js';
import { writeDeliverable } from '@alpacawork/backend/test-dist/control/deliverables.js';
import { runGitObservations } from '@alpacawork/backend/test-dist/runs/git-evidence.js';
import { recordRunGitHistory, type RunGitHistoryBatch } from '@alpacawork/backend/test-dist/runs/run-git-history.js';
import { startRunGitHistoryJob } from '@alpacawork/backend/test-dist/runs/run-git-job.js';
import { RunStore } from '@alpacawork/runs';
import { ChangeLog, ControlStore } from '@alpacawork/db';
import { initializeControlFixture, seedFixtureTask } from './helpers/control-fixture.ts';
import { createFixtureRun } from './helpers/run-fixture.ts';

function workspace(t: { after: (work: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), 'change-history-git-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = initializeControlFixture(root);
  const task = seedFixtureTask(root, project, 'Git history source');
  return { root, project, task };
}

const human = { kind: 'human' } as const;
const listGit = (db: Parameters<typeof listChangeHistory>[0], project: string) =>
  listChangeHistory(db, { project, kind: 'git', limit: 100 });

test('deliverable saves record new commit and PR references once with the save timestamp, not inherited parts', async t => {
  const { root, project, task } = workspace(t);
  const store = new ControlStore(root);
  t.after(() => store.close());
  const sha1 = 'a'.repeat(40), sha2 = 'b'.repeat(40);
  const pr = 'https://github.com/Acme/App/pull/42/files';
  const write = (op: string, input: Parameters<typeof writeDeliverable>[3]) => writeDeliverable(store, human, op, input);
  const firstOp = randomUUID();
  const firstInput = {
    kind: 'add' as const, target: { task: task.id, name: 'Release notes' },
    ...prepareVersion(root, { parts: [
      { kind: 'commit' as const, role: 'whole' as const, label: 'fix', ref: sha1, repo: 'https://github.com/acme/app.git' },
      { kind: 'pr' as const, role: 'whole' as const, label: 'pull', ref: pr },
    ] }),
  };
  const first = await write(firstOp, firstInput);
  assert.equal(first.body.number, 1);
  await write(firstOp, firstInput);
  const savedAt = String(store.connection.prepare('SELECT created_at FROM deliverable_versions WHERE deliverable_id=? AND number=1')
    .get(first.body.id)!.created_at);
  const initial = store.read(db => listGit(db, project));
  assert.equal(initial.entries.length, 2);
  const second = await write(randomUUID(), { kind: 'add', target: { id: first.body.id }, ...prepareVersion(root, {
    parts: [{ kind: 'file', role: 'whole', label: 'extra', path: 'extra.txt', bytes: Buffer.from('extra') }],
  }) });
  assert.equal(second.body.number, 2);
  assert.equal(store.read(db => listGit(db, project)).entries.length, 2, 'inherited commit and PR are not recorded again');
  const third = await write(randomUUID(), { kind: 'add', target: { id: first.body.id }, ...prepareVersion(root, {
    parts: [{ kind: 'commit', role: 'whole', label: 'fix', ref: sha2, repo: 'https://github.com/acme/app.git' }],
  }) });
  assert.equal(third.body.number, 3);
  const entries = store.read(db => listGit(db, project)).entries;
  assert.equal(entries.length, 3);
  const details: HistoryDetail[] = entries.map(entry => store.read(db => readChangeHistory(db, entry.seq)));
  const byRef = new Map(details.map(detail => [detail.git?.ref, detail] as const));
  assert.equal(byRef.size, 3);
  const commit = byRef.get(sha1)!;
  assert.equal(commit.entry.at, Date.parse(savedAt));
  assert.equal(commit.entry.action, 'referenced');
  assert.equal(commit.entry.project, project);
  assert.equal(commit.entry.task, task.id);
  assert.equal(commit.entry.actor, 'human');
  assert.deepEqual(commit.git, {
    type: 'commit', ref: sha1, url: `https://github.com/acme/app/commit/${sha1}`, status: 'unknown',
    deliverable: `D${first.body.id}`, version: 1, part: 'fix',
  });
  const pull = byRef.get('https://github.com/acme/app/pull/42')!;
  assert.equal(pull.git?.type, 'pr');
  assert.equal(pull.git?.url, 'https://github.com/acme/app/pull/42');
  assert.equal(pull.git?.status, 'unknown');
  assert.equal(pull.git?.deliverable, `D${first.body.id}`);
  assert.equal(pull.git?.version, 1);
  assert.equal(pull.git?.part, 'pull');
  const replacement = byRef.get(sha2)!;
  assert.equal(replacement.git?.version, 3);
  assert.equal(replacement.git?.part, 'fix');
});

test('a PR saved as a report-diff file links its existing diff part and ignores non-header mentions', async t => {
  const { root, project, task } = workspace(t);
  const store = new ControlStore(root);
  t.after(() => store.close());
  const prUrl = 'https://github.com/Acme/App/pull/42/files?diff=split#note';
  const report = formatReportDiff({
    source: { command: prUrl, repo: '/tmp/repo', base: { sha: '1'.repeat(40), written: 'base' },
      head: { sha: '2'.repeat(40), written: 'head' }, paths: [], url: prUrl },
    commits: null, files: [], patch: 'diff --git a/x b/x\n+change\n',
  });
  const plain = 'diff --git a/x b/x\n+see https://github.com/acme/app/pull/99\n';
  const added = await writeDeliverable(store, human, randomUUID(), {
    kind: 'add', target: { task: task.id, name: 'PR diff' },
    ...prepareVersion(root, { parts: [
      { kind: 'file', role: 'whole', label: 'pr', path: 'acme/app/pull-42.diff', bytes: Buffer.from(report) },
      { kind: 'file', role: 'whole', label: 'plain', path: 'plain.diff', bytes: Buffer.from(plain) },
    ] }),
  });
  const entries = store.read(db => listGit(db, project)).entries;
  assert.equal(entries.length, 1);
  const detail = store.read(db => readChangeHistory(db, entries[0]!.seq));
  assert.equal(detail.entry.title, 'PR #42');
  assert.equal(detail.entry.action, 'referenced');
  assert.deepEqual(detail.git, {
    type: 'pr', ref: 'https://github.com/acme/app/pull/42', url: 'https://github.com/acme/app/pull/42',
    status: 'unknown', deliverable: `D${added.body.id}`, version: 1, part: 'pr',
  });
  await writeDeliverable(store, human, randomUUID(), {
    kind: 'add', target: { id: added.body.id },
    ...prepareVersion(root, { parts: [
      { kind: 'file', role: 'whole', label: 'other', path: 'other.txt', bytes: Buffer.from('other') },
    ] }),
  });
  assert.equal(store.read(db => listGit(db, project)).entries.length, 1, 'the inherited diff part is not recorded again');
});

function runRow(root: string, task: string, at: string, status: 'succeeded' | 'failed' = 'succeeded') {
  const store = new RunStore(root, { busyTimeoutMs: 0 });
  try {
    return store.write(tx => {
      const run = createFixtureRun(store, tx, { task, placementId: 'fixture-git-placement', requestId: randomUUID(),
        agent: 'codex', role: 'owner', resumes: null, continues: false, session: null, caller: null, cwd: root,
        launch: { adapter: 'codex', env: [], argv: ['unused'], path: '/bin', values: {} } }, 'Synthetic run');
      const running = { ...run, state: 'running' as const, started_at: at, pids: { manager: null, agent: 4242 } };
      tx.update(running);
      tx.finish({ ...running, state: status, ended_at: at, reason: status === 'succeeded' ? null : 'exit' },
        status === 'succeeded' ? { state: 'present', text: 'done' } : { state: 'missing', text: null });
      return run.id;
    });
  } finally { store.close(); }
}

test('Run Git history records observed occurrences once from Runs, independent of analysis rows and periods', t => {
  const { root, project, task } = workspace(t);
  const store = new ControlStore(root);
  t.after(() => store.close());
  const runAt = '2026-12-19T06:05:00.000Z';
  const prUrl = 'https://github.com/Acme/App/pull/9';
  const first = runRow(root, task.id, runAt);
  // An analysis period excluding this Run and an analysis row do not decide whether history records it.
  mkdirSync(join(root, '.alpacawork'), { recursive: true });
  writeFileSync(join(root, '.alpacawork', 'analysis-tally-since'), '2099-01-01T00:00:00.000Z');
  const produced = {
    commits: [{ step: 1, sha: 'abcdef1234567', branch: 'feature/history' }],
    prs: [{ step: 2, url: prUrl, action: 'created' as const }, { step: 3, url: prUrl, action: 'merged' as const }],
  };
  const observations = runGitObservations(produced, step => step === 1 ? '2026-12-19T06:05:10.000Z'
    : step === 2 ? '2026-12-19T06:05:20.000Z' : '2026-12-19T06:05:30.000Z');
  const batch = [{ runId: first, observations }];
  store.write(db => recordRunGitHistory(db, batch));
  store.write(db => recordRunGitHistory(db, batch));
  const entries = store.read(db => listGit(db, project)).entries;
  assert.equal(entries.length, 3);
  const details = entries.map(entry => store.read(db => readChangeHistory(db, entry.seq)));
  const commit = details.find(detail => detail.git?.type === 'commit')!;
  assert.equal(commit.entry.at, Date.parse('2026-12-19T06:05:10.000Z'));
  assert.equal(commit.entry.action, 'committed');
  assert.equal(commit.entry.project, project);
  assert.equal(commit.entry.task, task.id);
  assert.equal(commit.entry.actor, 'run');
  assert.deepEqual(commit.git, {
    type: 'commit', ref: 'abcdef1234567', url: null, status: 'unknown', branch: 'feature/history',
  });
  const created = details.find(detail => detail.git?.type === 'pr' && detail.git.status === 'open')!;
  assert.equal(created.entry.at, Date.parse('2026-12-19T06:05:20.000Z'));
  assert.equal(created.entry.action, 'created');
  assert.equal(created.git?.ref, 'https://github.com/acme/app/pull/9');
  const merged = details.find(detail => detail.git?.type === 'pr' && detail.git.status === 'merged')!;
  assert.equal(merged.entry.at, Date.parse('2026-12-19T06:05:30.000Z'));
  assert.equal(merged.entry.action, 'merged');
  assert.equal(merged.git?.ref, 'https://github.com/acme/app/pull/9');

  store.write(db => {
    db.prepare('INSERT INTO analysis_run_skills(run_id,parser_version,state,names,observed_at) VALUES (?,?,?,?,?)')
      .run(Number(first.slice(1)), 3, 'complete', '[]', Date.parse(runAt));
  });
  store.write(db => recordRunGitHistory(db, batch));
  assert.equal(store.read(db => listGit(db, project)).entries.length, 3, 'analysis rows and re-ingest do not add or remove history');

  const second = runRow(root, task.id, '2026-12-19T06:07:00.000Z');
  const fallbackObservations = runGitObservations({ commits: [{ step: 0, sha: '1234567890ab', branch: null }],
    prs: [{ step: 0, url: 'https://github.com/acme/app/pull/10', action: 'created' }] });
  store.write(db => recordRunGitHistory(db, [{ runId: second, observations: fallbackObservations }]));
  const newer = store.read(db => listGit(db, project)).entries.slice(0, 2)
    .map(entry => store.read(db => readChangeHistory(db, entry.seq)));
  for (const detail of newer) assert.equal(detail.entry.at, Date.parse('2026-12-19T06:07:00.000Z'),
    'without a step end time the ended Run observation time is used');
  assert.equal(newer.find(detail => detail.git?.type === 'pr')?.entry.action, 'created');
});

test('the independent Run Git job observes a finished Run change without analysis rows or its period', async t => {
  const { root, project, task } = workspace(t);
  const store = new ControlStore(root);
  t.after(() => store.close());
  const since = Date.parse('2026-12-19T06:00:00.000Z');
  const old = runRow(root, task.id, '2026-12-19T05:59:00.000Z');
  assert.ok(old);
  const log = new ChangeLog();
  let resolveBatch!: (batch: RunGitHistoryBatch) => void;
  const batches: RunGitHistoryBatch[] = [];
  const received = new Promise<RunGitHistoryBatch>(resolve => { resolveBatch = resolve; });
  const stop = startRunGitHistoryJob(root, since, log, batch => {
    batches.push(batch);
    resolveBatch(batch);
  });
  t.after(async () => { await stop(); });
  const id = runRow(root, task.id, '2026-12-19T06:05:00.000Z');
  const folder = runFolder(root, id), command = 'git commit -m proof && gh pr create --fill';
  mkdirSync(folder, { recursive: true });
  const sha = 'abcdef1234567', pr = 'https://github.com/acme/app/pull/12';
  const rows = [
    { type: 'item.started', item: { type: 'command_execution', id: 'pr', command } },
    { type: 'item.completed', item: { type: 'command_execution', id: 'pr', command,
      aggregatedOutput: `[feature/history ${sha}] proof\n${pr}`, exitCode: 0 } },
  ];
  writeFileSync(join(folder, RUN_FILES.stdout), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  writeFileSync(join(folder, RUN_FILES.steps), [
    { event: 'start', line: 0, id: 'pr', at: '2026-12-19T06:05:01.000Z', source: 'observed',
      fingerprint: { line: command, bodyDigest: null }, parentId: null },
    { event: 'end', line: 0, id: 'pr', at: '2026-12-19T06:05:02.000Z', source: 'observed', state: 'done', output: null },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  log.append([{ kind: 'run', id }]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const batch = await Promise.race([received, new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Run Git job did not report the finished Run')), 5_000);
  })]).finally(() => { if (timer) clearTimeout(timer); });
  assert.equal(batches.length >= 1, true);
  assert.deepEqual(batch.map(item => item.runId), [id]);
  store.write(db => recordRunGitHistory(db, batch));
  const entries = store.read(db => listGit(db, project)).entries;
  assert.equal(entries.length, 2, 'the Run before the history boundary is not backfilled');
  const details = entries.map(entry => store.read(db => readChangeHistory(db, entry.seq)));
  assert.equal(details.find(detail => detail.git?.type === 'commit')?.entry.at, Date.parse('2026-12-19T06:05:02.000Z'));
  assert.equal(details.find(detail => detail.git?.type === 'commit')?.git?.branch, 'feature/history');
  assert.equal(details.find(detail => detail.git?.type === 'pr')?.git?.ref, 'https://github.com/acme/app/pull/12');
});
