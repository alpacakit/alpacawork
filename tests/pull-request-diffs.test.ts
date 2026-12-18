import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RECOVERY_PROTOCOL, INITIAL_RESTORE_ID } from '@alpacawork/contract/recovery';
import { parseReportDiff } from '@alpacawork/contract/report-diff';
import { prepareParts } from '../apps/cli/test-dist/deliverables.js';
import { cleanCliEnv } from './helpers/http-cli.ts';

function repository(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'pull-request-diffs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  }).trim();
  git('init', '-q'); git('branch', '-M', 'main');
  writeFileSync(join(root, 'base.md'), 'base\n'); git('add', '.'); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  git('checkout', '-qb', 'work');
  writeFileSync(join(root, 'changed.md'), 'pull request change\n'); git('add', '.'); git('commit', '-qm', 'pr change');
  const head = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  writeFileSync(join(root, 'main-only.md'), 'main moved\n'); git('add', '.'); git('commit', '-qm', 'main moved');
  const main = git('rev-parse', 'HEAD');
  return { root, base, head, main, git };
}

function setup(t: TestContext) {
  const repo = repository(t), bin = join(repo.root, 'bin'), log = join(repo.root, 'gh-args.json');
  mkdirSync(bin, { recursive: true });
  const script = `#!${process.execPath}\n` +
    `const fs = require('node:fs');\n` +
    `fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));\n` +
    `const mode = process.env.FAKE_GH_MODE ?? 'ok';\n` +
    `if (mode === 'fail') { process.stderr.write('pull request not found\\n'); process.exit(1); }\n` +
    `process.stdout.write(JSON.stringify({ baseRefOid: process.env.FAKE_GH_BASE, headRefOid: process.env.FAKE_GH_HEAD }));\n`;
  writeFileSync(join(bin, 'gh'), script, { mode: 0o700 });
  const previous = { PATH: process.env.PATH, cwd: process.cwd(), mode: process.env.FAKE_GH_MODE,
    base: process.env.FAKE_GH_BASE, head: process.env.FAKE_GH_HEAD };
  process.env.PATH = bin + ':' + (previous.PATH ?? '');
  process.chdir(repo.root);
  t.after(() => {
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    };
    restore('PATH', previous.PATH); restore('FAKE_GH_MODE', previous.mode);
    restore('FAKE_GH_BASE', previous.base); restore('FAKE_GH_HEAD', previous.head);
    process.chdir(previous.cwd);
  });
  return { ...repo, log, bin };
}

test('a GitHub pull request captures its three-dot diff as one .diff file part carrying the PR URL', async t => {
  const { base, head, main, log } = setup(t);
  process.env.FAKE_GH_MODE = 'ok'; process.env.FAKE_GH_BASE = main; process.env.FAKE_GH_HEAD = head;
  const url = 'https://github.com/acme/app/pull/42/files?diff=split#diff-example', input: Record<string, unknown> = {};
  const prepared = await prepareParts('deliverable/add', { pr: [url] }, input);
  assert.deepEqual(JSON.parse(readFileSync(log, 'utf8')), ['pr', 'view', 'https://github.com/acme/app/pull/42', '--json', 'baseRefOid,headRefOid']);
  assert.deepEqual(input.parts, [{ kind: 'file', role: 'whole', label: 'pr', path: 'app-pull-42.diff' }]);
  assert.equal(prepared.files.length, 1);
  const text = Buffer.from(prepared.files[0]!).toString('utf8'), diff = parseReportDiff(text)!;
  assert.equal(diff.source.url, url);
  assert.equal(diff.source.base.sha, base);
  assert.equal(diff.source.head.sha, head);
  assert.deepEqual(diff.files.map(file => file.path), ['changed.md']);
  assert.match(diff.patch, /pull request change/);
  assert.doesNotMatch(diff.patch, /main-only/);
  assert.deepEqual(prepared.diffs, [{ command: url, path: 'app-pull-42.diff', files: 1, added: 1, deleted: 0, omitted: 0 }]);
});

test('the stored diff path comes from the pull request and a clash falls back to the link part', async t => {
  const { root, head, main } = setup(t);
  process.env.FAKE_GH_MODE = 'ok'; process.env.FAKE_GH_BASE = main; process.env.FAKE_GH_HEAD = head;
  const url = 'https://github.com/acme/app/pull/42';
  const manual = join(root, 'pr.diff'); writeFileSync(manual, 'manual diff\n');
  const input: Record<string, unknown> = {};
  const prepared = await prepareParts('deliverable/add', { file: [manual + '=manual'], pr: [url + '=../preview'] }, input);
  assert.deepEqual(input.parts, [
    { kind: 'file', role: 'whole', path: 'pr.diff', label: 'manual' },
    { kind: 'file', role: 'whole', label: '../preview', path: 'app-pull-42.diff' },
  ]);
  assert.equal(prepared.files.length, 2);
  assert.equal(Buffer.from(prepared.files[0]!).toString(), 'manual diff\n');
  assert.equal(parseReportDiff(Buffer.from(prepared.files[1]!).toString())?.source.url, url);

  const conflict = join(root, 'app-pull-42.diff'); writeFileSync(conflict, 'conflict\n');
  const blockedInput: Record<string, unknown> = {};
  const blocked = await prepareParts('deliverable/add', { file: [conflict + '=manual'], pr: [url] }, blockedInput);
  assert.deepEqual(blockedInput.parts, [
    { kind: 'file', role: 'whole', path: 'app-pull-42.diff', label: 'manual' },
    { kind: 'pr', role: 'whole', label: 'pr', ref: url },
  ]);
  assert.equal(blocked.files.length, 1);
  assert.equal(blocked.diffs.length, 1);
  assert.equal(blocked.diffs[0]!.command, url);
  assert.equal('attached' in blocked.diffs[0]! && blocked.diffs[0]!.attached, false);
  assert.ok('reason' in blocked.diffs[0]! && blocked.diffs[0]!.reason.length > 0);

  const replacedInput: Record<string, unknown> = { id: 'D1' };
  const replaced = await prepareParts('deliverable/add', { pr: [url + '=PR-42'] }, replacedInput,
    async () => [{ label: 'PR-42', role: 'whole', path: 'app-pull-42.diff' }]);
  assert.deepEqual(replacedInput.parts, [{ kind: 'file', role: 'whole', label: 'PR-42', path: 'app-pull-42.diff' }]);
  assert.equal(replaced.files.length, 1);

  const droppedInput: Record<string, unknown> = { id: 'D1', drop: ['old'] };
  const dropped = await prepareParts('deliverable/add', { pr: [url + '=PR-42'], drop: ['old'] }, droppedInput,
    async () => [{ label: 'old', role: 'whole', path: 'app-pull-42.diff' }]);
  assert.deepEqual(droppedInput.parts, [{ kind: 'file', role: 'whole', label: 'PR-42', path: 'app-pull-42.diff' }]);
  assert.equal(dropped.files.length, 1);
});

test('a pull request that cannot be captured keeps its link part and reports why', async t => {
  const { root, head, main, log } = setup(t);
  const url = 'https://github.com/acme/app/pull/42';
  const expectLinkOnly = async (value: string, ref: string) => {
    const input: Record<string, unknown> = {};
    const prepared = await prepareParts('deliverable/add', { pr: [value] }, input);
    assert.deepEqual(input.parts, [{ kind: 'pr', role: 'whole', label: 'pr', ref }]);
    assert.equal(prepared.files.length, 0);
    assert.equal(prepared.diffs.length, 1);
    const summary = prepared.diffs[0]!;
    assert.equal(summary.command, ref);
    assert.equal('attached' in summary && summary.attached, false);
    assert.ok('reason' in summary && summary.reason.length > 0);
    assert.ok(!('path' in summary));
    return summary.reason;
  };

  const other = 'https://gitlab.com/acme/app/-/merge_requests/7';
  await expectLinkOnly(other, other);
  assert.equal(existsSync(log), false, 'a non-GitHub URL does not run gh');

  process.env.FAKE_GH_MODE = 'ok'; process.env.FAKE_GH_BASE = main; process.env.FAKE_GH_HEAD = head;
  const outside = mkdtempSync(join(tmpdir(), 'pull-request-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  process.chdir(outside);
  await expectLinkOnly(url, url);
  process.chdir(root);

  process.env.FAKE_GH_BASE = 'a'.repeat(40); process.env.FAKE_GH_HEAD = 'b'.repeat(40);
  await expectLinkOnly(url, url);

  process.env.FAKE_GH_MODE = 'fail';
  assert.equal(await expectLinkOnly(url, url), 'pull request not found');

  const gitOnly = join(root, 'git-only');
  mkdirSync(gitOnly);
  symlinkSync(execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), join(gitOnly, 'git'));
  process.env.PATH = gitOnly;
  await expectLinkOnly(url, url);
});

test('the CLI add reply carries the diff summary or failure reason and uploads the captured diff', async t => {
  const { root, head, main } = setup(t);
  process.env.FAKE_GH_MODE = 'ok'; process.env.FAKE_GH_BASE = main; process.env.FAKE_GH_HEAD = head;
  const url = 'https://github.com/acme/app/pull/42';
  const requests: { input: { parts: unknown[] }; files: Buffer[] }[] = [], reads: URLSearchParams[] = [];
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/api/runtime/recovery') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ protocol: RECOVERY_PROTOCOL, restoreId: INITIAL_RESTORE_ID }));
      return;
    }
    if (req.method === 'GET' && req.url?.startsWith('/api/commands/deliverable/get')) {
      reads.push(new URL('http://127.0.0.1' + req.url).searchParams);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ latest: 1, deliverable: { id: 'D1', name: 'Pull request', note: '' },
        version: { number: 1, based_on: null, change: null, created_at: '2026-01-01T00:00:00.000Z', source: 'person', turn: null },
        parts: [{ label: 'old', role: 'whole', kind: 'file', path: 'app-pull-42.diff', ref: null }],
        preceding: null, following: null, verdicts: [], addresses: [], run: null }));
      return;
    }
    if (req.method !== 'POST') { res.writeHead(404); res.end(); return; }
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    let input: { parts: unknown[] }, files: Buffer[] = [];
    if (String(req.headers['content-type'] ?? '').startsWith('multipart/form-data')) {
      const request = new Request('http://127.0.0.1' + req.url, { method: 'POST',
        headers: { 'content-type': String(req.headers['content-type']) }, body: bytes });
      const form = await request.formData();
      input = JSON.parse(String(form.get('input'))) as { parts: unknown[] };
      for (const [key, value] of form) if (key !== 'input') files.push(Buffer.from(await (value as Blob).arrayBuffer()));
    } else input = JSON.parse(bytes.toString('utf8')) as { parts: unknown[] };
    requests.push({ input, files });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'D1', version: 'D1@1' }));
  });
  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  t.after(() => new Promise<void>(resolveClose => server.close(() => resolveClose())));
  const address = server.address(); assert(address && typeof address === 'object');
  const cli = fileURLToPath(new URL('../apps/cli/test-dist/cli-entry.js', import.meta.url));
  const run = (pr: string, addArgs = ['--task', 'T1', '--new', 'Pull request']) => new Promise<{ code: number | null; stdout: string; stderr: string }>((resolveRun, reject) => {
    const child = spawn(process.execPath, [cli, '--server', `http://127.0.0.1:${address.port}`, 'deliverable', 'add',
      ...addArgs, '--pr', pr], {
      cwd: root, env: cleanCliEnv({ HOME: root, XDG_STATE_HOME: join(root, 'state'), XDG_CONFIG_HOME: join(root, 'config') }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', code => resolveRun({ code, stdout, stderr }));
  });

  const ok = await run(url + '=../preview');
  assert.equal(ok.code, 0, ok.stderr);
  assert.deepEqual(requests[0]?.input.parts, [{ kind: 'file', role: 'whole', label: '../preview', path: 'app-pull-42.diff' }]);
  assert.equal(requests[0]?.files.length, 1);
  assert.equal(parseReportDiff(requests[0]!.files[0]!.toString('utf8'))?.source.url, url);
  assert.deepEqual(JSON.parse(ok.stdout).diffs, [{ command: url, path: 'app-pull-42.diff', files: 1, added: 1, deleted: 0, omitted: 0 }]);

  process.env.FAKE_GH_MODE = 'fail';
  const failed = await run(url);
  assert.equal(failed.code, 0, failed.stderr);
  assert.deepEqual(requests[1]?.input.parts, [{ kind: 'pr', role: 'whole', label: 'pr', ref: url }]);
  assert.equal(requests[1]?.files.length, 0);
  assert.deepEqual(JSON.parse(failed.stdout).diffs, [{ command: url, attached: false, reason: 'pull request not found' }]);

  process.env.FAKE_GH_MODE = 'ok';
  const carried = await run(url + '=PR-42', ['D1', '--based-on', 'D1@1']);
  assert.equal(carried.code, 0, carried.stderr);
  assert.deepEqual(reads, [new URLSearchParams('id=D1&version=1')]);
  assert.deepEqual(requests[2]?.input.parts, [{ kind: 'pr', role: 'whole', label: 'PR-42', ref: url }]);
  assert.equal(requests[2]?.files.length, 0);
  const carriedDiff = JSON.parse(carried.stdout).diffs[0];
  assert.equal(carriedDiff.command, url);
  assert.equal(carriedDiff.attached, false);
  assert.ok(carriedDiff.reason.length > 0);
});
