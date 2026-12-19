import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AGENT_RUNTIME_ADAPTERS } from '@alpacawork/backend/test-dist/agents/registry.js';
import { commitTitle, commitUrl, pullRequestReference } from '@alpacawork/backend/test-dist/git-references.js';
import { runGitObservations } from '@alpacawork/backend/test-dist/runs/git-evidence.js';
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
  assert.equal(commitTitle('ABCDEF1234567'), 'コミット abcdef1');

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

test('Run step evidence turns only produced successful Git occurrences into references', () => {
  const times = new Map([[2, '2026-12-19T06:10:00.000Z'], [5, '2026-12-19T06:12:00.000Z']]);
  const observations = runGitObservations({
    commits: [{ step: 2, sha: 'abcdef1234567', branch: 'feature/change-history' },
      { step: 4, sha: 'ABCDEF0123456789', branch: null }],
    prs: [{ step: 2, url: 'https://github.com/Acme/App/pull/7', action: 'created' },
      { step: 5, url: 'https://github.com/Acme/App/pull/8', action: 'merged' }],
  }, step => times.get(step) ?? null);
  assert.deepEqual(observations, [
    { step: 2, at: '2026-12-19T06:10:00.000Z', title: 'コミット abcdef1',
      git: { type: 'commit', ref: 'abcdef1234567', url: null, status: 'unknown', branch: 'feature/change-history' } },
    { step: 2, at: '2026-12-19T06:10:00.000Z', title: 'PR #7',
      git: { type: 'pr', ref: 'https://github.com/acme/app/pull/7', url: 'https://github.com/acme/app/pull/7', status: 'open' } },
    { step: 4, at: null, title: 'コミット abcdef0',
      git: { type: 'commit', ref: 'abcdef0123456789', url: null, status: 'unknown' } },
    { step: 5, at: '2026-12-19T06:12:00.000Z', title: 'PR #8',
      git: { type: 'pr', ref: 'https://github.com/acme/app/pull/8', url: 'https://github.com/acme/app/pull/8', status: 'merged' } },
  ]);
});

test('shared step evidence reader reads journal end times for observed Git occurrences', t => {
  const folder = mkdtempSync(join(tmpdir(), 'git-evidence-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const sha = 'abcdef1234567', pr = 'https://github.com/acme/app/pull/12';
  const command = 'git commit -m proof && gh pr create --fill';
  const rows = [
    { type: 'item.started', item: { type: 'command_execution', id: 'pr', command } },
    { type: 'item.completed', item: { type: 'command_execution', id: 'pr', command,
      aggregatedOutput: `[feature/history ${sha}] proof\n${pr}`, exitCode: 0 } },
  ];
  writeFileSync(join(folder, 'stdout.log'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  writeFileSync(join(folder, 'steps.jsonl'), [
    { event: 'start', line: 0, id: 'pr', at: '2026-12-19T06:10:00.000Z', source: 'observed',
      fingerprint: { line: command, bodyDigest: null }, parentId: null },
    { event: 'end', line: 0, id: 'pr', at: '2026-12-19T06:10:05.000Z', source: 'observed', state: 'done', output: null },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  assert.deepEqual(observedRunGit(folder, AGENT_RUNTIME_ADAPTERS.codex, folder).observations
    .map(item => [item.title, item.at]), [
    ['コミット abcdef1', '2026-12-19T06:10:05.000Z'],
    ['PR #12', '2026-12-19T06:10:05.000Z'],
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
