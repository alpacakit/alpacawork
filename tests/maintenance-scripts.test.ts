import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '..');
const run = (script: string, args: string[], cwd: string, env = process.env) => spawnSync(process.execPath,
  [join(repo, script), ...args], { cwd, env, encoding: 'utf8' });
function temporary(t: { after: (cleanup: () => void) => void }): string {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-script-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('status dry run selects the latest clean quick/all result across worktrees for the same tree', t => {
  const root = temporary(t), main = join(root, 'main'), other = join(root, 'other'), bin = join(root, 'bin');
  mkdirSync(main); mkdirSync(bin);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: main, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'Fixture');
  git('worktree', 'add', '--detach', other);
  const sha = git('rev-parse', 'HEAD'), tree = git('rev-parse', 'HEAD^{tree}');
  const marker = join(root, 'gh-called');
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH };
  const record = (worktree: string, name: string, extra = {}) => {
    const directory = join(worktree, '.local', 'test-runs', name);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'result.json'), JSON.stringify({ tree, clean: true, mode: 'quick',
      finished: '2026-01-01T00:00:00Z', passed: true, seconds: 65, area: [], node: [], e2e: [], failed: [], ...extra }));
  };
  const args = ['--dry-run', '--rev', sha];
  assert.notEqual(run('scripts/testing/post-status.ts', args, main, env).status, 0);
  record(main, 'old');
  record(main, 'dirty', { clean: false, finished: '2026-01-03' });
  record(main, 'smoke', { mode: 'smoke', finished: '2026-01-03' });
  record(main, 'wrong-tree', { tree: 'unrelated', finished: '2026-01-03' });
  record(main, 'broken');
  writeFileSync(join(main, '.local/test-runs/broken/result.json'), '{');
  record(other, 'new', { finished: '2026-01-02', passed: false, failed: ['node'], node: ['tests/example.test.ts'] });
  const result = run('scripts/testing/post-status.ts', args, main, env);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`^${sha.slice(0, 12)}: tests failure`));
  assert.match(result.stdout, /example\.test\.ts failed \(node\) in 1m 5s/);
  record(other, 'long', { finished: '2026-01-04', area: ['😀'.repeat(150)] });
  const long = run('scripts/testing/post-status.ts', args, main, env);
  assert.equal(long.status, 0, long.stderr);
  const description = long.stdout.trim().split(' — ')[1];
  assert.equal(Array.from(description).length, 140);
  assert.equal(description.at(-1), '…');
  assert.equal(existsSync(marker), false, 'dry-run must never invoke gh');
});
