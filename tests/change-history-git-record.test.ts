import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { HistoryDetail } from '@alpacawork/contract';
import { formatReportDiff } from '@alpacawork/contract/report-diff';
import { RUN_FILES, runFolder } from '@alpacawork/contract/run';
import { maintenance } from '@alpacawork/backend/test-dist/maintenance.js';
import { listChangeHistory, readChangeHistory, summarizeChangeHistory } from '@alpacawork/backend/test-dist/control/change-history.js';
import { prepareVersion } from '@alpacawork/backend/test-dist/control/deliverable-versions.js';
import { writeDeliverable } from '@alpacawork/backend/test-dist/control/deliverables.js';
import type { RunGitObservation } from '@alpacawork/backend/test-dist/runs/git-evidence.js';
import { recordRunGitHistory } from '@alpacawork/backend/test-dist/runs/run-git-history.js';
import { recordFileChanges } from '@alpacawork/backend/test-dist/control/file-changes.js';
import { RunGitScanner } from '@alpacawork/backend/test-dist/runs/run-git-scan.js';
import { observedRunGit } from '@alpacawork/backend/test-dist/runs/run-step-evidence.js';
import { startRunGitImport } from '@alpacawork/backend/test-dist/receiver/run-git-import.js';
import { RunStore } from '@alpacawork/runs';
import { ChangeLog, ControlStore, controlDatabasePath, packagedMigrationFiles } from '@alpacawork/db';
import { createModelRowMigrationScene } from '../scripts/dev-fixtures/model-row-migration-scene.ts';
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

test('the migration replaces the copy in saved Git entries with their source and keeps what they show', async t => {
  const home = mkdtempSync(join(tmpdir(), 'change-history-git-migration-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const unsourced = join(home, 'unsourced');
  createModelRowMigrationScene(unsourced);
  const old = new DatabaseSync(controlDatabasePath(unsourced));
  old.exec(`INSERT INTO change_history(at,kind,target_id,title,action,git_json)
    VALUES (1,'git','ccccccc','Commit','referenced','{"type":"commit","ref":"ccccccc"}')`);
  old.close();
  await assert.rejects(maintenance(unsourced, 'migrate'), /existing database is preserved/, 'an entry without a source stops it');

  const root = join(home, 'workspace');
  createModelRowMigrationScene(root);
  await maintenance(root, 'migrate');
  const store = new ControlStore(root);
  t.after(() => store.close());
  const shown = store.read(db => listGit(db, 'P2').entries.map(({ seq }) => {
    const { entry } = readChangeHistory(db, root, seq, () => true);
    return [entry.target.id, entry.title, entry.action, entry.git];
  }));
  const sha = 'a'.repeat(40), pr = 'https://github.com/acme/app/pull/7';
  assert.deepEqual(shown, [
    [pr, 'PR #7', 'merged', { url: pr, merged: true, titled: false, branch: null, deliverable: null }],
    ['bbbbbbbbb', 'bbbbbbb', 'committed', { url: null, merged: false, titled: false, branch: 'feature/example', deliverable: null }],
    [sha, 'aaaaaaa', 'referenced', { url: `https://github.com/acme/app/commit/${sha}`, merged: false, titled: false, branch: null,
      deliverable: { id: 'D4', version: 1, part: 'commit' } }],
  ]);
  const found = (q: string) => store.read(db => listChangeHistory(db, { q, limit: 10 })).entries.map(entry => entry.target.id);
  assert.deepEqual([found('PR #7'), found('feature/exam'), found(sha)], [[pr], ['bbbbbbbbb'], [sha]]);
  store.write(db => recordRunGitHistory(db, [{ runId: 'R7', observations: [
    { at: null, action: 'merged', ref: pr, sha: 'c'.repeat(40) },
  ] }]));
  assert.equal(store.read(db => listGit(db, 'P2')).entries.length, 3, 'reading the same Run again adds nothing');
});

test('the migration gives each commit and pull request one home, named by its whole SHA or address', () => {
  const db = new DatabaseSync(':memory:');
  const known = 'abc1234'.padEnd(40, '1'), twin = 'def5678'.padEnd(40, '2'), sure = 'eee9999'.padEnd(40, '3'), merge = 'c'.repeat(40);
  const pull = 'https://github.com/acme/app/pull/7', at = '2026-12-24T00:00:00.000Z';
  db.exec('PRAGMA foreign_keys=OFF');
  const migrations = packagedMigrationFiles('control'), index = migrations.findIndex(({ name }) => name === '20261226150000_git_refs');
  for (const { sql } of migrations.slice(0, index)) for (const statement of sql) db.exec(statement);
  const task = db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,revision,created_at,updated_at)
    VALUES (?,?,?,?,?,?,'active','todo',0,1,?,?)`);
  task.run('project', 'project', 1, null, null, 'Synthetic', at, at);
  task.run('task', 'task', 2, 'project', 'project', 'Build', at, at);
  db.exec(`
    INSERT INTO git_refs(ref,repo,sha,patch_id,replaced_by) VALUES
      ('abc1234','/copy/app','${known}','patch',NULL),('def5678','/copy/app','${twin}',NULL,'abc1234'),('${pull}','/copy/app','${merge}',NULL,NULL);
    INSERT INTO git_ref_files(ref,path) VALUES ('abc1234','a.txt'),('${pull}','b.txt');
    INSERT INTO blobs(digest,bytes,stored_at) VALUES ('${'d'.repeat(64)}',1,'${at}');
    INSERT INTO deliverables(id,task_id,name,created_at) VALUES (1,'task','Result','${at}');
    INSERT INTO deliverable_versions(id,deliverable_id,number,created_at,source) VALUES (1,1,1,'${at}','person');
    INSERT INTO deliverable_parts(id,kind,blob,path,ref,repo) VALUES
      (1,'commit',NULL,NULL,'${sure.toUpperCase()}','https://github.com/acme/app'),(2,'file','${'d'.repeat(64)}','pull-7.diff',NULL,NULL),
      (3,'file','${'d'.repeat(64)}','plain.txt',NULL,NULL),
      (4,'commit',NULL,NULL,'${sure}','/local/clone'),(5,'file','${'d'.repeat(64)}','Acme/App/pull-8.diff',NULL,NULL),
      (6,'file','${'d'.repeat(64)}','acme/pull-tools/pull-42.diff',NULL,NULL),(7,'file','${'d'.repeat(64)}','acme/app/pull-request.diff',NULL,NULL);
    INSERT INTO version_parts(version_id,role,label,ordinal,part_id) VALUES (1,'whole','commit',0,1),(1,'whole','diff',1,2),(1,'whole','plain',2,3);
    INSERT INTO change_history(seq,at,kind,target_id,title,action,run_id,git_branch,work_copy) VALUES
      (1,1,'git','${known}','By the work copy','committed',NULL,NULL,'/copy/app'),(2,2,'git','abc1234','By the Run','committed',1,'main',NULL),
      (3,3,'git','eee9999','In short','committed',2,NULL,NULL),(4,4,'git','0123456','Unknown here','committed',2,NULL,NULL),
      (6,6,'git','${pull}','PR #7','merged',1,NULL,NULL),(7,7,'git','${pull}','PR #7','merged',2,NULL,NULL);
    INSERT INTO change_history(seq,at,kind,target_id,title,action,deliverable_version_id,deliverable_part) VALUES (5,5,'git','${pull}','PR #7','referenced',1,'diff');`);
  for (const statement of migrations[index]!.sql) db.exec(statement);
  const all = (sql: string) => db.prepare(sql).all().map(row => Object.values(row));
  assert.deepEqual(all("SELECT seq,target_id,title FROM change_history WHERE action='committed' ORDER BY seq"),
    [[2, known, 'By the Run'], [3, sure, 'In short'], [4, '0123456', 'Unknown here']]);
  assert.deepEqual(all("SELECT seq FROM change_history WHERE action='merged'"), [[6]]);
  assert.deepEqual(all('SELECT ref,remote,merge_sha,repo,patch_id,replaced_by FROM git_refs ORDER BY ref'), [
    [known, null, null, '/copy/app', 'patch', null], [twin, null, null, '/copy/app', null, known],
    [sure, 'https://github.com/acme/app', null, null, null, null], [pull, null, merge, '/copy/app', null, null]]);
  assert.deepEqual(all('SELECT ref,path FROM git_ref_files ORDER BY path'), [[known, 'a.txt'], [pull, 'b.txt']]);
  assert.deepEqual(all('SELECT ref FROM deliverable_parts ORDER BY id'), [[sure], [pull], [null], [sure], ['https://github.com/acme/app/pull/8'],
    ['https://github.com/acme/pull-tools/pull/42'], [null]]);
  assert.deepEqual(all("SELECT * FROM pragma_foreign_key_check WHERE parent<>'runs'"), []);
  assert.deepEqual(all("SELECT rowid FROM change_history_search('\"By the Run\"')"), [[2]]);
  assert.throws(() => db.exec(`INSERT INTO deliverable_parts(kind,ref) VALUES ('commit','${'9'.repeat(40)}')`), /Unknown commit/);
  assert.throws(() => db.exec(`INSERT INTO change_history(at,kind,target_id,title,action,run_id) VALUES (9,'git','${known}','Again','committed',9)`), /UNIQUE/);
  db.close();
});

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
  assert.deepEqual(new Set(initial.entries.map(entry => entry.taskTitle)), new Set(['Git history source']));
  for (const q of ['history source', 'gi', 'PR #42']) {
    const found = store.read(db => listChangeHistory(db, { project, kind: 'git', q }));
    assert.equal(found.entries.length, q.startsWith('PR') ? 1 : 2, `search: ${q}`);
  }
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
  const details: HistoryDetail[] = entries.map(entry => store.read(db => readChangeHistory(db, root, entry.seq, () => true)));
  const byRef = new Map(details.map(detail => [detail.entry.target.id, detail] as const));
  assert.equal(byRef.size, 3);
  const commit = byRef.get(sha1)!;
  assert.equal(commit.entry.at, Date.parse(savedAt));
  assert.equal(commit.entry.action, 'referenced');
  assert.equal(commit.entry.project, project);
  assert.equal(commit.entry.task, task.id);
  assert.equal(commit.entry.actor, 'human');
  assert.deepEqual(commit.entry.git, { url: `https://github.com/acme/app/commit/${sha1}`, merged: false, titled: false, branch: null,
    deliverable: { id: `D${first.body.id}`, version: 1, part: 'fix' } });
  const pull = byRef.get('https://github.com/acme/app/pull/42')!;
  assert.deepEqual(pull.entry.git, { url: 'https://github.com/acme/app/pull/42', merged: false, titled: false, branch: null,
    deliverable: { id: `D${first.body.id}`, version: 1, part: 'pull' } });
  const replacement = byRef.get(sha2)!;
  assert.equal(replacement.entry.git?.deliverable?.version, 3);
  assert.equal(replacement.entry.git?.deliverable?.part, 'fix');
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
  const detail = store.read(db => readChangeHistory(db, root, entries[0]!.seq, () => true));
  assert.equal(detail.entry.title, 'PR #42');
  assert.equal(detail.entry.action, 'referenced');
  assert.deepEqual(detail.entry.git, { url: 'https://github.com/acme/app/pull/42', merged: false, titled: false, branch: null,
    deliverable: { id: `D${added.body.id}`, version: 1, part: 'pr' } });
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
  const prUrl = 'https://github.com/acme/app/pull/9';
  const first = runRow(root, task.id, runAt);
  // An analysis period excluding this Run and an analysis row do not decide whether history records it.
  mkdirSync(join(root, '.alpacawork'), { recursive: true });
  writeFileSync(join(root, '.alpacawork', 'analysis-tally-since'), '2099-01-01T00:00:00.000Z');
  const made: RunGitObservation = { action: 'committed', ref: commitSha('abc'), at: '2026-12-18T23:00:00.000Z', branch: 'feature/history',
    title: 'Keep the history', remote: 'https://github.com/acme/app.git', replaces: null };
  const observations: RunGitObservation[] = [made,
    { action: 'created', ref: prUrl, at: '2026-12-19T06:05:20.000Z', title: 'Faster export' },
    { action: 'merged', ref: prUrl, at: '2026-12-19T06:05:30.000Z', sha: commitSha('def') }];
  const batch = [{ runId: first, observations }];
  store.write(db => recordRunGitHistory(db, batch));
  store.write(db => recordRunGitHistory(db, batch));
  const entries = store.read(db => listGit(db, project)).entries;
  assert.equal(entries.length, 3);
  // A way into a task's changes counts them as one line a task and day of the reader's calendar, and each commit and
  // pull request once. The commit is a day earlier in UTC than the pull request, and the same day in Tokyo.
  const summary = (timeZone: string) => store.read(db => summarizeChangeHistory(db, { taskTree: task.id, timeZone }));
  assert.deepEqual(summary('UTC'), { lines: 2, settings: 0, git: 2, latest: [] });
  assert.deepEqual(summary('Asia/Tokyo'), { lines: 1, settings: 0, git: 2, latest: [] });
  const details = entries.map(entry => store.read(db => readChangeHistory(db, root, entry.seq, () => true)));
  const commit = details.find(detail => detail.entry.action === 'committed')!;
  assert.equal(commit.entry.at, Date.parse('2026-12-18T23:00:00.000Z'));
  assert.equal(commit.entry.action, 'committed');
  assert.equal(commit.entry.project, project);
  assert.equal(commit.entry.task, task.id);
  assert.equal(commit.entry.actor, 'run');
  assert.deepEqual(commit.entry.git, { url: `https://github.com/acme/app/commit/${made.ref}`, merged: false, titled: true, branch: 'feature/history', deliverable: null });
  assert.deepEqual([commit.entry.target.id, commit.entry.title], [made.ref, 'Keep the history']);
  const created = details.find(detail => detail.entry.action === 'created')!;
  assert.equal(created.entry.git?.merged, true, 'how a pull request stands is said once for it, whichever entry shows it');
  assert.equal(created.entry.at, Date.parse('2026-12-19T06:05:20.000Z'));
  assert.equal(created.entry.action, 'created');
  assert.equal(created.entry.target.id, 'https://github.com/acme/app/pull/9');
  const merged = details.find(detail => detail.entry.action === 'merged')!;
  assert.equal(merged.entry.at, Date.parse('2026-12-19T06:05:30.000Z'));
  assert.equal(merged.entry.action, 'merged');
  assert.equal(merged.entry.target.id, 'https://github.com/acme/app/pull/9');
  assert.deepEqual([created.entry.title, merged.entry.title], ['Faster export', 'Faster export'], 'an entry recorded without the title takes it from another');

  store.write(db => {
    db.prepare('INSERT INTO analysis_run_skills(run_id,parser_version,state,names,observed_at) VALUES (?,?,?,?,?)')
      .run(Number(first.slice(1)), 3, 'complete', '[]', Date.parse(runAt));
  });
  store.write(db => recordRunGitHistory(db, batch));
  assert.equal(store.read(db => listGit(db, project)).entries.length, 3, 'analysis rows and re-ingest do not add or remove history');

  const second = runRow(root, task.id, '2026-12-19T06:07:00.000Z');
  const amended = commitSha('abd');
  const fallbackObservations: RunGitObservation[] = [{ ...made, ref: amended, at: null, replaces: made.ref },
    { action: 'created', ref: 'https://github.com/acme/app/pull/10', at: null }];
  store.write(db => recordRunGitHistory(db, [{ runId: second, observations: fallbackObservations }]));
  const newer = store.read(db => listGit(db, project)).entries.slice(0, 2)
    .map(entry => store.read(db => readChangeHistory(db, root, entry.seq, () => true)));
  for (const detail of newer) assert.equal(detail.entry.at, Date.parse('2026-12-19T06:07:00.000Z'),
    'without a step end time the ended Run observation time is used');
  assert.equal(newer.find(detail => detail.entry.action === 'created')?.entry.git?.merged, false);
  store.write(db => recordRunGitHistory(db, batch));
  assert.deepEqual(store.read(db => listGit(db, project)).entries.filter(entry => entry.action === 'committed').map(entry => entry.target.id),
    [amended], 'an amended commit gives its place to the new one, and does not come back');
});

const jsonl = (rows: unknown[]) => rows.map(row => JSON.stringify(row) + '\n').join('');

const commitSha = (short: string) => short.padEnd(40, '0');

/** A step and what its journal says Git showed at its end. */
function gitStep(id: string, line: number, at: string, sha: string | null, output = '') {
  const command = [sha && 'git commit -qm proof', output && 'gh pr create --fill'].filter(Boolean).join(' && ');
  return {
    stdout: jsonl([
      { type: 'item.started', item: { type: 'command_execution', id, command } },
      { type: 'item.completed', item: { type: 'command_execution', id, command, aggregatedOutput: output, exitCode: 0 } },
    ]),
    journal: jsonl([{ event: 'end', line, id, at, source: 'observed', state: 'done', output: null,
      ...(sha && { git: { commits: [{ sha: commitSha(sha), at, branch: 'history', subject: 'proof', remote: null }], merged: [] } }) }]),
  };
}

async function until(check: () => boolean, description: string) {
  const deadline = performance.now() + 5_000;
  while (!check()) {
    assert.ok(performance.now() < deadline, description);
    await delay(20);
  }
}

test('the receiver recovers late and partial Git evidence, failed saves and process restart', async t => {
  const { root, project, task } = workspace(t);
  let store = new ControlStore(root);
  const since = Date.parse('2026-12-19T06:00:00.000Z');
  const at = (time: string) => `2026-12-19T${time}.000Z`;
  writeFileSync(join(root, '.alpacawork', 'analysis-tally-since'), '2099-01-01T00:00:00.000Z');
  const missed = runRow(root, task.id, at('06:04:00'));
  const peer = runRow(root, task.id, at('06:04:30'));
  const id = runRow(root, task.id, at('06:05:00'));
  const folder = runFolder(root, id);
  mkdirSync(folder, { recursive: true });

  function writeRun(time: string, sha: string, run = runRow(root, task.id, at(time))) {
    const path = runFolder(root, run);
    const step = gitStep('commit', 0, at(time), sha);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, RUN_FILES.stdout), step.stdout);
    writeFileSync(join(path, RUN_FILES.steps), step.journal);
    return run;
  }

  writeRun('05:59:00', 'aaa0000');
  const later = writeRun('06:06:00', 'bbb0000');
  const first = gitStep('initial', 0, at('06:05:02'), 'ccc0000', 'https://github.com/acme/app/pull/12');
  const readable = gitStep('readable', 2, at('06:05:04'), 'eee0000');
  const late = gitStep('late', 4, at('06:05:03'), null, 'https://github.com/acme/app/pull/13');
  const afterRestart = gitStep('after-restart', 2, at('06:06:05'), 'ab10000');
  const tail = late.stdout.length - 4;
  const stdout = join(folder, RUN_FILES.stdout), journal = join(folder, RUN_FILES.steps);
  const details = () => store.read(db => listGit(db, project).entries.map(entry => readChangeHistory(db, root, entry.seq, () => true)));
  const refs = () => details().map(({ entry: { target: { id } } }) => /^[a-f0-9]{40}$/.test(id) ? id.slice(0, 7) : id);
  const hasObservation = (runId: string) =>
    Boolean(store.read(db => db.prepare('SELECT 1 FROM run_git_observations WHERE run_id=?').get(Number(runId.slice(1)))));
  const log = new ChangeLog();
  let failures = 0;
  const stop = startRunGitImport(root, since, log, async work => {
    try { return await work(); }
    catch (error) { failures++; throw error; }
  }, 100);
  let child: ReturnType<typeof fork> | undefined, childExit: Promise<unknown[]> | undefined;
  try {
    log.append([{ kind: 'run', id }, { kind: 'run', id: later }]);
    await until(() => refs().includes('bbb0000') && hasObservation(later), 'the receiver should import the later Run');

    store.write(db => db.exec(`CREATE TRIGGER fail_git_save BEFORE INSERT ON change_history
      WHEN NEW.action = 'created' BEGIN SELECT RAISE(ABORT, 'synthetic Git save failure'); END`));
    // Put a healthy Run and a failing Run in the same sweep to verify per-Run rollback isolation.
    writeRun('06:04:30', 'fff0000', peer);
    writeFileSync(journal, first.journal);
    writeFileSync(stdout, first.stdout);
    await until(() => failures > 0 && refs().includes('fff0000'),
      'the healthy sibling Run should commit while the failing Run rolls back');
    assert.deepEqual(refs().sort(), ['bbb0000', 'fff0000'], 'the first reference must roll back when the second insert fails');
    assert.equal(hasObservation(peer), true, 'the committed sibling Run records its observation snapshot');
    assert.equal(hasObservation(id), false, 'a failed save must not mark the Run observed');

    store.write(db => db.exec('DROP TRIGGER fail_git_save'));
    await until(() => refs().length === 4 && hasObservation(id), 'the receiver should retry the failed transaction');
    const [latest, ...rest] = details();
    assert.equal(latest?.entry.target.id, commitSha('bbb0000'));
    const initial = rest.filter(detail => detail.entry.target.id !== commitSha('fff0000'));
    assert.ok(initial.every(detail => detail.entry.at === Date.parse(at('06:05:02'))));
    assert.equal(initial.find(detail => detail.entry.action === 'committed')?.entry.git?.branch, 'history');

    appendFileSync(journal, readable.journal);
    appendFileSync(stdout, readable.stdout + late.stdout.slice(0, tail));
    await until(() => refs().includes('eee0000'), 'complete evidence before the torn line should be saved');
    // Complete the torn stdout line before its step time becomes available.
    appendFileSync(stdout, late.stdout.slice(tail));
    await delay(250);
    assert.equal(refs().length, 5);
    appendFileSync(journal, late.journal);
    await until(() => refs().includes('https://github.com/acme/app/pull/13'), 'the receiver should read the late step time');
    assert.deepEqual(refs().slice(0, 3), ['bbb0000', 'eee0000', 'https://github.com/acme/app/pull/13']);
    assert.equal(details()[2]?.entry.at, Date.parse(at('06:05:03')));

    await stop();
    writeRun('06:04:00', 'ddd0000', missed);
    // Append new evidence to a Run that was already marked observed before restart.
    appendFileSync(join(runFolder(root, later), RUN_FILES.stdout), afterRestart.stdout);
    appendFileSync(join(runFolder(root, later), RUN_FILES.steps), afterRestart.journal);
    store.close();
    store = new ControlStore(root, { busyTimeoutMs: 1_000 }, true);
    const entry = join(root, 'restart-git-import.mjs');
    writeFileSync(entry, `
      import { ChangeLog } from ${JSON.stringify(import.meta.resolve('@alpacawork/db'))};
      import { startRunGitImport } from ${JSON.stringify(import.meta.resolve('@alpacawork/backend/test-dist/receiver/run-git-import.js'))};
      const stop = startRunGitImport(${JSON.stringify(root)}, ${since}, new ChangeLog(), async work => work());
      process.once('message', async () => { await stop(); process.disconnect(); });
    `);
    child = fork(entry, { execArgv: [] });
    childExit = once(child, 'exit');
    await until(() => refs().includes('ddd0000') && refs().includes('ab10000'),
      'a fresh process should import a Run missed during downtime and new evidence on an observed Run');
    child.send('stop');
    assert.deepEqual(await childExit, [0, null]);
    assert.deepEqual(refs().sort(), [
      'ab10000', 'bbb0000', 'ccc0000', 'ddd0000', 'eee0000', 'fff0000',
      'https://github.com/acme/app/pull/12', 'https://github.com/acme/app/pull/13',
    ]);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    await childExit;
    await stop();
    store.close();
  }
});

test('Run Git scanning does not re-parse unchanged evidence past 8192 Runs and rebuilds safely', t => {
  const { root, project, task } = workspace(t);
  const at = '2026-12-19T06:05:00.000Z';
  const since = Date.parse('2026-12-19T06:00:00.000Z');
  const count = 8193;
  const totalRuns = count + 1; // The extra Run starts without stdout to verify late arrival at scale.
  const firstRun = runRow(root, task.id, at);
  const store = new ControlStore(root);
  t.after(() => store.close());

  store.write(db => {
    const template = db.prepare('SELECT record FROM runs WHERE id=?').get(Number(firstRun.slice(1)))!;
    const base = JSON.parse(String(template.record)) as Record<string, unknown>;
    const baseReq = db.prepare('SELECT * FROM requests WHERE id=?').get(String(base.requestId))!;
    const insertReq = db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,wait_cycle_id,
      head_run_id,about_run_id,mode,body,purpose,author,submitted_at,delivery_state)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const insertRun = db.prepare(`INSERT INTO runs(id,record,prompt,result,result_state) VALUES (?,?,?,?,?)`);
    for (let id = 2; id <= totalRuns; id++) {
      const requestId = `req-scale-${id}`;
      insertReq.run(requestId, baseReq.task_id, baseReq.placement_id, baseReq.placement_revision, baseReq.task_hash,
        null, null, null, baseReq.mode, baseReq.body, baseReq.purpose, baseReq.author, baseReq.submitted_at, baseReq.delivery_state);
      insertRun.run(id, JSON.stringify({ ...base, id: `R${id}`, requestId }), 'Synthetic run', 'done', 'present');
    }
    db.prepare('UPDATE run_sequence SET next_number=? WHERE singleton=1').run(totalRuns + 1);
  });

  const secret = 'TOP_SECRET_VALUE_MUST_NOT_BE_RECORDED';
  const plainStdout = jsonl([{ type: 'item.completed', item: { type: 'agent_message', id: 'm1', text: secret } }]);
  const gitCommit = (line: number, sha: string, time: string) =>
    gitStep(`c-${line}`, line, time, sha, secret);
  const gitRunIds = new Set([1, 2048, 4096, 6144, count]);

  mkdirSync(join(root, '.alpacawork', 'runs'), { recursive: true });
  for (let id = 1; id <= count; id++) {
    const dir = runFolder(root, `R${id}`);
    mkdirSync(dir);
    if (gitRunIds.has(id)) {
      const step = gitCommit(0, id.toString(16).padStart(7, '0'), '2026-12-19T06:05:10.000Z');
      writeFileSync(join(dir, RUN_FILES.stdout), step.stdout);
      writeFileSync(join(dir, RUN_FILES.steps), step.journal);
    } else {
      writeFileSync(join(dir, RUN_FILES.stdout), plainStdout);
    }
  }
  const lateId = totalRuns;
  mkdirSync(runFolder(root, `R${lateId}`));

  let parseCalls = 0;
  const readEvidence: typeof observedRunGit = (folder, adapter, cwd) => {
    parseCalls++;
    return observedRunGit(folder, adapter, cwd);
  };
  const sweep = (scanner: RunGitScanner) => {
    parseCalls = 0;
    let batches = 0;
    scanner.requestScan();
    while (scanner.hasPendingWork()) {
      const { batch, issues } = scanner.step(read => store.read(read), 1_000);
      assert.deepEqual(issues, []);
      if (batch.length) {
        batches++;
        store.write(db => recordRunGitHistory(db, batch));
      }
    }
    return { parseCalls, batches };
  };

  const scanner = new RunGitScanner(root, since, { readEvidence });
  const firstPass = sweep(scanner);
  assert.equal(firstPass.parseCalls, count, 'first pass parses every Run that has evidence');
  assert.equal(store.read(db => Number(db.prepare('SELECT count(*) AS n FROM run_git_observations').get()!.n)), count);
  assert.equal(store.read(db => listGit(db, project).entries.length), gitRunIds.size);

  // Neither the derived observation index nor Git history stores output bodies or secrets.
  const snapshots = store.read(db => db.prepare('SELECT snapshot FROM run_git_observations').all().map(row => String(row.snapshot)));
  assert.ok(snapshots.every(snap => /^\d+:\d+:\d+:\d+:\d+\/(?:\d+:\d+:\d+:\d+:\d+)?$/.test(snap)));
  assert.equal(store.read(db => Number(db.prepare("SELECT count(*) AS n FROM change_history WHERE title LIKE ? OR git_branch LIKE ?")
    .get(`%${secret}%`, `%${secret}%`)!.n)), 0);

  const secondPass = sweep(scanner);
  assert.deepEqual(secondPass, { parseCalls: 0, batches: 0 }, 'second pass past 8192 Runs re-parses zero unchanged Runs');

  const restarted = new RunGitScanner(root, since, { readEvidence });
  assert.deepEqual(sweep(restarted), { parseCalls: 0, batches: 0 }, 'restart re-parses zero unchanged Runs');

  // Mutate one already-observed Run and deliver evidence for the late Run.
  const updatedStep = gitCommit(2, 'feed001', '2026-12-19T06:06:00.000Z');
  appendFileSync(join(runFolder(root, 'R1'), RUN_FILES.stdout), updatedStep.stdout);
  appendFileSync(join(runFolder(root, 'R1'), RUN_FILES.steps), updatedStep.journal);
  const lateStep = gitCommit(0, 'feed002', '2026-12-19T06:06:10.000Z');
  writeFileSync(join(runFolder(root, `R${lateId}`), RUN_FILES.stdout), lateStep.stdout);
  writeFileSync(join(runFolder(root, `R${lateId}`), RUN_FILES.steps), lateStep.journal);

  const deltaPass = sweep(restarted);
  assert.equal(deltaPass.parseCalls, 2, 'only the changed Run and late Run are parsed');
  assert.equal(store.read(db => Number(db.prepare('SELECT count(*) AS n FROM run_git_observations').get()!.n)), totalRuns);
  assert.equal(store.read(db => listGit(db, project).entries.length), gitRunIds.size + 2);
  assert.deepEqual(sweep(restarted), { parseCalls: 0, batches: 0 });

  // Dropping the derived observation table rebuilds cleanly without duplicating Git history entries.
  store.write(db => db.exec('DELETE FROM run_git_observations'));
  const rebuildPass = sweep(restarted);
  assert.equal(rebuildPass.parseCalls, totalRuns);
  assert.equal(store.read(db => Number(db.prepare('SELECT count(*) AS n FROM run_git_observations').get()!.n)), totalRuns);
  assert.equal(store.read(db => listGit(db, project).entries.length), gitRunIds.size + 2, 'rebuild produces zero duplicates');
  assert.deepEqual(sweep(restarted), { parseCalls: 0, batches: 0 });
});

test('a link once known stays, one merge has one entry, and a Run keeps a commit whose difference is recorded already', t => {
  const { root, task } = workspace(t), store = new ControlStore(root);
  t.after(() => store.close());
  const [first, second] = ['a', 'b'].map(letter => letter.repeat(40)) as [string, string], pull = 'https://github.com/acme/app/pull/7';
  const runs = [1, 2].map(() => runRow(root, task.id, '2026-12-19T06:05:00.000Z'));
  const batch = (sha: string): Parameters<typeof recordFileChanges>[1] => ({ contents: [], stopped: [], started: [], baseline: [], files: [], gone: [], states: [], logs: [], refs: [], named: [],
    commits: [{ copy: '/copy', repository: '/copy', remote: '/a/local/clone', sha, subject: 'The same change', at: 1, files: ['/copy/a'], patchId: 'patch', touched: true, project: null, writer: null, replaces: null }] });
  const committed = (ref: string) => ({ action: 'committed' as const, ref, at: null, branch: 'main', title: 'The same change', remote: 'https://github.com/acme/app.git', replaces: null });
  const shown = () => store.connection.prepare("SELECT target_id FROM change_history WHERE kind='git' ORDER BY seq").all().map(row => row.target_id);
  store.write(db => { recordFileChanges(db, batch(first)); recordFileChanges(db, batch(second)); });
  assert.deepEqual(shown(), [first], 'the same difference applied again adds nothing by itself');
  store.write(db => recordRunGitHistory(db, runs.map(runId => ({ runId, observations: [committed(second), { action: 'merged', ref: pull, at: null, sha: first }] }))));
  assert.deepEqual(shown(), [first, second, pull]);
  store.write(db => recordFileChanges(db, batch(second)));
  assert.equal(store.connection.prepare('SELECT remote FROM git_refs WHERE ref=?').get(second)!.remote, 'https://github.com/acme/app.git');

  // Amending a commit takes its place alone, whatever else holds the same difference and whoever tells it first.
  const [third, fourth, unknown] = ['c', 'd', 'e'].map(letter => letter.repeat(40)) as [string, string, string];
  const amended = (sha: string, previous: string) => { const next = batch(sha); Object.assign(next.commits[0]!, { patchId: `patch of ${sha[0]}`, replaces: previous }); return next; };
  store.write(db => recordFileChanges(db, amended(third, second)));
  assert.deepEqual(shown(), [first, pull, third]);
  store.write(db => recordFileChanges(db, amended(fourth, unknown)));
  assert.deepEqual(shown(), [first, pull, third, fourth]);
  // The Run that amended twice is told from the last, and the watcher finds the first commit after that.
  const [one, two, three] = ['1', '2', '3'].map(digit => digit.repeat(40)) as [string, string, string], runId = runs[0]!;
  store.write(db => recordRunGitHistory(db, [{ runId, observations: [committed(one)] }]));
  store.write(db => recordRunGitHistory(db, [{ runId, observations: [{ ...committed(three), replaces: two }, { ...committed(two), replaces: one }] }]));
  store.write(db => recordFileChanges(db, { ...batch(one), commits: [{ ...batch(one).commits[0]!, patchId: 'another' }] }));
  assert.deepEqual(shown(), [first, pull, third, fourth, three]);
});
