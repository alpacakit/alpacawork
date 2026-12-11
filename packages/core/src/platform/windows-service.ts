import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check, kernel32, native, pause, powerShell, systemExecutable, windowsError, type Handle } from './windows-native.js';
import { windowsArgument, windowsCommands } from './windows-commands.js';
import { windowsPaths, windowsUser } from './windows-user.js';
import { validateService, type ServiceDefinition, type ServiceObservation } from './service-definition.js';
import type { HostAdapter } from './types.js';

const SERVICE = 'ALPACAWORK_SCHEDULED_SERVICE';
const taskName = (name: string) => {
  if (!/^[a-z0-9][a-z0-9_.-]*$/i.test(name)) throw new Error('Invalid scheduled task name');
  return name;
};
const xml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const restart = '<RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure>';
const settings = {
  MultipleInstancesPolicy: 'IgnoreNew', DisallowStartIfOnBatteries: 'false', StopIfGoingOnBatteries: 'false',
  ExecutionTimeLimit: 'PT0S', AllowStartOnDemand: 'true', Enabled: 'true',
};
function action(definition: ServiceDefinition) {
  const environment = { ...definition.environment, [SERVICE]: definition.name };
  const payload = Buffer.from(JSON.stringify([environment, definition.args]), 'utf8').toString('base64');
  const code = `const [env, args] = JSON.parse(Buffer.from('${payload}', 'base64'));
    for (const [name, value] of Object.entries(env)) process.env[name] = value;
    if (args[0] === '--') args.shift();
    const entry = args.shift();
    process.argv = [process.execPath, entry, ...args];
    import(require('node:url').pathToFileURL(entry).href).catch(error => { console.error(error); process.exitCode = 1; });`;
  // Task Scheduler expands percent variables in actions. The payload is base64 and contains no percent signs.
  return ['--eval', code.replaceAll('\n', ' ')].map(arg => windowsArgument(arg)).join(' ');
}
function taskXml(definition: ServiceDefinition) {
  validateService(definition, windowsPaths.isAbsolute);
  if (/[%"\x00-\x1f]/.test(definition.executable + definition.workingDirectory))
    throw new Error('Task Scheduler paths cannot contain quotes, percent signs or control characters');
  const sid = windowsUser.owner();
  const options = Object.entries(settings).map(([key, value]) => `<${key}>${value}</${key}>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>${sid}</UserId></LogonTrigger></Triggers>
  <Principals><Principal id="Author"><UserId>${sid}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>${options}${restart}</Settings>
  <Actions Context="Author"><Exec><Command>${xml(definition.executable)}</Command><Arguments>${xml(action(definition))}</Arguments>
  <WorkingDirectory>${xml(definition.workingDirectory)}</WorkingDirectory></Exec></Actions>
</Task>`;
}

function schtasks(operation: string, name: string, ...args: string[]) {
  const result = spawnSync(systemExecutable('schtasks.exe'), ['/' + operation, '/TN', taskName(name), ...args],
    { windowsHide: true, timeout: 8000, encoding: 'buffer' });
  if (result.error) throw result.error;
  return result;
}
function taskXmlText(buffer: Buffer): string {
  return (buffer[0] === 255 && buffer[1] === 254 || buffer[1] === 0
    ? buffer.toString('utf16le') : buffer.toString('utf8')).replace(/^\uFEFF/, '');
}

type RegisteredTask = { state: 'unavailable' | 'absent' } | { state: 'present'; running: boolean; enabled: boolean; xml: string };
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
  { ...process.env, ALPACAWORK_TASK_NAME: name });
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
        @($actual.Principals.ChildNodes).Count -ne 1 -or !(\$actual.Actions.Exec) -or !($actual.Triggers.LogonTrigger)) { exit 2 }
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

let events: ReturnType<typeof loadEvents> | undefined;
function loadEvents() {
  const dll = native('kernel32.dll');
  return {
    create: dll.func('intptr_t CreateEventW(void *, int, int, str16)'),
    open: dll.func('intptr_t OpenEventW(uint32_t, int, str16)'),
    set: dll.func('int SetEvent(intptr_t)'),
  };
}
function eventName(name: string, kind: 'stop' | 'drained') {
  const key = createHash('sha256').update(windowsUser.owner()).update('/').update(name.toLowerCase()).digest('hex');
  // The CLI may be running in a different interactive session from the scheduled task.
  return `Global\\alpacawork-service-${key}-${kind}`;
}
function openEvent(name: string, kind: 'stop' | 'drained', access: number): Handle | null {
  const handle = (events ??= loadEvents()).open(access, 0, eventName(name, kind));
  if (handle) return handle;
  const code = kernel32().error();
  if (code === 2) return null;
  throw windowsError('OpenEventW', code);
}
function signaled(event: Handle): boolean {
  const result = kernel32().wait(event, 0);
  if (result === 0 || result === 258) return result === 0;
  throw windowsError('WaitForSingleObject');
}
function listenForStop(stop: () => void): (drained?: boolean) => void {
  const name = process.env[SERVICE];
  if (!name) return () => {};
  const api = events ??= loadEvents();
  const request = check(api.create(null, 1, 0, eventName(name, 'stop')), 'CreateEventW');
  let drained: Handle;
  try { drained = check(api.create(null, 1, 0, eventName(name, 'drained')), 'CreateEventW'); }
  catch (error) { kernel32().close(request); throw error; }
  let requested = false;
  const timer = setInterval(() => {
    if (!signaled(request)) return;
    requested = true;
    clearInterval(timer);
    stop();
  }, 50).unref();
  return (finished = false) => {
    clearInterval(timer);
    try { if (requested && finished) check(api.set(drained), 'SetEvent'); }
    finally { kernel32().close(drained); kernel32().close(request); }
  };
}

export const windowsService: HostAdapter['service'] = {
  manager: 'Task Scheduler',
  guidance(name) {
    const task = windowsCommands.quote(taskName(name));
    return { inspect: `schtasks /Query /TN ${task} /XML`, start: `schtasks /Run /TN ${task}`,
      remove: `alpacawork stop\nschtasks /Delete /TN ${task} /F` };
  },
  onStop: listenForStop,
  observe(definition): ServiceObservation {
    const task = readTask(definition.name);
    if (task.state !== 'present') return { state: task.state, running: false, registrationStarts: false };
    return { state: task.enabled && matches(definition, task.xml) ? 'matching' : 'conflict',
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
      writeFileSync(path, taskXml(definition), { flag: 'wx' });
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
    return state.state === 'matching' && !state.running && schtasks('Delete', definition.name, '/F').status === 0;
  },
  start(definition) {
    const state = this.observe(definition);
    return state.state === 'matching' && (state.running || schtasks('Run', definition.name).status === 0);
  },
  stop(service) {
    const name = typeof service === 'string' ? service : service.name;
    if (typeof service !== 'string') {
      const state = this.observe(service);
      if (state.state === 'absent') return true;
      if (state.state !== 'matching') return false;
      if (!state.running) return true;
    }
    const deadline = performance.now() + 15_000;
    let request: Handle | null = null, drained: Handle | null = null;
    try {
      while (performance.now() < deadline) {
        const task = readTask(name);
        if (task.state === 'absent' || (task.state === 'present' && !task.running)) return true;
        if (task.state === 'unavailable') return false;
        request ??= openEvent(name, 'stop', 2);
        drained ??= openEvent(name, 'drained', 0x100000);
        if (request !== null && drained !== null) {
          check((events ??= loadEvents()).set(request), 'SetEvent');
          // End only after serve has closed and confirmed the completion of its writes.
          if (signaled(drained) && schtasks('End', name).status !== 0) return false;
        }
        pause(100);
      }
      return false;
    } finally {
      if (drained !== null) kernel32().close(drained);
      if (request !== null) kernel32().close(request);
    }
  },
  restart(service) {
    return this.stop(service) && (typeof service === 'string'
      ? schtasks('Run', service).status === 0 : this.start(service));
  },
  restarts: () => 0,
};
