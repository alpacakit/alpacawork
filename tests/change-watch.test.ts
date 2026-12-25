import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ControlStore } from '@alpacawork/db';
import { changeGroupsSchema, historyFilesSchema, historyListSchema, type ChangeGroup, type HistoryEntry } from '@alpacawork/contract';
import { ChangeWatcher } from '@alpacawork/backend/test-dist/changes/watcher.js';
import { createGroup, readGroupDefinitions } from '@alpacawork/backend/test-dist/control/change-groups.js';
import { listChangeHistory } from '@alpacawork/backend/test-dist/control/change-history.js';
import { readWatchedState, recordFileChanges, unresolvedReferences } from '@alpacawork/backend/test-dist/control/file-changes.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { NO_AGENT_CONFIG } from './coordinator-caller.fixture.ts';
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
function watched(t: TestContext) {
  const at = folders(t), store = new ControlStore(at.root);
  t.after(() => store.close());
  const group = store.write(db => createGroup(db, { name: 'Tests', paths: [join(at.repo, 'tests')] }, Date.now()));
  const open = () => new ChangeWatcher({ root: at.root, home: at.home,
    setup: () => ({ groups: store.read(readGroupDefinitions), projects: [] }), state: store.read(readWatchedState),
    unresolved: () => store.read(unresolvedReferences),
    save: async batch => { store.write(db => recordFileChanges(db, batch)); return true; } });
  let watcher = open();
  t.after(() => watcher.close());
  const rows = (id?: number): HistoryEntry[] =>
    store.read(db => listChangeHistory(db, id === undefined ? {} : { group: id }, held => held.paths)).entries;
  return { ...at, group, rows, look: () => watcher.sweep(),
    writer: (entry: HistoryEntry, task: string) => store.write(db => recordFileChanges(db, { started: [], stopped: [], baseline: [], contents: [], files: [], commits: [],
      states: [], logs: [], gone: [], refs: [], named: [{ kind: 'git', target: entry.target.id, at: entry.at, writer: { actor: 'run', task } }] })),
    restart: async () => { await watcher.close(); watcher = open(); } };
}

test('a file outside Git has one row a day, which goes when the file holds again what it held', async t => {
  const { look, rows, write, home } = watched(t);
  await look();
  assert.deepEqual(rows(), [], 'what was there when watching began is no change');
  const skill = 'home/.claude/skills/release/SKILL.md';
  write(skill, 'one\ntwo\n');
  await look();
  write(skill, 'one\ntwo\nthree\n');
  await look();
  assert.deepEqual(rows().map(({ target, action, files, actor }) => ({ target, action, files, actor })),
    [{ target: { kind: 'skill', id: join(home, '.claude/skills/release') }, action: 'updated', files: 1, actor: null }]);
  write(skill, 'one\n');
  await look();
  assert.deepEqual(rows(), []);
});

test('uncommitted work shows only in its group and becomes the commit, also when the server was stopped meanwhile', async t => {
  const { look, restart, rows, writer, write, git, copy, group } = watched(t);
  await look();
  write('copy/tests/a.test.ts', 'a1\na2\n');
  write('copy/readme.md', 'outside the place\n');
  await look();
  assert.deepEqual(rows(group).map(({ action, workCopy, files }) => ({ action, workCopy, files })), [{ action: 'uncommitted', workCopy: copy, files: 1 }]);
  assert.deepEqual(rows(), []);
  writer(rows(group)[0]!, 'T1');
  await restart();
  git(copy, 'commit', '-qam', 'Add a case');
  const first = git(copy, 'rev-parse', 'HEAD');
  await look();
  assert.deepEqual(rows(group).map(({ action, target, title, task, files }) => ({ action, id: target.id, title, task, files })),
    [{ action: 'committed', id: first, title: 'Add a case', task: 'T1', files: 1 }], 'whoever wrote it is still known');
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

test('a change reaches an open screen while it is being made, with what each file held', async t => {
  const { root, home, repo, write } = folders(t);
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
    const files = await until(async () => {
      const read = historyFilesSchema.parse(await api(`change-history/${live.seq}/files?group=${made.id}`));
      return read.files.length === 2 ? read : undefined;
    }, 'the second file');
    assert.deepEqual(files.files.map(({ path, before, after, withheld }) => ({ path, before, after, withheld })), [
      { path: join(repo, 'tests/.env'), before: null, after: null, withheld: 'secret' },
      { path: join(repo, 'tests/a.test.ts'), before: 'a1\n', after: 'a1\nlast\n', withheld: undefined },
    ]);

    write('home/.claude/skills/release/SKILL.md', 'one\ntwo\n');
    const skill = await until(async () => (await list(builtin!.id)).find(({ target }) => target.kind === 'skill'), 'the skill row');
    assert.deepEqual(historyFilesSchema.parse(await api(`change-history/${skill.seq}/files`)).files,
      [{ path: join(home, '.claude/skills/release/SKILL.md'), name: 'SKILL.md', before: 'one\n', after: 'one\ntwo\n' }]);
    assert.equal((await groups('POST', {}, `/${made.id}/delete`)).length, 1);
    await until(async () => (await list(builtin!.id)).length === 1 ? true : undefined, 'the uncommitted row leaving with its place');
  } finally { listening.abort(); await app.close(); }
});
