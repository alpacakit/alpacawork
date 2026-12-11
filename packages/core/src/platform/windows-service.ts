import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { koffi, pause, powerShell, systemExecutable, windowless } from './windows-native.js';
import { listenForStop, requestWindowsStop, stopEventApi } from './windows-events.js';
import { hasCode } from '../errors.js';
import { windowsFiles } from './windows-files.js';
import { windowsArgument, windowsCommands } from './windows-commands.js';
import { windowsPaths, windowsUser } from './windows-user.js';
import { validateService, type ServiceDefinition, type ServiceObservation } from './service-definition.js';
import type { HostAdapter } from './types.js';
import { readServiceFile, scheduledServeEvent, type ScheduledDefinition } from './windows-service-launcher.js';
const taskName = (name: string) => {
  if (!/^[a-z0-9][a-z0-9_.-]*$/i.test(name)) throw new Error('Invalid scheduled task name');
  return name + '-' + windowsUser.owner();
};
const xml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const restart = '<RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure>';
const settings = {
  MultipleInstancesPolicy: 'IgnoreNew', DisallowStartIfOnBatteries: 'false', StopIfGoingOnBatteries: 'false',
  ExecutionTimeLimit: 'PT0S', AllowStartOnDemand: 'true', Enabled: 'true',
};
function serviceFiles(definition: ServiceDefinition) {
  validateService(definition, windowsPaths.isAbsolute);
  const config = definition.environment.XDG_CONFIG_HOME || join(windowsUser.home(), '.config');
  const base = join(config, 'alpacawork', 'services', taskName(definition.name));
  const launcher = definition.launcher, dataPath = base + '.json', scriptPath = base + '.js';
  if (!launcher || !windowsPaths.isAbsolute(launcher) ||
      /[%"\x00-\x1f]/.test(definition.executable + launcher + definition.workingDirectory + dataPath))
    throw new Error('Task Scheduler needs absolute launcher paths without quotes, percent signs or control characters');

  const data: ScheduledDefinition = { ...definition, stopEvent: eventName(definition.name) };
  const command = [definition.executable, launcher, dataPath].map(arg => windowsArgument(arg)).join(' ');
  // Keep the wrapper ASCII and keep its exit status tied to the hidden process it starts.
  const literal = JSON.stringify(command).replace(/[^\x00-\x7f]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
  const script = `var shell = new ActiveXObject("WScript.Shell");\ntry { WScript.Quit(shell.Run(${literal}, ${windowless.showWindow}, true)); }\ncatch (error) { WScript.Quit(1); }\n`;
  return { scriptPath, files: [{ path: dataPath, text: JSON.stringify(data) + '\n' }, { path: scriptPath, text: script }] };
}
function readSaved(path: string): string | null {
  try { return readServiceFile(path); }
  catch (error) { if (hasCode(error, 'ENOENT')) return null; throw error; }
}
function taskXml(definition: ServiceDefinition) {
  const sid = windowsUser.owner();
  const entry = systemExecutable('wscript.exe');
  const args = '/b /e:JScript ' + windowsArgument(serviceFiles(definition).scriptPath);
  const options = Object.entries(settings).map(([key, value]) => `<${key}>${value}</${key}>`).join('');
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>${sid}</UserId></LogonTrigger></Triggers>
  <Principals><Principal id="Author"><UserId>${sid}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>${options}${restart}</Settings>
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
      if ($node.Name -eq 'RestartOnFailure') {
        if ($actual.Settings.RestartOnFailure.Interval -ne $node.Interval -or
            $actual.Settings.RestartOnFailure.Count -ne $node.Count) { exit 2 }
      } else {
        $value=$actual.Settings.($node.Name)
        # These two are also the scheduler defaults and may be omitted on export.
        if (!$value -and $node.Name -in 'Enabled','AllowStartOnDemand') { continue }
        if ($value -ne $node.InnerText) { exit 2 }
      }
    }
    if ($actual.Settings.RunOnlyIfIdle -eq 'true' -or $actual.Settings.RunOnlyIfNetworkAvailable -eq 'true') { exit 2 }`, env);
  if (result.status === 0) return true;
  if (result.status === 2) return false;
  throw new Error(`Cannot compare scheduled service definition: ${result.stderr.trim()}`);
}

function eventName(name: string): string {
  const key = createHash('sha256').update(taskName(name).toLowerCase()).digest('hex');
  return `Global\\alpacawork-service-${key}`;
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
  guidance(name) {
    const task = windowsCommands.quote(taskName(name));
    return { inspect: `schtasks /Query /TN ${task} /XML`, start: `schtasks /Run /TN ${task}`,
      remove: `alpacawork stop\nschtasks /Delete /TN ${task} /F` };
  },
  onStop(stop, name) {
    const event = name ? eventName(name) : process.env[scheduledServeEvent];
    if (!event) return () => {};
    return listenForStop(stopEventApi(koffi()), event, stop).close;
  },
  requestStop(name) { return requestWindowsStop(eventName(name)); },
  observe(definition): ServiceObservation {
    const task = readTask(definition.name);
    if (task.state === 'unavailable') return { state: task.state, running: false, registrationStarts: false };
    const files = serviceFiles(definition).files.map(file => ({ ...file, saved: readSaved(file.path) }));
    if (task.state === 'absent') return { state: files.every(file => file.saved === null || file.saved === file.text) ? 'absent' : 'conflict',
      running: false, registrationStarts: false };
    return { state: files.every(file => file.saved === file.text) && task.enabled && matches(definition, task.xml) ? 'matching' : 'conflict',
      running: task.running, registrationStarts: false };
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
      for (const file of serviceFiles(definition).files) publishDefinition(file);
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
    for (const { path } of serviceFiles(definition).files) {
      try { unlinkSync(path); } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
    }
    return true;
  },
  start(definition) {
    const state = this.observe(definition);
    return state.state === 'matching' && (state.running || schtasks('Run', definition.name).status === 0);
  },
  stop(service) {
    const name = typeof service === 'string' ? service : service.name;
    if (typeof service !== 'string') {
      const state = this.observe(service);
      if (state.state !== 'matching' && state.state !== 'absent') return false;
    }
    const deadline = performance.now() + 15_000;
    let request: ReturnType<typeof requestWindowsStop> = null;
    let drainedAt = 0;
    let endIssued = false;
    try {
      while (performance.now() < deadline) {
        const task = readTask(name);
        if (task.state === 'unavailable') return false;
        request ??= requestWindowsStop(eventName(name));
        const running = task.state === 'present' && task.running;
        if (!running && !request?.listening()) return true;
        // End only after serve has closed and confirmed the completion of its writes.
        if (request?.drained()) {
          drainedAt ||= performance.now();
        }
        if (running && !endIssued && drainedAt && performance.now() - drainedAt >= 2000) {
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
    return this.stop(service) && (typeof service === 'string'
      ? schtasks('Run', service).status === 0 : this.start(service));
  },
  restarts: () => 0,
};
