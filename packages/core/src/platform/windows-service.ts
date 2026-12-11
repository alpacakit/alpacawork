import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { pause, powerShell, systemExecutable, windowless } from './windows-native.js';
import { listenForStop, requestWindowsStop } from './windows-events.js';
import { hasCode, Problem } from '../errors.js';
import { PROBLEM_CODE } from '../codes.js';
import { windowsFiles } from './windows-files.js';
import { windowsArgument, windowsCommands } from './windows-commands.js';
import { windowsPaths, windowsUser } from './windows-user.js';
import { validateService, type ServiceDefinition, type ServiceObservation } from './service-definition.js';
import type { Environment, HostAdapter } from './types.js';
import { readServiceFile, scheduledServeEvent, type ScheduledDefinition } from './windows-service-launcher.js';
import { writePointer } from './files.js';
import { readServiceState, serviceArtifacts } from './windows-service-state.js';
import { joinJob, serviceJobEnvironment } from './windows-jobs.js';
import { started } from './windows-processes.js';
import { configDirectory } from './user-config.js';
const taskName = (name: string) => {
  if (!/^[a-z0-9][a-z0-9_.-]*$/i.test(name)) throw new Error('Invalid scheduled task name');
  return name + '-' + windowsUser.owner();
};
const xml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const settings = {
  MultipleInstancesPolicy: 'IgnoreNew', DisallowStartIfOnBatteries: 'false', StopIfGoingOnBatteries: 'false',
  ExecutionTimeLimit: 'PT0S', AllowStartOnDemand: 'true', Enabled: 'true',
};
const definitionPath = (name: string, env: Environment) =>
  join(configDirectory(env, windowsUser.home(env)), 'services', taskName(name) + '.json');

function serviceFiles(definition: ServiceDefinition) {
  validateService(definition, windowsPaths.isAbsolute);
  const path = definitionPath(definition.name, definition.environment);
  const { launcher } = serviceArtifacts(path);
  if (!windowsPaths.isAbsolute(path) ||
      /[%!"\x00-\x1f]/.test(definition.executable + launcher + definition.workingDirectory + path))
    throw new Problem(PROBLEM_CODE.invalidInput, 'Task Scheduler needs absolute launcher paths without quotes, percent signs, exclamation marks or control characters');
  const releases = definition.environment.ALPACAWORK_MANAGED_RELEASES;
  const [separator, executable, ...args] = definition.args;
  if (!releases || !windowsPaths.isAbsolute(releases) || separator !== '--' || !executable ||
      !windowsPaths.contains(join(releases, 'current'), executable))
    throw new Error('The scheduled service must name an entry under the current release');
  const entry = relative(join(releases, 'current'), executable);
  if (!entry.split(/[\\/]/).every(windowsPaths.validName)) throw new Error('Invalid scheduled service entry');
  const data: ScheduledDefinition = { ...definition, args, entry, stopEvent: serviceEventName(definition.name) };
  const actionArgs = '--headless ' + [definition.executable, launcher, path].map(arg => windowsArgument(arg)).join(' ');
  return { path, text: JSON.stringify(data) + '\n', data, actionArgs };
}

function installLauncher(path: string, definition: ScheduledDefinition): void {
  const releases = definition.environment.ALPACAWORK_MANAGED_RELEASES!;
  const release = windowsFiles.releasePointer.read(join(releases, 'current'));
  if (!release) throw new Error('The scheduled service has no current release');
  const source = join(releases, release, dirname(definition.entry), 'windows-service-launcher.mjs');
  const target = serviceArtifacts(path).launcher;
  const text = readServiceFile(source);
  if (readSaved(target) !== text) writePointer(target, text, windowsFiles);
}

function readSaved(path: string): string | null {
  try { return readServiceFile(path); }
  catch (error) { if (hasCode(error, 'ENOENT')) return null; throw error; }
}
function taskXml(definition: ServiceDefinition) {
  const sid = windowsUser.owner();
  const entry = systemExecutable('conhost.exe');
  const { actionArgs: args } = serviceFiles(definition);
  const options = Object.entries(settings).map(([key, value]) => `<${key}>${value}</${key}>`).join('');
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>${sid}</UserId></LogonTrigger></Triggers>
  <Principals><Principal id="Author"><UserId>${sid}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>${options}</Settings>
  <Actions Context="Author"><Exec><Command>${xml(entry)}</Command><Arguments>${xml(args)}</Arguments>
  <WorkingDirectory>${xml(definition.workingDirectory)}</WorkingDirectory></Exec></Actions>
</Task>`;
}

function schtasks(operation: string, name: string, ...args: string[]) {
  const result = spawnSync(systemExecutable('schtasks.exe'), ['/' + operation, '/TN', taskName(name), ...args],
    { windowsHide: windowless.windowsHide, timeout: 8000, encoding: 'buffer' });
  if (result.error) throw result.error;
  return result;
}
function taskXmlText(buffer: Buffer): string {
  return (buffer[0] === 255 && buffer[1] === 254 || buffer[1] === 0
    ? buffer.toString('utf16le') : buffer.toString('utf8')).replace(/^\uFEFF/, '');
}

type RegisteredTask = { state: 'unavailable' } | { state: 'absent' } | { state: 'present'; running: boolean; enabled: boolean; xml: string };
function readTask(name: string): RegisteredTask {
  const result = schtasks('Query', name, '/XML');
  // Numeric COM state avoids relying on the language of schtasks output.
  const probe = powerShell(`
    $scheduler=New-Object -ComObject Schedule.Service
    $scheduler.Connect()
    try { $task=$scheduler.GetFolder('\\').GetTask($env:ALPACAWORK_TASK_NAME) }
    catch {
      if ($_.Exception.HResult -eq -2147024894 -or $_.Exception.InnerException.HResult -eq -2147024894) { exit 2 }
      throw
    }
    @{ running=([int]$task.State -in 2,4); enabled=[bool]$task.Enabled } | ConvertTo-Json -Compress`,
  { ...process.env, ALPACAWORK_TASK_NAME: taskName(name) });
  if (probe.status === 2) return { state: 'absent' };
  if (probe.status !== 0 || result.status !== 0) return { state: 'unavailable' };
  return { state: 'present', ...JSON.parse(probe.stdout), xml: taskXmlText(result.stdout) };
}

/** Scheduler supplies defaults and may represent a SID as an account name when it exports a definition. */
function matches(definition: ServiceDefinition, observed: string): boolean {
  const expected = taskXml(definition);
  const env = { ...process.env, ALPACAWORK_TASK_XML: Buffer.from(observed).toString('base64'),
    ALPACAWORK_EXPECTED_XML: Buffer.from(expected).toString('base64') };
  const result = powerShell(`
    function Load([string]$text) {
      [xml][Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($text))
    }
    function Sid([string]$value) {
      if ($value -match '^S-1-') { return $value }
      return ([Security.Principal.NTAccount]::new($value)).Translate([Security.Principal.SecurityIdentifier]).Value
    }
    $actual=(Load $env:ALPACAWORK_TASK_XML).Task
    $expected=(Load $env:ALPACAWORK_EXPECTED_XML).Task
    if (@($actual.Actions.ChildNodes).Count -ne 1 -or @($actual.Triggers.ChildNodes).Count -ne 1 -or
        @($actual.Principals.ChildNodes).Count -ne 1 -or !($actual.Actions.Exec) -or !($actual.Triggers.LogonTrigger)) { exit 2 }
    $principal=$actual.Principals.Principal
    $trigger=$actual.Triggers.LogonTrigger
    if ((Sid $principal.UserId) -ne $expected.Principals.Principal.UserId -or
        (Sid $trigger.UserId) -ne $expected.Triggers.LogonTrigger.UserId -or
        ($principal.LogonType -and $principal.LogonType -ne 'InteractiveToken') -or
        ($principal.RunLevel -and $principal.RunLevel -ne 'LeastPrivilege') -or
        $actual.Actions.Context -ne $principal.id -or $trigger.Enabled -eq 'false' -or $trigger.StartBoundary -or
        $trigger.EndBoundary -or $trigger.Delay -or $trigger.Repetition) { exit 2 }
    foreach ($field in 'Command','Arguments','WorkingDirectory') {
      if ($actual.Actions.Exec.$field -cne $expected.Actions.Exec.$field) { exit 2 }
    }
    foreach ($node in $expected.Settings.ChildNodes) {
      $value=$actual.Settings.($node.Name)
      # These two are also the scheduler defaults and may be omitted on export.
      if (!$value -and $node.Name -in 'Enabled','AllowStartOnDemand') { continue }
      if ($value -ne $node.InnerText) { exit 2 }
    }
    if ($actual.Settings.RunOnlyIfIdle -eq 'true' -or $actual.Settings.RunOnlyIfNetworkAvailable -eq 'true') { exit 2 }`, env);
  if (result.status === 0) return true;
  if (result.status === 2) return false;
  throw new Error(`Cannot compare scheduled service definition: ${result.stderr.trim()}`);
}

export function serviceEventName(name: string): string {
  const key = createHash('sha256').update(taskName(name).toLowerCase()).digest('hex');
  return `alpacawork-service-${key}`;
}
function publishDefinition({ path, text }: { path: string; text: string }): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const stage = mkdtempSync(join(dir, 'definition-'));
  try {
    const temporary = join(stage, 'definition');
    const fd = openSync(temporary, 'wx', 0o600);
    try { writeFileSync(fd, text); windowsFiles.syncFile(fd); } finally { closeSync(fd); }
    try { windowsFiles.publish(temporary, path); }
    catch (error) { if (!hasCode(error, 'EEXIST') || readSaved(path) !== text) throw error; }
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

export const windowsService: HostAdapter['service'] = {
  manager: 'Task Scheduler',
  guidance(name, env = process.env) {
    const task = windowsCommands.quote(taskName(name));
    const log = windowsCommands.quote(serviceArtifacts(definitionPath(name, env)).log);
    return { inspect: `schtasks /Query /TN ${task} /XML\nif exist ${log} type ${log}`, start: `schtasks /Run /TN ${task}`,
      remove: `alpacawork stop\nschtasks /Delete /TN ${task} /F` };
  },
  onStop(stop) {
    const event = process.env[scheduledServeEvent];
    if (!event) return () => {};
    process.env[serviceJobEnvironment] = joinJob('service');
    return listenForStop(event, stop).close;
  },
  observe(definition): ServiceObservation {
    const file = serviceFiles(definition);
    const task = readTask(definition.name);
    if (task.state === 'unavailable') return { state: task.state, running: false, registrationStarts: false };
    const saved = readSaved(file.path);
    if (task.state === 'absent') return { state: saved === null || saved === file.text ? 'absent' : 'conflict',
      running: false, registrationStarts: false };
    const matching = saved === file.text && task.enabled && matches(definition, task.xml);
    const artifacts = serviceArtifacts(file.path);
    const outcome = matching && !task.running ? readServiceState(artifacts.state) : null;
    const failure = outcome?.phase === 'exhausted' && outcome.lastExitCode !== null
      ? { restarts: outcome.restarts, exitCode: outcome.lastExitCode, log: artifacts.log } : undefined;
    return { state: matching ? 'matching' : 'conflict', running: task.running, registrationStarts: false, ...(failure && { failure }) };
  },
  activeProcess(definition) {
    const { path, text } = serviceFiles(definition);
    if (readSaved(path) !== text) return null;
    const process = readServiceState(serviceArtifacts(path).state)?.serving;
    if (!process) return null;
    try { return started(process.pid) === process.started ? process.pid : null; }
    catch (error) { if (hasCode(error, 'EACCES')) return null; throw error; }
  },
  known(name) {
    const task = readTask(name);
    return task.state === 'present' && task.enabled;
  },
  register(definition) {
    const state = this.observe(definition);
    if (state.state !== 'absent') return state.state === 'matching';
    const directory = mkdtempSync(join(tmpdir(), 'alpacawork-task-'));
    try {
      const path = join(directory, 'task.xml');
      writeFileSync(path, '\uFEFF' + taskXml(definition), { flag: 'wx', encoding: 'utf16le' });
      const file = serviceFiles(definition);
      publishDefinition(file);
      installLauncher(file.path, file.data);
      const result = schtasks('Create', definition.name, '/XML', path);
      if (result.status !== 0) {
        console.error(taskXmlText(result.stderr).trim());
        return false;
      }
      return this.observe(definition).state === 'matching';
    } finally { rmSync(directory, { force: true, recursive: true }); }
  },
  unregister(definition) {
    const state = this.observe(definition);
    if (state.state !== 'absent' &&
        (state.state !== 'matching' || state.running || schtasks('Delete', definition.name, '/F').status !== 0)) return false;
    const { path: file } = serviceFiles(definition);
    for (const path of [file, ...Object.values(serviceArtifacts(file))]) {
      try { unlinkSync(path); } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
    }
    return true;
  },
  start(definition) {
    const state = this.observe(definition);
    if (state.state !== 'matching') return false;
    if (state.running) return true;
    const file = serviceFiles(definition);
    installLauncher(file.path, file.data);
    return schtasks('Run', definition.name).status === 0;
  },
  stop(service) {
    const name = typeof service === 'string' ? service : service.name;
    if (typeof service !== 'string') {
      const state = this.observe(service);
      if (state.state !== 'matching' && state.state !== 'absent') return false;
    }
    const forceAt = performance.now() + 12_000;
    const deadline = forceAt + 8_000;
    let request: ReturnType<typeof requestWindowsStop> = null;
    let drainedAt = 0;
    let endIssued = false;
    try {
      while (performance.now() < deadline) {
        const task = readTask(name);
        if (task.state === 'unavailable') return false;
        request ??= requestWindowsStop(serviceEventName(name));
        const running = task.state === 'present' && task.running;
        if (!running && !request?.listening()) return true;
        // Prefer the acknowledgement. End also bounds a serve that never finishes draining.
        if (request?.drained()) {
          drainedAt ||= performance.now();
        }
        const now = performance.now();
        if (running && !endIssued && (now >= forceAt || drainedAt && now - drainedAt >= 2000)) {
          endIssued = true;
          const ended = schtasks('End', name);
          if (ended.status !== 0) {
            const current = readTask(name);
            if (current.state === 'unavailable' || (current.state === 'present' && current.running)) return false;
          }
        }
        pause(100);
      }
      return false;
    } finally {
      request?.close();
    }
  },
  restart(service) {
    if (!this.stop(service)) return false;
    if (typeof service !== 'string') return this.start(service);
    const path = definitionPath(service, process.env);
    const saved = readSaved(path);
    if (saved === null) return false;
    installLauncher(path, JSON.parse(saved));
    return schtasks('Run', service).status === 0;
  },
  restarts: (name, env = process.env) => readServiceState(serviceArtifacts(definitionPath(name, env)).state)?.restarts ?? 0,
};
