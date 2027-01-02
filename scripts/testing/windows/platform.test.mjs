import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, toNamespacedPath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { platform } from './dist/index.js';
import { publishImmutable, readImmutable } from './dist/immutable-files.js';
import { InstalledSkillsStore } from './dist/installed-skills.js';
import { native } from './dist/platform/windows-native.js';
import { serviceEventName } from './dist/platform/windows-service.js';
import { requestWindowsStop } from './dist/platform/windows-events.js';
import { serviceFixture } from './service-fixture.mjs';

const root = process.env.ALPACAWORK_WINDOWS_TEST_ROOT;
assert(root && process.env.ALPACAWORK_WINDOWS_TEST_SID, 'Run this suite via the Windows workflow');
const kit = dirname(fileURLToPath(import.meta.url));
const fixture = join(kit, 'fixture.mjs');
const { commands, files, paths, run, service, user } = platform;

function area(t) {
  const path = mkdtempSync(join(root, 'case-'));
  t.after(() => rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return path;
}
async function until(read) {
  const deadline = performance.now() + 8000;
  while (performance.now() < deadline) {
    const value = read();
    if (value) return value;
    await delay(20);
  }
  assert.fail('Timed out waiting for the fixture');
}
function child(action, path, extra) {
  return spawn(process.execPath, [fixture, action, path, ...(extra ? [extra] : [])], {
    windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill();
  await exited;
}
const withFile = (path, work) => {
  const fd = openSync(path, 'r+');
  try { return work(fd); } finally { closeSync(fd); }
};

/** Lets only SYSTEM query the process's token, as Windows does for an elevated process. */
function hideUser(pid) {
  const kernel = native('kernel32.dll'), security = native('advapi32.dll');
  const opened = kernel.func('intptr_t OpenProcess(uint32_t, int, uint32_t)')(0x1000, 0, pid);
  const token = [0], descriptor = [0];
  assert(security.func('int OpenProcessToken(intptr_t, uint32_t, _Out_ intptr_t *)')(opened, 0x40000, token), 'WRITE_DAC on the token');
  assert(security.func('int ConvertStringSecurityDescriptorToSecurityDescriptorW(str16, uint32_t, _Out_ intptr_t *, void *)')('D:(A;;GA;;;SY)', 1, descriptor, null));
  assert(security.func('int SetKernelObjectSecurity(intptr_t, uint32_t, intptr_t)')(token[0], 4, descriptor[0]));
  const close = kernel.func('int CloseHandle(intptr_t)');
  close(token[0]); close(opened);
}

test('what a process cannot remove of itself goes once it has ended, however deep', async t => {
  const at = area(t), folder = join(at, 'product'), own = join(folder, 'own'), other = join(at, 'other');
  mkdirSync(toNamespacedPath(join(own, ...Array(12).fill('a-folder-name-of-some-length'))), { recursive: true });
  mkdirSync(other);
  const last = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { windowsHide: true, stdio: 'ignore' });
  t.after(() => stop(last));
  files.removeAfterExit(last.pid, [own, join(at, 'missing')], folder);
  assert(existsSync(own), 'nothing goes while the process runs');
  await stop(last);
  await until(() => !existsSync(folder));
  assert(existsSync(other));
});

test('shared readers and an exclusive writer arbitrate across processes and release on exit', async t => {
  const path = join(area(t), 'control.lock');
  writeFileSync(path, 'unrelated bytes');
  for (const mode of ['exclusive', 'shared']) {
    const holder = child('lock', path, mode);
    try {
      assert.deepEqual((await once(holder, 'message'))[0], { locked: true });
      assert.equal(withFile(path, files.tryLock), false);
      assert.equal(withFile(path, files.trySharedLock), mode === 'shared');
      assert.equal(readFileSync(path, 'utf8'), 'unrelated bytes');
    } finally { await stop(holder); }
    await until(() => withFile(path, files.tryLock));
  }
  withFile(path, fd => {
    assert(files.tryLock(fd));
    files.unlock(fd);
    assert(files.tryLock(fd));
  });
});

test('a third process sees ownership on both sides of the manager handoff', async t => {
  const directory = area(t), path = join(directory, 'manager.lock'), ready = join(directory, 'manager-ready');
  writeFileSync(path, '');
  const fd = openSync(path, 'r+'), gate = join(directory, 'begin-transfer');
  let manager;
  async function probe() {
    const observer = child('lock', path);
    try { return (await once(observer, 'message'))[0].locked; }
    finally { await stop(observer); }
  }
  try {
    assert(files.tryLock(fd));
    const launching = run.transferManagerLock(process.execPath, [fixture, 'manager', ready, gate],
      { stdio: ['ignore', 'ignore', 'inherit'] }, fd, 'fixture');
    void launching.catch(() => {});
    await until(() => existsSync(gate + '.entered'));
    try { assert.equal(await probe(), false); }
    finally {
      writeFileSync(gate, 'claim the lock');
      manager = await launching;
    }
    await until(() => existsSync(ready));
  } finally { closeSync(fd); }
  try { assert.equal(await probe(), false); }
  finally { if (manager) await stop(manager); }
  assert.equal(await probe(), true);
});

test('a named Job contains detached children and grandchildren until the stop sequence ends', async t => {
  const marker = join(area(t), 'tree');
  const { child: agent, group } = run.spawnGroup(process.execPath, [fixture, 'tree', marker], { stdio: ['pipe', 'ignore', 'inherit'] }, { kind: 'owned' });
  try {
    const pids = [];
    for (const role of ['tree', 'child', 'grandchild']) {
      const path = marker + '.' + role;
      const pid = await until(() => existsSync(path) && Number(readFileSync(path, 'utf8')));
      pids.push(pid);
    }
    assert(group.started && run.scope(agent.pid));
    assert.equal(group.started, run.started(agent.pid));
    assert.equal(run.bootId(), run.bootId());
    assert(run.processes().some(row => row.pid === agent.pid && row.command.includes(marker)));
    const members = await run.groupProcesses(group);
    assert(pids.every(pid => members.includes(pid)), 'every descendant belongs to the Job');
    assert.equal(run.forceStop({ ...group, started: String(BigInt(group.started) + 1n) }), false);
    assert.equal(run.requestStop(group), 'requested');
    await until(() => existsSync(marker + '.requested'));
    assert(pids.every(pid => run.started(pid) !== null));
    const exited = once(agent, 'exit');
    assert(run.forceStop(group));
    await exited;
    await until(() => pids.every(pid => run.started(pid) === null));
    assert.equal(run.groupAlive(group), false);
  } finally { await stop(agent); }
});

test('a process that hides its user is listed by the command it runs', async t => {
  const marker = join(area(t), 'hidden-user');
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', marker], { stdio: 'ignore', windowsHide: true });
  try {
    await once(child, 'spawn');
    hideUser(child.pid);
    assert.deepEqual(platform.run.processes().filter(row => row.pid === child.pid).map(row => [row.unreadable, row.command.includes(marker)]), [[undefined, true]]);
  } finally { await stop(child); }
});

test('an external command has no stop listener and inherits the original standard handles', async t => {
  const marker = join(area(t), 'external');
  const { child, group } = run.spawnGroup(process.execPath, [fixture, 'tree', marker, 'stdio'],
    { stdio: ['pipe', 'pipe', 'inherit'] }, { kind: 'external', bootstrap: join(kit, 'backend', 'windows-run.js') });
  try {
    assert(group?.started);
    const pids = [];
    for (const role of ['tree', 'child', 'grandchild']) {
      const path = marker + '.' + role;
      pids.push(await until(() => existsSync(path) && Number(readFileSync(path, 'utf8'))));
    }
    const reply = once(child.stdout, 'data');
    child.stdin.write('inherited pipe');
    assert.equal(String((await reply)[0]), 'inherited pipe');
    assert.equal(run.requestStop(group), 'unavailable');
    const exited = once(child, 'exit');
    assert(run.forceStop(group));
    await exited;
    await until(() => pids.every(pid => run.started(pid) === null));
    assert.equal(run.requestStop(group), 'gone');
  } finally { await stop(child); }
});

test('replacing an open file retries and a release pointer switches in one publication', async t => {
  const dir = area(t), pointer = join(dir, 'current');
  assert.equal(files.releasePointer.read(pointer), null);
  files.releasePointer.write(pointer, 'first');
  const holder = child('share', pointer);
  try {
    assert.equal((await once(holder, 'message'))[0], 'locked');
    writeFileSync(pointer + '.release', 'close the reader during the replacement');
    files.releasePointer.write(pointer, 'second');
    assert.equal(files.releasePointer.read(pointer), 'second');
  } finally { await stop(holder); }
  assert.throws(() => files.releasePointer.write(pointer, '..'));
  assert.equal(files.releasePointer.read(pointer), 'second');
});

test('junctions follow their directory and no-follow refuses to open them', t => {
  const dir = area(t), target = join(dir, 'target'), link = join(dir, 'linked');
  mkdirSync(target);
  writeFileSync(join(target, 'note'), 'fixture');
  files.linkDirectory(target, link);
  assert.equal(readFileSync(join(link, 'note'), 'utf8'), 'fixture');
  assert.throws(() => files.openNoFollow(link, constants.O_RDONLY));
  const original = join(dir, 'completed'), destination = join(dir, 'new');
  const fd = files.openNoFollow(original, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try { writeFileSync(fd, 'new file'); files.syncFile(fd); } finally { closeSync(fd); }
  files.publish(original, destination);
  assert.equal(readFileSync(destination, 'utf8'), 'new file');
  assert.throws(() => files.publish(join(target, 'note'), destination), { code: 'EEXIST' });
});

test('Windows PATH and PATHEXT locate npm and batch shims while preserving arguments', t => {
  const dir = area(t), prefix = join(dir, 'prefix with spaces'), pkg = join(dir, 'sample');
  mkdirSync(pkg);
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'synthetic-platform-bin', version: '1.0.0', bin: { 'fixture-node': 'cli.cjs' } }));
  writeFileSync(join(pkg, 'cli.cjs'), '#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)));');
  const npm = spawnSync(process.execPath, [join(kit, 'node_modules/npm/bin/npm-cli.js'), 'install', '--no-audit', '--no-fund',
    '--offline', '-g', '--prefix', prefix, pkg], { encoding: 'utf8' });
  assert.equal(npm.status, 0, npm.stderr);
  const env = { Path: 'unused', PATH: prefix + ';' + kit, Pathext: '.CMD;.EXE' };
  assert.equal(commands.npmDirectory(prefix), prefix);
  const [shim] = commands.find('fixture-node', env);
  assert(paths.same(shim, join(prefix, 'fixture-node.cmd')));
  const args = ['two words', 'a"b', 'x&y', '%USERNAME%', '日本語', ''];
  const launch = commands.plan(shim, args, env);
  const result = spawnSync(launch.command, launch.args, { ...launch, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), args);
  const batch = join(prefix, 'plain.cmd');
  writeFileSync(batch, '@echo off\r\necho %*\r\n');
  const batchPlan = commands.plan(batch, ['two words', 'a&b'], env);
  const actual = spawnSync(batchPlan.command, batchPlan.args, { ...batchPlan, encoding: 'utf8' });
  assert.equal(actual.status, 0, actual.stderr);
  assert.equal(actual.stdout.trim(), '"two words" "a&b"');
  assert.throws(() => commands.plan(batch, ['line\nsecond'], env));
  writeFileSync(batch, `@"${process.execPath}" "${join(pkg, 'cli.cjs')}" %*\r\n`);
  const trailing = ['C:\\path with spaces\\'];
  const forwards = commands.plan(batch, trailing, env);
  const forwarded = spawnSync(forwards.command, forwards.args, { ...forwards, encoding: 'utf8' });
  assert.equal(forwarded.status, 0, forwarded.stderr);
  assert.deepEqual(JSON.parse(forwarded.stdout), trailing);
  const script = join(prefix, 'plain.ps1');
  writeFileSync(script, "echo 'fixture'");
  assert.throws(() => commands.plan(script, [], env), { code: 'ENOEXEC' });
});

test('the host preserves the real path, rejects unsafe names and checks user ownership', t => {
  const dir = area(t);
  mkdirSync(join(dir, 'Mixed Case'));
  assert.equal(paths.normalize(join(dir, 'mixed case').replaceAll('\\', '/').replace(/^./, c => c.toLowerCase())),
    join(dir, 'Mixed Case'));
  assert(paths.contains(dir, join(dir, 'Mixed Case')));
  assert(!paths.contains(dir, dir + '2'));
  assert(paths.sameName('Report.md', 'report.MD'));
  for (const name of ['NUL.txt', 'con .txt', 'COM¹', 'tail.', 'tail ', 'a:b', 'a/b']) assert.equal(paths.validName(name), false, name);
  assert(paths.validName('作業メモ.md'));
  const shown = join(dir, '100%!complete');
  assert(paths.validName('100%!complete'));
  assert(commands.quote(shown).includes(shown));
  const source = { USERPROFILE: dir, TEMP: dir, ignored: 'not inherited' };
  const filtered = commands.childEnvironment({ PATH: kit }, source);
  assert.equal(filtered.USERPROFILE, dir);
  assert.equal(filtered.TEMP, dir);
  assert.equal(filtered.IGNORED, undefined);
  assert.equal(user.owner(), process.env.ALPACAWORK_WINDOWS_TEST_SID);
  assert.equal(user.home({ HOME: dir }), homedir());
  assert.equal(user.isSandboxed(), false);
  assert.equal(user.owns(join(dir, 'Mixed Case'), { directory: true }), true);
  assert.equal(user.owns(kit, { directory: true }), false);
});

test('a standard user can register, verify and delete a matching logon task', t => {
  const directory = area(t);
  const structured = serviceFixture(directory, join(directory, 'stopped'));
  const definition = { name: 'aw-fixture-' + randomUUID(), executable: process.execPath,
    args: structured.args, workingDirectory: directory, environment: structured.environment };
  assert.equal(service.observe(definition).state, 'absent');
  try {
    assert(service.register(definition));
    assert(service.known(definition.name));
    assert.equal(service.observe(definition).state, 'matching');
    assert.equal(service.observe({ ...definition, args: [...definition.args, 'unexpected'] }).state, 'conflict');
    assert(service.unregister(definition));
    assert.equal(service.observe(definition).state, 'absent');
  } finally {
    // A broken comparison still has to clean up the uniquely named fixture task.
    if (service.known(definition.name)) spawnSync('schtasks.exe', ['/Delete', '/TN', definition.name + '-' + user.owner(), '/F'], { windowsHide: true });
  }
});

test('a direct serve drains on request while its detached manager stays alive', async t => {
  const dir = area(t), ready = join(dir, 'serve'), serviceName = 'aw-direct-' + randomUUID();
  const serving = child('service', ready, serviceName);
  const lock = join(dir, 'manager.lock'), managerReady = join(dir, 'manager');
  writeFileSync(lock, '');
  let manager;
  try {
    assert.equal((await once(serving, 'message'))[0], 'listening');
    const fd = openSync(lock, 'r+');
    try {
      assert(files.tryLock(fd));
      manager = await run.transferManagerLock(process.execPath, [fixture, 'manager', managerReady],
        { stdio: ['ignore', 'ignore', 'inherit'] }, fd, 'fixture');
    } finally { closeSync(fd); }
    await until(() => existsSync(managerReady));
    const request = requestWindowsStop(serviceEventName(serviceName));
    assert(request);
    try { await until(() => request.drained()); } finally { request.close(); }
    assert.equal(readFileSync(ready + '.drained', 'utf8'), 'drained');
    assert(run.started(manager.pid));
  } finally {
    await stop(serving);
    if (manager) await stop(manager);
  }
});

test('file sync, read-only cleanup, open-fd realpath, junction unlink, and file-link fallback work for a standard user', t => {
  const dir = area(t);
  const nested = join(dir, 'a'.repeat(120), 'b'.repeat(120));
  mkdirSync(nested, { recursive: true });
  const file = join(nested, 'sample.txt');
  assert(file.length > 260);
  writeFileSync(file, 'hello');
  files.syncFilePath(file);
  chmodSync(file, 0o444);
  files.syncFilePath(file);
  const fd = files.openReadOnly(file);
  try {
    const resolved = files.realPathOfFd(fd, '');
    assert(resolved && paths.same(resolved, file), `expected realPathOfFd to match ${file}, got ${resolved}`);
  } finally { closeSync(fd); }
  chmodSync(file, 0o600);
  unlinkSync(file);
  assert.equal(existsSync(file), false);

  const src = join(dir, 'src.txt');
  writeFileSync(src, 'data');
  assert.equal(files.linkFile(src, join(dir, 'dst.txt')), false);

  const target = join(dir, 'skill-target'), link = join(dir, 'skill-link');
  mkdirSync(target);
  writeFileSync(join(target, 'SKILL.md'), '# skill');
  files.linkDirectory(target, link);
  const viaLink = files.openReadOnly(join(link, 'SKILL.md'));
  try { assert.equal(readFileSync(viaLink, 'utf8'), '# skill'); } finally { closeSync(viaLink); }
  files.unlinkDirectoryLink(link);
  assert.equal(existsSync(link), false);
  assert.equal(existsSync(join(target, 'SKILL.md')), true);
});

test('private file DACLs, close-before-unlink publication, and workspace location rules work as a standard user', t => {
  const dir = area(t);
  const secret = join(dir, 'secret.env');
  const temp = join(dir, 'secret.tmp');
  const wfd = openSync(temp, 'wx', 0o600);
  try { writeFileSync(wfd, 'TOKEN=fixture\n'); files.syncFile(wfd); } finally { closeSync(wfd); }
  user.restrictPrivate(temp);
  files.publish(temp, secret);
  unlinkSync(temp);
  assert.equal(existsSync(temp), false);

  const checkAccess = path => {
    const rfd = files.openNoFollow(path, constants.O_RDONLY);
    try { return user.inspectPrivateFile(rfd); } finally { closeSync(rfd); }
  };
  assert.equal(checkAccess(secret), 'ok');

  const grant = spawnSync('icacls.exe', [secret, '/grant', '*S-1-5-32-545:R'], { windowsHide: true, encoding: 'utf8' });
  assert.equal(grant.status, 0, grant.stderr);
  assert.equal(checkAccess(secret), 'permissions');

  user.restrictPrivate(secret);
  assert.equal(checkAccess(secret), 'ok');

  // Files in the fixture kit are owned by the admin runner, not this standard user.
  assert.equal(checkAccess(join(kit, 'package.json')), 'owner');

  // writePrivate writes atomically with owner+SYSTEM-only DACL and replaces existing files.
  const written = join(dir, 'private-write.json');
  files.writePrivate(written, '{"step":1}\n');
  assert.equal(readFileSync(written, 'utf8'), '{"step":1}\n');
  assert.equal(checkAccess(written), 'ok');
  files.writePrivate(written, '{"step":2}\n');
  assert.equal(readFileSync(written, 'utf8'), '{"step":2}\n');
  assert.equal(checkAccess(written), 'ok');

  // restrictPrivate(dir, { directory: true }) applies inheritable owner+SYSTEM-only DACL so children stay private.
  const privateDir = join(dir, 'private-ws');
  mkdirSync(privateDir);
  user.restrictPrivate(privateDir, { directory: true });
  const inheritedChild = join(privateDir, 'child.txt');
  writeFileSync(inheritedChild, 'secret');
  assert.equal(checkAccess(inheritedChild), 'ok');

  // restrictPrivate rejects a junction directly, while normalizing the junction first restricts the real target folder.
  const linkedTarget = join(dir, 'linked-ws-real');
  const linkedWs = join(dir, 'linked-ws-junction');
  mkdirSync(linkedTarget);
  files.linkDirectory(linkedTarget, linkedWs);
  assert.throws(() => user.restrictPrivate(linkedWs, { directory: true }));
  user.restrictPrivate(paths.normalize(linkedWs), { directory: true });
  const linkedChild = join(linkedWs, 'child.txt');
  writeFileSync(linkedChild, 'secret');
  assert.equal(checkAccess(linkedChild), 'ok');

  // user.home returns the same value for cloned env objects as for process.env.
  assert.equal(user.home({ ...process.env }), user.home());

  // Windows host naming rules reject reserved names, forbidden chars, and trailing dots/spaces, and fold case.
  for (const bad of ['CON', 'con', 'prn.txt', 'AUX.tar.gz', 'NUL ', 'COM1', 'COM¹', 'LPT²', 'CONIN$', 'CONOUT$.md', 'tail.', 'tail ', 'a:b', 'a*b', 'a\\b']) {
    assert.equal(paths.validName(bad), false, bad);
  }
  assert.equal(paths.validName('notes.md'), true);
  assert.equal(paths.validName('作業メモ.md'), true);
  assert.equal(paths.caseInsensitiveNames, true);
  assert.equal(paths.isValidAbsolute('C:\\Users\\demo\\work'), true);
  assert.equal(paths.isValidAbsolute('C:\\'), false);
  assert.equal(paths.isValidAbsolute('C:/Users/demo/work'), false);
  assert.equal(paths.isValidAbsolute('C:\\Users\\..\\work'), false);
  assert.equal(paths.sameName('Report.md', 'report.md'), true);
  assert.equal(paths.safeName('a:b?. '), 'a_b_');
  assert(paths.validName(paths.safeName('CON.txt')));
  assert.equal(paths.sameName('Report.md', 'other.md'), false);

  assert.equal(paths.workspaceLocationIssue('\\\\server\\share\\alpacawork', {}), 'unc');
  assert.equal(paths.workspaceLocationIssue('//server/share/alpacawork', {}), 'unc');
  const syncRoot = join(dir, 'OneDrive');
  mkdirSync(syncRoot);
  assert.equal(paths.workspaceLocationIssue(join(syncRoot, 'alpacawork'), { OneDrive: syncRoot }), 'synced_folder');
  assert.equal(paths.workspaceLocationIssue(join(dir, 'local-workspace'), {}), null);
  assert.deepEqual(paths.managedAgentConfigPaths('claude', { ProgramFiles: 'C:\\Program Files' }), [
    'C:\\Program Files\\ClaudeCode\\managed-settings.json',
    'C:\\Program Files\\ClaudeCode\\managed-settings.d',
    'C:\\Program Files\\ClaudeCode\\managed-mcp.json',
    'C:\\Program Files\\ClaudeCode\\CLAUDE.md',
  ]);
  assert.deepEqual(paths.managedAgentConfigPaths('codex', { ProgramData: 'C:\\ProgramData' }), [
    'C:\\ProgramData\\OpenAI\\Codex\\requirements.toml',
  ]);
});

test('native decoding accepts a PNG and refuses a corrupt image', t => {
  const dir = area(t);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
  const valid = join(dir, "valid image's pixels.png"), corrupt = join(dir, 'truncated.png');
  writeFileSync(valid, png);
  writeFileSync(corrupt, png.subarray(0, 33));
  assert.equal(platform.decodeImage(valid), true);
  assert.equal(platform.decodeImage(corrupt), false);
});

test('a competing directory publication leaves the finished bundle intact', t => {
  const dir = area(t);
  const scratch = join(dir, 'staging'), destination = join(dir, 'published');
  mkdirSync(scratch);
  mkdirSync(destination);
  writeFileSync(join(scratch, 'main.ts'), 'second publisher');
  writeFileSync(join(destination, 'main.ts'), 'first publisher');
  assert.throws(() => renameSync(scratch, destination), error => {
    t.diagnostic(`Directory publication conflict: ${error.code}`);
    return ['EPERM', 'EACCES', 'EEXIST', 'ENOTEMPTY'].includes(error.code);
  });
  assert.equal(readFileSync(join(destination, 'main.ts'), 'utf8'), 'first publisher');
});

test('immutable files and installed skills store work natively on Windows', async t => {
  const dir = area(t);
  const storeDir = join(dir, 'pins');
  publishImmutable(storeDir, 'op1.json', Buffer.from('{"ok":true}'));
  publishImmutable(storeDir, 'op1.json', Buffer.from('{"ok":true}'));
  assert.equal(readImmutable(storeDir, 'op1.json', 1024).toString('utf8'), '{"ok":true}');
  assert.throws(() => publishImmutable(storeDir, 'op1.json', Buffer.from('{"ok":false}')), /Immutable message conflict/);

  const skillsDir = join(dir, 'skills');
  mkdirSync(skillsDir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '0.1.0' }));
  const store = new InstalledSkillsStore(skillsDir);
  const opId = randomUUID();
  await store.session(session => {
    assert.equal(session.begin({ operationId: opId, release: dir, place: ['alpacawork'], remove: [] }), null);
    const receipt = session.commit();
    assert.equal(receipt.state, 'complete');
    assert.equal(receipt.operationId, opId);
  });
  const saved = store.read();
  assert(saved && saved.receipt.state === 'complete' && saved.receipt.operationId === opId);
});
