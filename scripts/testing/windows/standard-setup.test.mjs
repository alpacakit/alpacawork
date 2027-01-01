import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { platform } from './dist/index.js';
import { withProcess, QUERY_LIMITED } from './dist/platform/windows-processes.js';
import { processOwner } from './dist/platform/windows-security.js';
import { check as checkWindows, kernel32, native, powerShell, systemExecutable } from './dist/platform/windows-native.js';
import { check, installedConnection, installedFixture, json } from './installed-fixture.mjs';

const exec = promisify(execFile);

async function listenerPid(url) {
  const address = new URL(url).host;
  const { stdout } = await exec(systemExecutable('netstat.exe'), ['-ano', '-p', 'tcp'], { windowsHide: true, timeout: 5000 });
  const listeners = stdout.split(/\r?\n/).map(line => line.trim().split(/\s+/))
    .filter(row => row[0] === 'TCP' && row[1] === address && row[2] === '0.0.0.0:0');
  assert.equal(listeners.length, 1, `Expected one listening process for ${address}`);
  return Number(listeners[0].at(-1));
}

function scheduler(operation, task, ...args) {
  return exec(systemExecutable('schtasks.exe'), [`/${operation}`, '/TN', task, ...args],
    { windowsHide: true, timeout: 8000 });
}

function scheduledAction(taskName) {
  const result = powerShell(`
    $scheduler = New-Object -ComObject Schedule.Service
    $scheduler.Connect()
    $task = $scheduler.GetFolder('\\').GetTask($env:ALPACAWORK_TEST_TASK)
    $principal = $task.Definition.Principal
    $owner = $principal.UserId
    if ($owner -notmatch '^S-1-') {
      $owner = ([Security.Principal.NTAccount]::new($owner)).Translate([Security.Principal.SecurityIdentifier]).Value
    }
    $action = $task.Definition.Actions.Item(1)
    @{
      owner = $owner; logon = [int]$principal.LogonType; runLevel = [int]$principal.RunLevel
      state = [int]$task.State; lastResult = [int]$task.LastTaskResult
      path = $action.Path; arguments = $action.Arguments; cwd = $action.WorkingDirectory
    } | ConvertTo-Json -Compress
  `, { ...process.env, ALPACAWORK_TEST_TASK: taskName });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function processToken(pid) {
  const security = native('advapi32.dll');
  const openToken = security.func('int OpenProcessToken(intptr_t, uint32_t, void *)');
  const tokenInfo = security.func('int GetTokenInformation(intptr_t, int, void *, uint32_t, void *)');
  return withProcess(pid, QUERY_LIMITED, handle => {
    const tokenOut = Buffer.alloc(8), elevated = Buffer.alloc(4);
    checkWindows(openToken(handle, 8, tokenOut), 'OpenProcessToken');
    const token = tokenOut.readBigUInt64LE();
    try {
      checkWindows(tokenInfo(token, 20, elevated, elevated.length, Buffer.alloc(4)), 'GetTokenInformation(TokenElevation)');
      return { owner: processOwner(handle), elevated: elevated.readUInt32LE() !== 0 };
    } finally { kernel32().close(token); }
  });
}

test('the npm-installed setup registers and resumes windowlessly as a standard user', async t => {
  const owner = process.env.ALPACAWORK_WINDOWS_TEST_SID;
  assert.match(owner, /^S-1-5-21-/);
  assert.deepEqual(processToken(process.pid), { owner, elevated: false });
  const root = mkdtempSync(join(process.env.ALPACAWORK_WINDOWS_TEST_ROOT, 'standard-setup-'));
  const { install, command, env, recordPath, services } = installedFixture(root);
  let sampler, action;
  let launcherError = '';
  let taskName;
  let installed = false;
  t.after(async () => {
    if (sampler && sampler.exitCode === null) sampler.kill();
    try {
      if (installed) await command(['uninstall', '--yes']);
      else if (action?.pid) await command(['stop']).catch(() => {});
    } finally {
      if (action?.pid && action.exitCode === null && action.signalCode === null) {
        const exited = once(action, 'exit');
        action.kill();
        await exited;
      }
      // An incomplete setup deliberately keeps its recovery journal. Remove only this test user's task.
      if (taskName && platform.service.known(taskName)) {
        const task = `${taskName}-${owner}`;
        await scheduler('End', task).catch(() => {});
        await scheduler('Delete', task, '/F');
      }
      rmSync(root, { recursive: true, maxRetries: 20, retryDelay: 250 });
    }
  });
  try {
    await install('0.0.1');
    sampler = spawn(process.execPath, [join(import.meta.dirname, 'visible-windows.mjs')],
      { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    const [desktop] = await once(sampler, 'message');
    t.diagnostic(`Standard-user desktop: ${JSON.stringify(desktop)}`);
    const setup = ['setup', '--yes', '--lang', 'ja-JP', '--no-open'];
    // Secondary Logon creates a standard token on this desktop, but it does not sign the user
    // in to the console. Let genuine setup register the InteractiveToken task. If Scheduler
    // cannot dispatch it, start its Node launcher under this standard token. The runneradmin
    // tests exercise the conhost wrapper via Task Scheduler on the logged-in desktop.
    const initial = await command(setup, {}, 150_000).then(() => null, error => error);
    const record = json(recordPath);
    assert.equal(record.owner, owner);
    taskName = record.service.name;
    assert(platform.service.known(taskName));
    const registered = scheduledAction(`${taskName}-${owner}`);
    assert.equal(registered.owner, owner);
    assert.equal(registered.logon, 3); // TASK_LOGON_INTERACTIVE_TOKEN
    assert.equal(registered.runLevel, 0); // TASK_RUNLEVEL_LUA
    if (initial) {
      assert.equal(typeof initial.code, 'number', initial.message);
      assert.notEqual(initial.code, 0);
      assert.equal(registered.state, 3); // TASK_STATE_READY
      assert.equal(registered.lastResult, 0x41303); // SCHED_S_TASK_HAS_NOT_RUN
      assert.equal(registered.path.toLowerCase(), systemExecutable('conhost.exe').toLowerCase());
      const args = /^--headless "([^"]+)" "([^"]+)" "([^"]+)"$/.exec(registered.arguments);
      assert(args, 'Expected the registered action to name Node, the launcher and its definition');
      const [, node, launcher, definition] = args;
      t.diagnostic('The standard user has no Scheduler logon. Starting the registered Node launcher under the standard token.');
      action = spawn(node, [launcher, definition], {
        cwd: registered.cwd, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
      });
      action.stderr.setEncoding('utf8').on('data', chunk => { launcherError = (launcherError + chunk).slice(-16000); });
      await once(action, 'spawn');
    }

    const { connection, identity } = installedConnection(record.workspace);
    const first = await check(identity, 'identity from the standard-user task action');
    if (initial) await command(setup, {}, 150_000);
    installed = true;
    assert.equal(first.root, record.workspace);
    assert.equal(first.generation, connection().generation);
    const pid = await listenerPid(connection().url);
    assert.deepEqual(processToken(pid), { owner, elevated: false });
    t.diagnostic(`Listening serve PID ${pid} has standard-user SID ${owner} and TokenElevation=0`);

    const bytes = readFileSync(recordPath);
    await command(setup);
    assert.deepEqual(readFileSync(recordPath), bytes);
    assert.deepEqual(await check(identity, 'identity after second standard-user setup'), first);
    assert.equal(await listenerPid(connection().url), pid);

    // Agents installed after the service change the user's Path, not the running server's. Their folder is named
    // through a variable added with it, as version managers do.
    const agents = ['claude', 'codex', 'grok', 'agy', 'pi', 'opencode'];
    const inspect = async () => JSON.parse((await command(['config', 'inspect'])).stdout).detected;
    const before = await inspect();
    for (const agent of agents) assert.equal(before[agent].command, null, agent);
    const late = join(root, 'late');
    mkdirSync(late);
    for (const agent of agents) writeFileSync(join(late, `${agent}.cmd`),
      `@"${process.execPath}" "${join(import.meta.dirname, 'installed-agent.mjs')}" ${agent} %*\r\n`);
    const added = powerShell(`
      $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
      $key.SetValue('ALPACAWORK_TEST_LATE', $env:ALPACAWORK_TEST_LATE, 'String')
      $key.SetValue('Path', '%ALPACAWORK_TEST_LATE%', 'ExpandString')
      $key.Close()
    `, { ...process.env, ALPACAWORK_TEST_LATE: late });
    assert.equal(added.status, 0, added.stderr);
    const found = await inspect();
    for (const agent of agents) {
      assert.equal(found[agent].command?.toLowerCase(), join(late, `${agent}.cmd`).toLowerCase());
      assert.equal(found[agent].version, '2.1.100 (Claude Code)', agent);
    }

    const measured = once(sampler, 'message');
    sampler.send('done');
    const [windows] = await measured;
    t.diagnostic(`Standard-user console windows: ${JSON.stringify(windows)}`);
    assert.equal(desktop.stationName, 'WinSta0');
    assert(desktop.session > 0 && windows.samples > 100);
    assert.equal(windows.visible, 0);
  } catch (error) {
    if (action) t.diagnostic(`Direct launcher PID ${action.pid}, exit ${action.exitCode}: ${launcherError}`);
    if (error.stdout) t.diagnostic(error.stdout);
    if (error.stderr) t.diagnostic(error.stderr);
    const setupLog = join(root, 'home', '.local', 'state', 'alpacawork', 'setup.log');
    if (existsSync(setupLog)) t.diagnostic(readFileSync(setupLog, 'utf8').slice(-16000));
    if (existsSync(services)) for (const file of readdirSync(services).filter(name => name.endsWith('.log')))
      t.diagnostic(readFileSync(join(services, file), 'utf8').slice(-16000));
    if (existsSync(recordPath)) {
      const record = json(recordPath);
      if (record.owner === owner && record.service) {
        taskName = record.service.name;
        const detail = await scheduler('Query', `${taskName}-${owner}`, '/V', '/FO', 'LIST').catch(failure => failure);
        t.diagnostic(detail.stdout || detail.stderr);
      }
    }
    throw error;
  }
});
