import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { formatReportDiff } from '@alpacawork/contract/report-diff';
import { ControlStore } from '@alpacawork/db';
import { readDeliverable, readDeliverableGitDiff, writeDeliverable } from '@alpacawork/backend/test-dist/control/deliverables.js';
import { prepareVersion } from '@alpacawork/backend/test-dist/control/deliverable-versions.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { initializeControlFixture, seedFixtureTask } from './helpers/control-fixture.ts';

const human = { kind: 'human' } as const;
const denied = { kind: 'program', stage: 'condition', project: null, previewActor: human, attemptId: 'test' } as const;
const quietEnv = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0' };

function git(repo: string, args: string[]) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...quietEnv } }).trim();
}

function makeRepository(repo: string) {
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.name', 'Synthetic']);
  git(repo, ['config', 'user.email', 'synthetic@example.test']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  git(repo, ['remote', 'add', 'origin', 'https://github.com/Acme/App.git']);
  const commit = (message: string) => {
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', message]);
    return git(repo, ['rev-parse', 'HEAD']);
  };
  writeFileSync(join(repo, '.gitattributes'), '*.txt diff=evil\n');
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  const root = commit('root');
  const main = git(repo, ['branch', '--show-current']);
  writeFileSync(join(repo, 'a.txt'), 'two\n');
  writeFileSync(join(repo, 'b.txt'), 'new\n');
  const second = commit('second');
  git(repo, ['checkout', '-q', '-b', 'side', root]);
  writeFileSync(join(repo, 'c.txt'), 'side\n');
  commit('side');
  git(repo, ['checkout', '-q', main]);
  git(repo, ['merge', '-q', '--no-ff', '--no-edit', 'side']);
  const merge = git(repo, ['rev-parse', 'HEAD']);
  writeFileSync(join(repo, 'long.txt'), 'x'.repeat(21_000) + '\n');
  const long = commit('long');
  writeFileSync(join(repo, 'invalid.txt'), Buffer.from([0xff, 0xfe, 0x0a]));
  const invalid = commit('invalid text');
  return { root, second, merge, long, invalid };
}

function reportFor(url: string, patch: string) {
  return formatReportDiff({
    source: { command: url, repo: '/synthetic/repo', base: { sha: '1'.repeat(40), written: 'base' },
      head: { sha: '2'.repeat(40), written: 'head' }, paths: [], url },
    commits: null,
    files: [{ path: 'a.txt', oldPath: null, change: 'modified', added: 1, deleted: 1, kept: true }],
    patch,
  });
}

async function fixture(t: TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'deliverable-git-diff-')));
  const root = join(base, 'workspace'), repo = join(base, 'repo'), outside = join(base, 'outside');
  mkdirSync(root);
  writeFileSync(join(root, 'config.yaml'), 'agents: {}\n');
  const project = initializeControlFixture(root);
  const task = seedFixtureTask(root, project, 'Git diff review');
  const shas = makeRepository(repo);
  mkdirSync(outside, { recursive: true });
  git(outside, ['init', '-q']);
  git(outside, ['config', 'user.name', 'Synthetic']);
  git(outside, ['config', 'user.email', 'synthetic@example.test']);
  git(outside, ['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(outside, 'outside.txt'), 'outside\n');
  git(outside, ['add', '-A']);
  git(outside, ['commit', '-q', '-m', 'outside']);
  const outsideSha = git(outside, ['rev-parse', 'HEAD']);
  writeFileSync(join(root, 'config.yaml'), `agents: {}\nprojects:\n  ${project}:\n    cwd: ${repo}\n`);
  const marker = join(base, 'external-ran');
  const script = join(base, 'evil-diff.sh');
  writeFileSync(script, `#!/bin/sh\ntouch '${marker}'\nprintf 'external'\n`);
  chmodSync(script, 0o755);
  git(repo, ['config', 'diff.external', script]);
  git(repo, ['config', 'diff.evil.textconv', script]);

  const prUrl = 'https://github.com/Acme/App/pull/42/files?diff=split#note';
  const report = reportFor(prUrl, 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n');
  const otherUrl = 'https://github.com/Acme/App/pull/99';
  const otherReport = reportFor(otherUrl, 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n');
  const malformedUrl = 'https://github.com/Acme/App/pull/43';
  const malformed = Buffer.concat([
    Buffer.from(formatReportDiff({
      source: { command: malformedUrl, repo: '/synthetic/repo', base: { sha: '1'.repeat(40), written: 'base' },
        head: { sha: '2'.repeat(40), written: 'head' }, paths: [], url: malformedUrl },
      commits: null, files: [], patch: '',
    })),
    Buffer.from([0xff, 0xfe, 0x0a]),
  ]);
  const plain = 'diff --git a/x b/x\n+see https://github.com/Acme/App/pull/42\n';
  const store = new ControlStore(root);
  t.after(() => { store.close(); rmSync(base, { recursive: true, force: true }); });
  const write = async (input: Parameters<typeof writeDeliverable>[3]) =>
    writeDeliverable(store, human, randomUUID(), input);
  const added = await write({
    kind: 'add', target: { task: task.id, name: 'Git references' },
    ...prepareVersion(root, { parts: [
      { kind: 'commit', role: 'whole', label: 'commit', ref: shas.second, repo: 'https://github.com/Acme/App.git' },
      { kind: 'commit', role: 'whole', label: 'commit-path', ref: shas.second, repo },
      { kind: 'commit', role: 'whole', label: 'root', ref: shas.root, repo: 'https://github.com/Acme/App.git' },
      { kind: 'commit', role: 'whole', label: 'merge', ref: shas.merge, repo: 'https://github.com/Acme/App.git' },
      { kind: 'commit', role: 'whole', label: 'long', ref: shas.long, repo: 'https://github.com/Acme/App.git' },
      { kind: 'commit', role: 'whole', label: 'invalid', ref: shas.invalid, repo: 'https://github.com/Acme/App.git' },
      { kind: 'commit', role: 'whole', label: 'missing', ref: 'f'.repeat(40), repo: 'https://github.com/Acme/App.git' },
      { kind: 'commit', role: 'whole', label: 'outside', ref: outsideSha, repo: outside },
      { kind: 'pr', role: 'whole', label: 'pr', ref: prUrl },
      { kind: 'pr', role: 'whole', label: 'pr99', ref: otherUrl },
      { kind: 'pr', role: 'whole', label: 'pr-unknown', ref: 'https://github.com/Acme/App/pull/7' },
      { kind: 'file', role: 'whole', label: 'pr-diff', path: 'acme/app/pull-42.diff', bytes: Buffer.from(report) },
      { kind: 'file', role: 'whole', label: 'pr-diff-copy', path: 'acme/app/pull-42-copy.diff', bytes: Buffer.from(report) },
      { kind: 'file', role: 'whole', label: 'pr99-diff', path: 'acme/app/pull-99.diff', bytes: Buffer.from(otherReport) },
      { kind: 'file', role: 'whole', label: 'pr-malformed', path: 'acme/app/pull-43.diff', bytes: malformed },
      { kind: 'file', role: 'whole', label: 'plain', path: 'plain.diff', bytes: Buffer.from(plain) },
      { kind: 'url', role: 'whole', label: 'site', ref: 'https://example.test/' },
    ] }),
  });
  return { base, root, repo, task, store, write, marker, id: added.body.id, shas, prUrl, report, otherUrl, otherReport };
}

test('deliverable reads attach observedPr only to saved PR diff files and PR references reuse a same-version diff', async t => {
  const { root, store, id, prUrl, report, otherReport, write } = await fixture(t);
  const frame = readDeliverable(store, human, id);
  const part = (label: string) => frame.parts.find(item => item.label === label)!;
  assert.deepEqual(part('pr-diff').observedPr, { ref: 'https://github.com/acme/app/pull/42', url: 'https://github.com/acme/app/pull/42' });
  assert.deepEqual(part('pr-diff-copy').observedPr, { ref: 'https://github.com/acme/app/pull/42', url: 'https://github.com/acme/app/pull/42' });
  assert.deepEqual(part('pr99-diff').observedPr, { ref: 'https://github.com/acme/app/pull/99', url: 'https://github.com/acme/app/pull/99' });
  assert.deepEqual(part('pr-malformed').observedPr, { ref: 'https://github.com/acme/app/pull/43', url: 'https://github.com/acme/app/pull/43' });
  assert.equal('observedPr' in part('plain'), false);
  assert.equal('observedPr' in part('commit'), false);
  assert.equal('observedPr' in part('pr'), false);

  assert.equal(await readDeliverableGitDiff(store, human, id, 1, 'pr'), report);
  assert.equal(await readDeliverableGitDiff(store, human, id, 1, 'pr99'), otherReport);
  assert.equal(await readDeliverableGitDiff(store, human, id, 1, 'pr-unknown'), null);
  assert.equal(await readDeliverableGitDiff(store, human, id, 1, 'site'), null);
  assert.equal(await readDeliverableGitDiff(store, human, id, 1, 'pr-diff'), null);
  const later = await write({
    kind: 'add', target: { id }, basedOn: 1, drop: ['pr-diff', 'pr-diff-copy'],
    ...prepareVersion(root, { parts: [{ kind: 'pr', role: 'whole', label: 'pr-later', ref: prUrl }] }),
  });
  assert.equal(later.body.number, 2);
  assert.equal(await readDeliverableGitDiff(store, human, id, 2, 'pr-later'), null, 'only a saved diff in the same version is reused');
});

test('commit diffs resolve in registered repositories with first-parent, root and security bounds', async t => {
  const { store, id, marker } = await fixture(t);
  const normal = await readDeliverableGitDiff(store, human, id, 1, 'commit');
  assert.match(normal!, /diff --git a\/a\.txt b\/a\.txt/);
  assert.match(normal!, /-one\n\+two/);
  assert.match(normal!, /diff --git a\/b\.txt b\/b\.txt/);
  assert.equal(existsSync(marker), false, 'external diff and textconv scripts must not run');
  const byPath = await readDeliverableGitDiff(store, human, id, 1, 'commit-path');
  assert.equal(byPath, normal);

  const root = await readDeliverableGitDiff(store, human, id, 1, 'root');
  assert.match(root!, /diff --git a\/a\.txt b\/a\.txt/);
  assert.match(root!, /new file mode/);
  assert.match(root!, /\+one/);

  const merge = await readDeliverableGitDiff(store, human, id, 1, 'merge');
  assert.match(merge!, /diff --git a\/c\.txt b\/c\.txt/);
  assert.match(merge!, /\+side/);
  assert.equal(existsSync(marker), false);

  assert.equal(await readDeliverableGitDiff(store, human, id, 1, 'long'), null);
  assert.equal(await readDeliverableGitDiff(store, human, id, 1, 'invalid'), null);
  assert.equal(await readDeliverableGitDiff(store, human, id, 1, 'missing'), null);
  assert.equal(await readDeliverableGitDiff(store, human, id, 1, 'outside'), null);
  await assert.rejects(() => readDeliverableGitDiff(store, human, id, 1, 'nope'), /Part does not exist/);
  await assert.rejects(() => readDeliverableGitDiff(store, human, id, 99, 'commit'), /Version/);
  await assert.rejects(() => readDeliverableGitDiff(store, denied, id, 1, 'commit'));
});

test('the HTTP route returns JSON diff or null and uses deliverable read authorization', async t => {
  const { root, id } = await fixture(t);
  const server = await startServer(root, 0);
  try {
    const get = async (path: string) => {
      const response = await fetch(new URL(path, server.url));
      return { status: response.status, body: await response.json() as { diff?: string | null; error?: { reason?: { kind: string } } } };
    };
    const normal = await get(`/api/deliverables/D${id}/versions/1/git-diff/commit`);
    assert.equal(normal.status, 200);
    assert.match(normal.body.diff!, /-one\n\+two/);
    const missing = await get(`/api/deliverables/D${id}/versions/1/git-diff/missing`);
    assert.deepEqual(missing, { status: 200, body: { diff: null } });
    const pr = await get(`/api/deliverables/D${id}/versions/1/git-diff/pr`);
    assert.equal(pr.status, 200);
    assert.match(pr.body.diff!, /^# alpacawork-diff 1\n/);
    const absent = await get(`/api/deliverables/D${id}/versions/1/git-diff/nope`);
    assert.equal(absent.status, 404);
    const invalid = await get(`/api/deliverables/D${id}/versions/not-a-number/git-diff/commit`);
    assert.equal(invalid.status, 400);
  } finally { await server.close(); }
});
