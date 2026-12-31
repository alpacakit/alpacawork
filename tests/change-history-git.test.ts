import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AGENT_RUNTIME_ADAPTERS } from '@alpacawork/backend/test-dist/agents/registry.js';
import { commitTitle, commitUrl, pullRequestReference } from '@alpacawork/backend/test-dist/git-references.js';
import { observedRunGit } from '@alpacawork/backend/test-dist/runs/run-step-evidence.js';
import { openRunGitScope, readRunGitScope } from '@alpacawork/backend/test-dist/runs/run-git-scope.js';

test('Git references derive links only from validated GitHub values and never need a command', () => {
  const sha = 'a'.repeat(40);
  assert.equal(commitUrl('https://github.com/Acme/App.git', sha), `https://github.com/acme/app/commit/${sha}`);
  assert.equal(commitUrl('git@github.com:acme/app.git', sha), `https://github.com/acme/app/commit/${sha}`);
  assert.equal(commitUrl('https://user:secret@github.com/acme/app', sha), null);
  assert.equal(commitUrl('https://github.com/acme/app?next=elsewhere', sha), null);
  assert.equal(commitUrl('https://gitlab.com/acme/app.git', sha), null);
  assert.equal(commitUrl('https://github.com/acme/app', 'abcdef1'), null);
  assert.equal(commitTitle('ABCDEF1234567'), 'abcdef1');

  assert.deepEqual(pullRequestReference('https://github.com/Acme/App/pull/42/files?diff=split#note'), {
    ref: 'https://github.com/acme/app/pull/42', url: 'https://github.com/acme/app/pull/42', title: 'PR #42',
  });
  assert.deepEqual(pullRequestReference('https://gitlab.example/acme/app/-/merge_requests/7'), {
    ref: 'https://gitlab.example/acme/app/-/merge_requests/7',
    url: 'https://gitlab.example/acme/app/-/merge_requests/7', title: 'PR (gitlab.example)',
  });
  assert.deepEqual(pullRequestReference('not a url'), { ref: 'not a url', url: null, title: 'PR' });
  assert.deepEqual(pullRequestReference('https://user:secret@github.com/acme/app/pull/7'), { ref: 'PR', url: null, title: 'PR' });
});

test('the steps of a Run tell its commits and merges as Git showed them, and the pull requests it opened', t => {
  const folder = mkdtempSync(join(tmpdir(), 'git-evidence-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const sha = 'a'.repeat(40), amended = 'b'.repeat(40), merge = 'c'.repeat(40);
  const pull = (number: number) => `https://github.com/acme/app/pull/${number}`;
  const commit = { sha, at: '2026-12-19T06:10:01.000Z', branch: 'feature/history', subject: 'Keep the history', remote: 'https://github.com/acme/app.git' };
  const steps = [
    { command: `git commit -qm x && gh pr create --body "$(cat --title x)" \\\n  --title "Keep \\"all\\" history"`, output: 'https://github.com/Acme/App/pull/12\n', git: { commits: [commit], merged: [] } },
    { command: 'git commit --amend; gh pr merge 12', output: '', exitCode: 1,
      git: { commits: [{ ...commit, sha: amended, previous: sha, at: '2026-12-19T06:11:01.000Z' }], merged: [{ url: pull(12), sha: merge, at: '2026-12-19T06:11:03.000Z', title: 'Keep it all' }] } },
    // What a command prints of a commit or a merge is not what Git showed, and a failed one opened nothing.
    { command: 'git commit -m y; gh pr merge 13', output: '[main abcdef1] y\nMerged pull request acme/app#13' },
    { command: 'gh pr create --fill', output: `already exists: ${pull(14)}`, exitCode: 1 },
    // A title only the shell knows, and one of two commands, name no pull request.
    { command: 'gh pr create --title "$TITLE" --body-file b.md; echo --title x', output: pull(15) },
    { command: 'gh pr create -t One; gh pr create -t Two', output: pull(16) },
  ];
  writeFileSync(join(folder, 'stdout.log'), steps.flatMap(({ command, output, exitCode = 0 }, index) => [
    { type: 'item.started', item: { type: 'command_execution', id: `s${index}`, command } },
    { type: 'item.completed', item: { type: 'command_execution', id: `s${index}`, command, aggregatedOutput: output, exitCode } },
  ]).map(row => JSON.stringify(row)).join('\n') + '\n');
  writeFileSync(join(folder, 'steps.jsonl'), steps.map(({ git, exitCode }, index) => JSON.stringify({ event: 'end', line: index * 2, id: `s${index}`,
    at: `2026-12-19T06:1${index}:05.000Z`, source: 'observed', state: exitCode ? 'failed' : 'done', output: null, ...(git && { git }) })).join('\n') + '\n');
  const { sha: _, subject: title, ...told } = commit;
  assert.deepEqual(observedRunGit(folder, AGENT_RUNTIME_ADAPTERS.codex, folder).observations, [
    { action: 'committed', ref: sha, title, ...told, replaces: null },
    { action: 'created', ref: pull(12), at: '2026-12-19T06:10:05.000Z', title: 'Keep "all" history' },
    { action: 'committed', ref: amended, title, ...told, at: '2026-12-19T06:11:01.000Z', replaces: sha },
    { action: 'merged', ref: pull(12), at: '2026-12-19T06:11:03.000Z', sha: merge, title: 'Keep it all' },
    { action: 'created', ref: pull(15), at: '2026-12-19T06:14:05.000Z' },
    { action: 'created', ref: pull(16), at: '2026-12-19T06:15:05.000Z' },
  ]);
});

test('Run Git history keeps its own collection boundary separate from analysis', t => {
  const root = mkdtempSync(join(tmpdir(), 'run-git-scope-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.alpacawork'), { recursive: true });
  const analysisSince = '2026-12-19T06:00:00.000Z';
  writeFileSync(join(root, '.alpacawork', 'analysis-tally-since'), analysisSince);
  assert.equal(readRunGitScope(root), null);
  const since = openRunGitScope(root);
  assert.ok(since > Date.parse(analysisSince));
  assert.equal(readRunGitScope(root), since);
  assert.equal(openRunGitScope(root), since);
});
