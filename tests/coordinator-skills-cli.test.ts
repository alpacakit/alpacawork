import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import childProcess from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Kept out of the quick run: it depends on whichever claude and codex versions are installed on the machine.
test('real CLI metadata agrees in isolated HOME/config with sockets denied, no model input, hooks and MCP neutralized', { timeout: 60000 }, async t => {
  const available = (name: string) => (process.env.PATH ?? '').split(':').some(path => existsSync(join(path, name)));
  if (process.platform !== 'linux' || !['strace', 'claude', 'codex'].every(available)) return t.skip('requires Linux strace and the installed comparison CLIs');
  const root = mkdtempSync(join(tmpdir(), 'skill-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const trace = join(root, 'network.trace');
  try {
    const result = await new Promise<string>((resolve, reject) => childProcess.execFile('strace', ['-f', '-s', '300', '-o', trace, '-e', 'trace=socket,connect,execve', '-e', 'inject=socket:error=EAFNOSUPPORT', '-e', 'inject=connect:error=ENETUNREACH', process.execPath, 'tests/fixtures/skill-catalog-contrast.mjs', join(root, 'contrast')], { timeout: 55000, maxBuffer: 1024 * 1024, env: { PATH: process.env.PATH } }, (error, stdout, stderr) => error ? reject(new Error(`${error.message}\n${stderr}\n${stdout}`)) : resolve(stdout)));
    const report = JSON.parse(result); t.diagnostic(JSON.stringify({ claudeCount: report.claude.length, codexCount: report.codex.length, worktreeCount: report.worktreeCount, directoryDisableCount: report.directoryDisableCount, hooks: report.hooks, network: report.network, modelInput: report.modelInput })); assert.equal(report.hooks, 'not executed'); assert.equal(report.modelInput, false);
    assert.ok(report.claude.length >= 5); assert.ok(report.codex.length >= 4);
    const syscalls = readFileSync(trace, 'utf8').split('\n').filter(line => /\b(?:socket|connect)\(/.test(line));
    assert.ok(syscalls.every(line => line.includes('INJECTED') || line.includes('<unfinished ...>')));
  } finally {
    const pids = join(root, 'contrast/pids');
    if (existsSync(pids)) for (const value of readFileSync(pids, 'utf8').trim().split('\n')) try { process.kill(-Number(value), 'SIGKILL'); } catch {}
  }
});
