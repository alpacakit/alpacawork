import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { test, type TestContext } from 'node:test';
import { ControlStore, type ChangeLog } from '@alpacawork/db';
import { changeGroupsSchema, exclusionRule, historyFilesSchema, historyListSchema, type ChangeGroup, type HistoryEntry } from '@alpacawork/contract';
import { startChangeWatch } from '@alpacawork/backend/test-dist/changes/job.js';
import { ChangeWatcher } from '@alpacawork/backend/test-dist/changes/watcher.js';
import type { PressedWrite } from '@alpacawork/backend/test-dist/changes/writers.js';
import { exclusionTest } from '@alpacawork/backend/test-dist/changes/exclusion-rules.js';
import { addExclusion, readExclusions, setExclusions } from '@alpacawork/backend/test-dist/control/change-exclusions.js';
import { createGroup, deleteGroup, readGroupDefinitions } from '@alpacawork/backend/test-dist/control/change-groups.js';
import { hasUnreadBefore, listChangeHistory, readChangeHistory, readChanges, summarizeChangeHistory } from '@alpacawork/backend/test-dist/control/change-history.js';
import { entryFiles, readEntryFiles } from '@alpacawork/backend/test-dist/changes/entry-files.js';
import { describePath, groupPlaces, holdsSecret, secretText, isUnwatchable } from '@alpacawork/backend/test-dist/changes/places.js';
import { recordGitReference } from '@alpacawork/backend/test-dist/control/change-history-record.js';
import { readWatchedState, recordFileChanges, unresolvedReferences } from '@alpacawork/backend/test-dist/control/file-changes.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { NO_AGENT_CONFIG } from './coordinator-caller.fixture.ts';
import { initialControlDocument } from '@alpacawork/raw';
import { TaskRepository } from '@alpacawork/backend/test-dist/control/task-store.js';
import { initializeControlFixture } from './helpers/control-fixture.ts';

function folders(t: TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-change-watch-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'workspace'), home = join(base, 'home'), repo = join(base, 'repo'), copy = join(base, 'copy');
  for (const folder of [root, join(home, '.claude', 'skills', 'release'), join(repo, 'tests')]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(root, 'config.yaml'), NO_AGENT_CONFIG);
  const project = initializeControlFixture(root);
  const write = (path: string, text: string) => writeFileSync(join(base, path), text);
  const git = (dir: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  write('home/.claude/skills/release/SKILL.md', 'one\n');
  // An instructions file is a place of its own, not a folder.
  write('home/.claude/CLAUDE.md', 'rules\n');
  write('repo/tests/a.test.ts', 'a1\n');
  write('repo/readme.md', 'readme\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'Start');
  git(repo, 'worktree', 'add', '-q', '-b', 'work', copy);
  return { base, root, home, repo, copy, project, write, git };
}

/** A watcher looked with by hand, so nothing waits for the file system's notices. */
function watched(t: TestContext, projects: (at: ReturnType<typeof folders>) => { id: string; path: string }[] = () => []) {
  const at = folders(t), store = new ControlStore(at.root);
  t.after(() => store.close());
  const group = store.write(db => createGroup(db, { name: 'Tests', paths: [join(at.repo, 'tests')] }));
  const open = () => new ChangeWatcher({ root: at.root, home: at.home,
    setup: () => ({ groups: store.read(readGroupDefinitions), projects: projects(at) }), state: store.read(readWatchedState),
    unresolved: () => store.read(unresolvedReferences),
    save: async batch => { store.write(db => recordFileChanges(db, batch)); return true; } });
  let watcher = open();
  t.after(() => watcher.close());
  const rows = (id?: number): HistoryEntry[] =>
    store.read(db => listChangeHistory(db, id === undefined ? {} : { group: id },
      held => groupPlaces(held, { home: at.home, projects: projects(at).map(({ path }) => path) }).map(({ path }) => path))).entries;
  return { ...at, store, group, rows, look: () => watcher.sweep(),
    press: (write: PressedWrite) => watcher.pressed(write),
    addGroup: (paths: string[]) => store.write(db => createGroup(db, { name: 'More', paths })),
    read: ({ unread }: { unread?: number | null }) => store.write(db => readChanges(db, { marks: [unread!] }, () => [])),
    removeGroup: (id: number) => store.write(db => deleteGroup(db, id)),
    files: (entry: HistoryEntry) => readEntryFiles(store.read(db => entryFiles(db, entry, null))),
    contents: () => Number(store.read(db => db.prepare('SELECT count(*) AS total FROM change_contents').get())!.total),
    writer: (entry: HistoryEntry, task: string) => store.write(db => recordFileChanges(db, { started: [], stopped: [], baseline: [], contents: [], files: [], commits: [],
      states: [], logs: [], gone: [], refs: [], named: [{ kind: entry.target.kind as 'file' | 'git', target: entry.target.id, at: entry.at, writer: { actor: 'run', task } }] })),
    restart: async () => { await watcher.close(); watcher = open(); } };
}

test('a file outside Git has one row a day, which goes when the file holds again what it held', async t => {
  const { look, rows, write, home, read, files } = watched(t);
  await look();
  assert.deepEqual(rows(), [], 'what was there when watching began is no change');
  const skill = 'home/.claude/skills/release/SKILL.md';
  write(skill, 'one\ntwo\n');
  await look();
  write(skill, 'one\ntwo\nthree\n');
  await look();
  assert.deepEqual(rows().map(({ target, action, files, actor }) => ({ target, action, files, actor })),
    [{ target: { kind: 'skill', id: join(home, '.claude/skills/release') }, action: 'updated', files: 1, actor: null }]);
  // Read, the row is new again once its files change again.
  read(rows()[0]!);
  assert.equal(rows()[0]!.unread, null);
  write(skill, 'one\ntwo\nthree\nfour\n');
  await look();
  const shown = await files(rows()[0]!);
  write(skill, 'one\ntwo\nthree\nfour\nfive\n');
  await look();
  read(shown);
  assert.notEqual(rows()[0]!.unread, null, 'the text read was older than what the row holds');
  write(skill, 'one\n');
  await look();
  assert.deepEqual(rows(), []);
});

test('a skill the server writes for a person who pressed is theirs, not an update of alpacawork', async t => {
  const { look, rows, write, home, press } = watched(t);
  const skills = join(home, '.agents/skills'), makers = () => Object.fromEntries(rows().map(({ title, actor }) => [title, actor]));
  for (const name of ['pressed', 'beside', '.alpacawork']) mkdirSync(join(skills, name), { recursive: true });
  for (const name of ['pressed', 'beside']) write(`home/.agents/skills/${name}/SKILL.md`, 'one\n');
  await look();
  const held = { id: randomUUID(), path: join(skills, 'pressed'), from: Date.now() };
  press({ ...held, to: null });
  write('home/.agents/skills/pressed/SKILL.md', 'two\n');
  write('home/.agents/skills/beside/SKILL.md', 'two\n');
  await look();
  assert.deepEqual(makers(), { pressed: 'human', beside: null }, 'found while the server still writes');
  // The record of alpacawork's own skills is written as one of them is placed by a press, too.
  write('home/.agents/skills/.alpacawork/installed.json', '{}');
  write('home/.agents/skills/pressed/SKILL.md', 'three\n');
  press({ ...held, to: Date.now() });
  await look();
  assert.equal(makers().pressed, 'human', 'found once it is over');
});

test('a skill in the folder only one agent reads is in the history', async t => {
  const { look, rows, write, home } = watched(t);
  mkdirSync(join(home, '.grok/skills/own'), { recursive: true });
  write('home/.grok/skills/own/SKILL.md', 'one\n');
  await look();
  write('home/.grok/skills/own/SKILL.md', 'two\n');
  await look();
  assert.deepEqual(rows().map(({ target }) => target), [{ kind: 'skill', id: join(home, '.grok/skills/own') }]);
});

test('the instruction files of a project are in the history, in a repository and outside one', async t => {
  const { base, look, rows, store, write } = watched(t, ({ base, repo }) => [{ id: 'P1', path: repo }, { id: 'P2', path: join(base, 'plain') }]);
  mkdirSync(join(base, 'plain'));
  write('plain/AGENTS.md', 'one\n');
  await look();
  write('plain/AGENTS.md', 'two\n');
  write('repo/CLAUDE.md', 'new\n');
  write('repo/readme.md', 'not one of them\n');
  await look();
  const instructions = store.write(db => createGroup(db, { name: 'Instructions', records: ['instructions'] }));
  assert.deepEqual(rows(instructions).map(({ target, title }) => [target.kind, title]).sort(), [['file', 'plain/AGENTS.md'], ['git', 'repo/CLAUDE.md']]);
});

test('an instruction file Git ignores is watched as a file, also once it comes to be ignored', async t => {
  const { look, rows, write } = watched(t, ({ repo }) => [{ id: 'P1', path: repo }]);
  write('repo/.git/info/exclude', 'CLAUDE.local.md\n');
  write('repo/CLAUDE.local.md', 'one\n');
  await look();
  write('repo/CLAUDE.local.md', 'two\n');
  write('repo/AGENTS.md', 'one\n');
  await look();
  const shown = () => rows().map(({ target, title }) => [target.kind, title]);
  assert.deepEqual(shown(), [['file', 'repo/CLAUDE.local.md']], 'what is not committed shows only in a group');
  write('repo/.git/info/exclude', 'CLAUDE.local.md\nAGENTS.md\n');
  await look();
  assert.deepEqual(shown(), [['file', 'repo/CLAUDE.local.md']], 'being ignored changes no file');
  write('repo/AGENTS.md', 'two\n');
  await look();
  assert.deepEqual(shown().sort(), [['file', 'repo/AGENTS.md'], ['file', 'repo/CLAUDE.local.md']]);
});

test('a group shows its files however many places it is about', async t => {
  const { base, group, look, store, write } = watched(t);
  await look();
  write('repo/tests/a.test.ts', 'a2\n');
  await look();
  const places = Array.from({ length: 2000 }, (_, at) => join(base, `project-${at}`, 'CLAUDE.md'));
  const titles = (held: string[]) => store.read(db => listChangeHistory(db, { group }, () => held)).entries.map(entry => entry.title);
  assert.deepEqual(titles([...places, join(base, 'repo/tests')]), ['tests']);
  assert.deepEqual(titles([...places, join(base, 'repo/test')]), []);
});

test('a file several changed in a day names each of them, in the order they first did', async t => {
  const { look, rows, write, writer, base, addGroup } = watched(t);
  mkdirSync(join(base, 'notes'));
  const notes = addGroup([join(base, 'notes')]);
  await look();
  for (const task of ['T1', 'T2', 'T1']) {
    write('notes/a.md', `${task} ${Math.random()}\n`);
    await look();
    writer(rows(notes)[0]!, task);
  }
  const [row] = rows(notes);
  assert.deepEqual([row!.action, row!.task, row!.writers.map(({ task }) => task)], ['created', 'T1', ['T1', 'T2']]);
});

test('a file changed by a task of a project is in the changes of that project alone', async t => {
  const { look, project, root, store, write, writer, rows, base, addGroup } = watched(t);
  const [here, elsewhere] = store.write(db => {
    const tasks = new TaskRepository(root, db);
    const made = (parentId: string | null, kind: 'project' | 'task') => tasks.create(kind, id => ({ values: {}, ...kind === 'project' && { settings: { color: '#39659b' } },
      meta: initialControlDocument(id, parentId, id, { kind, userRequested: false, actor: { kind: 'human' } }) }));
    return [made(project, 'task'), made(made(null, 'project'), 'task')];
  });
  const notes = ['a', 'b', 'c'].map(name => join(base, `${name}.md`)), group = addGroup(notes);
  await look();
  for (const name of ['a', 'b', 'c']) write(`${name}.md`, 'one\n');
  await look();
  for (const entry of rows(group)) if (entry.title !== 'c.md') writer(entry, entry.title === 'a.md' ? here! : elsewhere!);
  const of = (scope: { taskProject?: string; project?: string; group?: number }) => store.read(db => listChangeHistory(db, scope, () => notes)).entries.map(entry => entry.title);
  assert.deepEqual([of({ taskProject: project, group }), of({ taskProject: project })], [['a.md'], ['a.md']]);
  assert.equal(of({ group }).length, 3);
  // The workspace group still includes unassigned files when the global project picker is used.
  assert.equal(of({ project, group }).length, 3);
  assert.deepEqual(of({ project }), []);
});

test('a place that may not be read leaves the other places watched', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async t => {
  const { look, rows, write, base, home, addGroup } = watched(t);
  mkdirSync(join(base, 'closed'));
  chmodSync(join(base, 'closed'), 0);
  try {
    addGroup([join(base, 'closed', 'x'), join(base, 'closed')]);
    await look();
    write('home/.claude/skills/release/SKILL.md', 'one\ntwo\n');
    await look();
    assert.deepEqual(rows().map(({ target }) => target.id), [join(home, '.claude/skills/release')]);
    assert.equal((await describePath(join(base, 'closed', 'x'), home, async () => false)).state, 'missing');
  } finally { chmodSync(join(base, 'closed'), 0o700); }
});

test('what a file held is kept only while a place or a row still names it', async t => {
  const { look, write, contents } = watched(t);
  await look();
  const skill = 'home/.claude/skills/release/SKILL.md', start = contents();
  for (const text of ['two\n', 'three\n', 'four\n']) { write(skill, text); await look(); }
  assert.equal(contents(), start + 1, 'what it held before today, and what it holds now');
  write(skill, 'one\n');
  await look();
  assert.equal(contents(), start);
});

test('a folder added around a watched one, or taken away again, keeps the rows there are', async t => {
  const { look, rows, write, base, repo, home, group, addGroup, removeGroup } = watched(t);
  mkdirSync(join(base, 'notes/deep'), { recursive: true });
  write('notes/deep/a.md', 'one\n');
  const notes = addGroup([join(base, 'notes/deep')]);
  write('copy/readme.md', 'changed before anything watched it\n');
  await look();
  write('copy/tests/a.test.ts', 'a1\na2\n');
  write('notes/deep/a.md', 'two\n');
  await look();
  const seen = () => [...rows(group), ...rows(notes)].map(({ action, target, at, files }) => ({ action, kind: target.kind, at, files }));
  const before = seen();
  assert.deepEqual(before.map(({ action, files }) => [action, files]), [['uncommitted', 1], ['updated', 1]]);
  const around = addGroup([repo, join(base, 'notes')]);
  await look();
  assert.deepEqual(seen(), before);
  assert.deepEqual(rows(around).map(({ action, files }) => [action, files]).sort(), [['uncommitted', 2], ['updated', 1]]);
  removeGroup(around);
  await look();
  assert.deepEqual(seen(), before);
  addGroup([join(home, 'other'), join(repo, 'docs')]);
  await look();
  assert.deepEqual(seen(), before, 'a place beside the others brings no row');
  write('notes/deep/a.md', 'one\n');
  await look();
  assert.deepEqual(rows(notes), []);
});

test('no group watches a whole home folder, or what alpacawork writes itself', () => {
  for (const path of ['/', '~/', '/home', '/home/me', '/home/me/work/.alpacawork/db']) assert.equal(isUnwatchable(path, '/home/me'), true, path);
  for (const path of ['~/work', '/home/me/.claude', '/etc/hosts']) assert.equal(isUnwatchable(path, '/home/me'), false, path);
});

test('the text of files that hold keys is neither kept nor shown', async t => {
  for (const name of ['.env', '.env.local', 'prod.env', '.credentials.json', 'credentials', '.git-credentials', 'hosts.yml', 'token.json', 'service-account.json',
    'oauth_creds.json', '.claude.json', '.mcp.json', 'auth.json', '.npmrc', 'id_ed25519', 'server.pem', 'app.secrets.yaml', 'api_key.txt', '.vault-token',
    'id_ed25519_github', 'id_rsa.old', 'deploy_key', 'ssh_host_ed25519_key', '.env~', '.envrc.local', '.dev.vars', '.kube/config', '.aws/config', '.ssh/config', '.docker/config.json'])
    assert.equal(holdsSecret(`/x/${name}`), true, name);
  for (const name of ['.env.example', 'SKILL.md', 'token-usage.md', 'tokens.css', 'secret-scan.ts', 'settings.json', 'package.json', 'config.toml', 'id_rsa.pub', 'design-tokens.json', '.dev.vars.example', 'monkey', 'config'])
    assert.equal(holdsSecret(`/x/${name}`), false, name);
  assert.equal(secretText(`key: sk-ant-${'a1'.repeat(16)}`), true);
  // The largest text that is read holds up no other change, whatever stands in it.
  const started = performance.now();
  assert.equal(secretText('sk-loading-'.repeat(23_000)), false);
  assert.ok(performance.now() - started < 2_000);
  // Whatever the file is called, on either side of the change and in Git too.
  const { look, rows, files, write, git, repo, contents, group } = watched(t), key = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk\n';
  await look();
  const kept = contents();
  write('home/.claude/skills/release/SKILL.md', `one\ntoken: ghp_${'a1'.repeat(18)}\n`);
  write('repo/tests/a.test.ts', key);
  await look();
  assert.equal(contents(), kept, 'nothing of it is kept');
  const withheld = async (id?: number) => (await files(rows(id)[0]!)).files.map(({ before, after, withheld }) => ({ before, after, withheld }));
  const secret = [{ before: null, after: null, withheld: 'secret' }];
  assert.deepEqual([await withheld(), await withheld(group)], [secret, secret]);
  write('home/.claude/skills/release/SKILL.md', 'one\ntwo\n');
  git(repo, 'commit', '-qam', 'Add a key');
  await look();
  assert.deepEqual(await withheld(group), secret);
});

test('a place in Git that a group names again soon goes on from where it was', async t => {
  const { look, rows, write, repo, copy, group, removeGroup, addGroup } = watched(t);
  await look();
  write('copy/tests/a.test.ts', 'a1\na2\n');
  await look();
  const before = rows(group);
  assert.deepEqual(before.map(({ action, workCopy }) => [action, workCopy]), [['uncommitted', copy]]);
  removeGroup(group);
  await look();
  const again = addGroup([join(repo, 'tests')]);
  await look();
  assert.deepEqual(rows(again), before);
  removeGroup(again);
  await look();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 6 * 60_000 });
  await look();
  assert.deepEqual(rows(addGroup([join(repo, 'tests')])), [], 'it is watched no longer');
});

test('uncommitted work shows only in its group and becomes the commit, also when the server was stopped meanwhile', async t => {
  const { look, restart, rows, writer, write, git, copy, group } = watched(t);
  await look();
  write('copy/tests/a.test.ts', 'a1\na2\n');
  write('copy/readme.md', 'outside the place\n');
  await look();
  assert.deepEqual(rows(group).map(({ action, workCopy, files, fileNames }) => ({ action, workCopy, files, fileNames })), [{ action: 'uncommitted', workCopy: copy, files: 1, fileNames: ['a.test.ts'] }]);
  assert.deepEqual(rows(), []);
  writer(rows(group)[0]!, 'T1');
  await restart();
  git(copy, 'commit', '-qam', 'Add a case');
  const first = git(copy, 'rev-parse', 'HEAD');
  await look();
  assert.deepEqual(rows(group).map(({ action, target, title, task, files, fileNames }) => ({ action, id: target.id, title, task, files, fileNames })),
    [{ action: 'committed', id: first, title: 'Add a case', task: 'T1', files: 1, fileNames: ['a.test.ts'] }], 'whoever wrote it is still known');
  write('copy/tests/a.test.ts', 'a1\na2\na3\n');
  git(copy, 'commit', '-qa', '--amend', '--no-edit');
  await look();
  assert.deepEqual(rows(group).map(({ target }) => target.id), [git(copy, 'rev-parse', 'HEAD')], 'an amended commit takes the place of the one before');
});

test('a commit is counted once through a rebase, and what others committed is not counted', async t => {
  const { look, rows, write, git, repo, copy, group } = watched(t);
  write('copy/tests/b.test.ts', 'b\n');
  await look();
  assert.deepEqual(rows(group), [], 'what was uncommitted when the place was added is no change');
  git(copy, 'add', '.');
  git(copy, 'commit', '-qm', 'Add b');
  await look();
  const [mine] = rows(group);
  assert.equal(mine?.action, 'committed');
  git(repo, 'checkout', '-q', '-b', 'other');
  write('repo/tests/c.test.ts', 'c\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'Add c');
  await look();
  const before = rows(group).map(({ target }) => target.id);
  assert.equal(before.length, 2);
  git(copy, 'rebase', '-q', 'other');
  await look();
  assert.deepEqual(rows(group).map(({ target }) => target.id), before);
});

test('a pull request an agent opened reads as merged once a fetch brings its merge, also after the Run ended', async t => {
  const { root, repo, copy, look, rows, store, git } = watched(t);
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
  await look();
  store.write(db => {
    db.prepare('INSERT INTO runs(id,record) VALUES (1,?)').run(JSON.stringify({ id: 'R1', role: 'automation', state: 'succeeded',
      automation: { kind: 'agent', operationId: 'one', automationId: 'A1', runNumber: 1, deadlineAt: '2026-12-26T00:00:00.000Z' } }));
    recordGitReference(db, { at: Date.now(), project: null, task: null, actor: 'automation', type: 'pr', action: 'created',
      ref: 'https://github.com/acme/app/pull/12', source: { runId: 1, branch: null } });
  });
  const { seq } = rows().find(({ action }) => action === 'created')!;
  const merged = () => store.read(db => readChangeHistory(db, root, seq, () => true)).entry.git?.merged;
  await look();
  assert.equal(merged(), false);
  // What a fetch leaves: a commit GitHub made, on the remote's branch.
  git(copy, '-c', 'user.name=GitHub', '-c', 'user.email=noreply@github.com', 'commit', '-q', '--allow-empty', '-m', 'Add search (#12)');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'work');
  await look();
  assert.equal(merged(), true);
});

test('the rules leave files out as a .gitignore does, wherever a link to them leads', t => {
  const { base, home } = folders(t);
  mkdirSync(join(base, 'elsewhere/synced'), { recursive: true });
  symlinkSync(join(base, 'elsewhere/synced'), join(home, '.claude/skills/synced'));
  const left = (rules: string, ...paths: string[]) => { const test = exclusionTest(rules, home); return paths.map(path => test(join(base, path))); };
  assert.deepEqual(left('~/.claude/skills/synced/', 'elsewhere/synced/a/SKILL.md', 'home/.claude/skills/release/SKILL.md'), [true, false]);
  assert.deepEqual(left('# all tables\n*.tsv\n!keep.tsv', 'repo/a.tsv', 'repo/keep.tsv', 'repo/a.ts', 'repo/A.TSV'), [true, false, false, false]);
  assert.deepEqual(left('cache/\ndocs/*.md', 'repo/x/cache/a', 'repo/cache', 'repo/docs/a.md', 'repo/docs/in/a.md'), [true, false, true, false]);
  assert.deepEqual(left(`${join(home, '.claude/*/release')}`, 'home/.claude/skills/release/SKILL.md', 'repo/release/SKILL.md'), [true, false]);
  mkdirSync(join(base, 'linked/.git'), { recursive: true });
  mkdirSync(join(base, 'linked/real'));
  writeFileSync(join(base, 'linked/AGENTS.md'), 'a');
  for (const [to, at] of [['AGENTS.md', 'CLAUDE.md'], ['real', 'skills'], ['../elsewhere', 'out'], ['gone', 'dangling']] as const)
    symlinkSync(to, join(base, 'linked', at));
  symlinkSync(join(base, 'linked/AGENTS.md'), join(home, 'AGENTS.md'));
  assert.deepEqual(left('~/AGENTS.md', 'linked/AGENTS.md'), [true], 'outside Git a link has no changes of its own');
  assert.deepEqual(left(`*.md\n!${join(base, 'linked/CLAUDE.md')}`, 'linked/CLAUDE.md', 'linked/AGENTS.md'), [false, true]);
  for (const [link, to] of [['CLAUDE.md', 'linked/AGENTS.md'], ['skills', 'linked/real/a.md'], ['out', 'elsewhere/a.md'], ['dangling', 'linked/gone']] as const)
    assert.deepEqual(left(exclusionRule(join(base, 'linked', link), 'file'), `linked/${link}`, to), [true, false], `the link ${link} alone`);
  assert.deepEqual(left(`${join(base, 'linked/skills')}/`, 'linked/real/a.md'), [true], 'what is in a linked folder');
  const odd = join(base, 'repo/[id] *.txt');
  assert.deepEqual(left(exclusionRule(odd, 'file'), 'repo/[id] *.txt', 'repo/i x.txt'), [true, false]);
});

test('what the rules leave out goes from every list and count, and is back unread when they go', async t => {
  const { look, rows, files, write, home, store, group, addGroup } = watched(t);
  await look();
  mkdirSync(join(home, '.claude/skills/notes'));
  write('home/.claude/skills/notes/SKILL.md', 'notes\n');
  write('home/.claude/skills/release/SKILL.md', 'two\n');
  write('home/.claude/skills/release/table.tsv', 'a\tb\n');
  write('repo/tests/a.test.ts', 'a2\n');
  await look();
  const notes = addGroup([join(home, '.claude/skills/notes')]);
  const all = rows().length, places = (held: { paths: string[] }) => held.paths;
  assert.equal(rows().filter(({ target }) => target.kind === 'skill').length, 2);
  const seen = () => store.read(db => ({
    skills: listChangeHistory(db, {}).entries.filter(({ target }) => target.kind === 'skill').map(({ title, files }) => [title, files]),
    settings: summarizeChangeHistory(db, { timeZone: 'UTC' }).settings,
    unread: hasUnreadBefore(db, { group: notes, to: Date.now() + 1000 }, places),
  }));
  const before = seen();
  assert.deepEqual([rows(group).length, before.unread], [1, true]);
  const set = (rules: string) => store.write(db => setExclusions(db, { rules, expectedRevision: readExclusions(db).revision }));

  set(`*.tsv\n${exclusionRule(join(home, '.claude/skills/notes'), 'folder')}\n*.test.ts`);
  assert.deepEqual(seen(), { skills: [['release', 1]], settings: before.settings - 1, unread: false });
  assert.deepEqual(rows(group), [], 'a group shows no file left out');
  const release = rows().find(({ title }) => title === 'release')!, opened = await files(release);
  assert.deepEqual([opened.files.map(({ name }) => name), opened.excluded], [['SKILL.md'], 1]);
  store.write(db => readChanges(db, { list: { group: notes }, through: Number.MAX_SAFE_INTEGER }, places));

  set('');
  assert.deepEqual(seen(), before, 'nothing was lost or read while it was left out');
  assert.equal(rows().length, all);

  assert.throws(() => store.write(db => setExclusions(db, { rules: 'x', expectedRevision: 1 })), /These rules changed/);
  store.write(db => addExclusion(db, '*.tsv'));
  assert.equal(store.write(db => addExclusion(db, '*.tsv')).rules, '*.tsv', 'a rule that holds is not added again');
  set('*.tsv\n!a.tsv');
  assert.equal(store.write(db => addExclusion(db, '*.tsv')).rules, '*.tsv\n!a.tsv\n*.tsv', 'one a later rule undoes is');
});

test('a change reaches an open screen while it is being made, with what each file held', async t => {
  const { base, root, home, repo, copy, project, write } = folders(t);
  const app = await startServer(root, 0, { changeWatch: { home } });
  const listening = new AbortController();
  try {
    const api = async (path: string, method = 'GET', body?: object) => {
      const response = await fetch(new URL(`/api/${path}`, app.url), { method, signal: AbortSignal.timeout(10_000),
        headers: { 'Content-Type': 'application/json', 'X-Alpacawork-Op-Id': randomUUID() }, ...body && { body: JSON.stringify(body) } });
      assert.equal(response.status, 200, await response.clone().text());
      return response.json() as Promise<unknown>;
    };
    const groups = async (method?: string, body?: object, id = ''): Promise<ChangeGroup[]> =>
      changeGroupsSchema.parse(await api(`change-groups${id}`, method, body)).groups;
    const list = async (group: number) => historyListSchema.parse(await api(`change-history?group=${group}`)).entries;
    const until = async <T,>(read: () => Promise<T | undefined>, what: string): Promise<T> => {
      for (const end = Date.now() + 15_000; Date.now() < end; await new Promise(done => setTimeout(done, 100))) {
        const found = await read();
        if (found !== undefined) return found;
      }
      throw new Error(`Never came: ${what}`);
    };
    const [builtin] = await groups();
    assert.deepEqual([builtin?.name, builtin?.widget], [null, true]);
    const made = (await groups('POST', { name: 'Tests', paths: [join(repo, 'tests')] })).find(({ name }) => name === 'Tests')!;
    assert.deepEqual(made.paths, [{ path: join(repo, 'tests'), state: 'git', large: false }]);

    const events = await fetch(new URL('/api/events', app.url), { signal: listening.signal });
    const reader = events.body!.getReader();
    let heard = 0;
    void (async () => {
      for (let held = '';;) {
        const { done, value } = await reader.read();
        if (done) return;
        held += Buffer.from(value).toString('utf8');
        heard = held.split('event: changes\n').length - 1;
      }
    })().catch(() => {});

    // The watcher starts on its own thread: a first change is made again until it is one the watcher was there for.
    let turn = 0;
    const live = await until(async () => {
      write('copy/tests/a.test.ts', `a1\nturn ${++turn}\n`);
      await new Promise(done => setTimeout(done, 1_200));
      return (await list(made.id))[0];
    }, 'the uncommitted row');
    assert.equal(live.action, 'uncommitted');
    assert.ok(heard > 0, 'the open screen was told');
    write('copy/tests/a.test.ts', 'a1\nlast\n');
    write('copy/tests/.env', 'TOKEN=hidden\n');
    write('outside.txt', 'not in the copy\n');
    symlinkSync(join(base, 'outside.txt'), join(copy, 'tests/link.txt'));
    const files = await until(async () => {
      const read = historyFilesSchema.parse(await api(`change-history/${live.seq}/files?group=${made.id}`));
      return read.files.length === 3 ? read : undefined;
    }, 'the other files');
    assert.deepEqual(files.files.map(({ path, before, after, withheld }) => ({ path, before, after, withheld })), [
      { path: join(repo, 'tests/.env'), before: null, after: null, withheld: 'secret' },
      { path: join(repo, 'tests/a.test.ts'), before: 'a1\n', after: 'a1\nlast\n', withheld: undefined },
      { path: join(repo, 'tests/link.txt'), before: null, after: join(base, 'outside.txt'), withheld: undefined },
    ]);

    write('home/.claude/skills/release/SKILL.md', 'one\ntwo\n');
    const skill = await until(async () => (await list(builtin!.id)).find(({ target }) => target.kind === 'skill'), 'the skill row');
    assert.deepEqual(historyFilesSchema.parse(await api(`change-history/${skill.seq}/files`)).files,
      [{ path: join(home, '.claude/skills/release/SKILL.md'), name: 'SKILL.md', before: 'one\n', after: 'one\ntwo\n' }]);
    const rules = await api('commands/change-history/exclusions/get') as { revision: number; rules: string }, told = heard;
    assert.equal(rules.rules, '~/.claude/skills/synced/', 'the folder Claude Code fills by itself is left out from the start');
    await api('commands/change-history/exclusions/add', 'POST', { rule: exclusionRule(skill.target.id, 'folder') });
    assert.equal((await list(builtin!.id)).some(({ target }) => target.kind === 'skill'), false);
    await until(async () => heard > told ? true : undefined, 'word that something was left out');
    await api('commands/change-history/exclusions/set', 'POST', { rules: rules.rules, expectedRevision: rules.revision + 1 });
    assert.equal((await groups('POST', {}, `/${made.id}/delete`)).length, 1);
    await until(async () => (await list(builtin!.id)).length === 1 ? true : undefined, 'the uncommitted row leaving with its place');
    const before = heard;
    await api('commands/checklist/folder/set', 'POST', { project, path: 'Screens', when: 'A screen changes', reason: 'For screens', expectedRevision: 0 });
    await until(async () => heard > before ? true : undefined, 'word of a change that moves no task');
  } finally { listening.abort(); await app.close(); }
});

test('a watcher that fails is followed by another, and what that one finds is recorded', async () => {
  const quiet = { register: () => () => {}, subscribe: () => () => {} } as unknown as ChangeLog;
  const threads = ['throw new Error("lost")', "require('node:worker_threads').parentPort.postMessage({ batch: {} })"];
  let job!: ReturnType<typeof startChangeWatch>;
  await new Promise<void>(saved => { job = startChangeWatch({ root: '', home: '', changes: quiet, save: async () => saved(),
    thread: () => new Worker(threads.shift()!, { eval: true }) }); });
  await job.close();
  assert.deepEqual(threads, []);
});
