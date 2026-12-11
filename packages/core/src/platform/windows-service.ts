/**
 * Windows user-level persistent service via Task Scheduler (`schtasks /Create /XML`, `/Query /XML`,
 * `/Run`, `/End`, `/Delete`).
 *
 * Design highlights:
 * - Task names include the user's SID so multiple users on one machine never collide.
 * - Service state is the pair: Task Scheduler task + canonical JSON definition file read by a fixed launcher.
 * - Task runs via `conhost.exe --headless <node> <launcher> <definition.json>` so no console window flashes
 *   while Task Scheduler directly tracks the live process lifecycle (State, `/End`, `RestartOnFailure`).
 * - Graceful stop signals the shared Win32 Named Event (`ALPACAWORK_STOP_EVENT`) before falling back to `/End`.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, win32 } from 'node:path';
import { hasCode } from '../errors.js';
import type { HostAdapter } from './types.js';
import { definitionText, validateService, type ServiceCommand, type ServiceDefinition } from './service-definition.js';
import { quoteForWindowsDisplay, WINDOWS_HIDDEN_SPAWN_OPTIONS, winEnvGet } from './windows-commands.js';
import { currentUserAccount, currentUserSid, signalNamedEventWin32 } from './windows-native.js';
import { normalizeWindowsPathPure } from './windows-paths.js';
import { WIN_SERVICE_PID_ENV, WIN_STOP_EVENT_ENV } from './windows-process.js';

const sleepBuf = new Int32Array(new SharedArrayBuffer(4));

const xmlEscape = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const xmlUnescape = (value: string) =>
  value.replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');

/** Scope logical service name with user SID so two users on one Windows machine cannot collide in Task Scheduler. */
export function windowsScopedTaskName(name: string, sid: string): string {
  const safeSid = sid.replace(/[^A-Za-z0-9-]/g, '_');
  return name.endsWith(`-${safeSid}`) ? name : `${name}-${safeSid}`;
}

export function windowsServicePaths(
  name: string,
  env: Readonly<Record<string, string | undefined>>,
): { dir: string; definitionFile: string; launcher: string; xml: string; stopMarker: string } {
  const userProfile = winEnvGet(env, 'USERPROFILE') || winEnvGet(env, 'HOME') || homedir();
  const xdgConfig = winEnvGet(env, 'XDG_CONFIG_HOME');
  const configRoot = xdgConfig || win32.join(userProfile, '.config');
  const dir = normalizeWindowsPathPure(win32.join(configRoot, 'alpacawork', 'services'));
  return {
    dir,
    definitionFile: win32.join(dir, `${name}.definition.json`),
    launcher: win32.join(dir, `${name}.launcher.mjs`),
    xml: win32.join(dir, `${name}.xml`),
    stopMarker: win32.join(dir, `${name}.stop-requested`),
  };
}

export function windowsServiceChannelNames(taskName: string, definitionFile: string): { stopEvent: string } {
  const hash = createHash('sha256').update(`${taskName}\0${definitionFile.toLowerCase()}`).digest('hex').slice(0, 16);
  return {
    stopEvent: `Local\\alpacawork-stop-svc-${hash}`,
  };
}

export type WindowsServiceDefinitionFile = {
  executable: string;
  args: string[];
  workingDirectory: string;
  environment: Record<string, string>;
  stopEvent: string;
  stopMarker: string;
};

export function windowsDefinitionFileContent(
  definition: ServiceDefinition,
  channels: { stopEvent: string; stopMarker: string },
): string {
  validateService(definition, 'windows');
  const sortedEnv = Object.fromEntries(Object.entries(definition.environment).sort(([a], [b]) => a.localeCompare(b)));
  const data: WindowsServiceDefinitionFile = {
    executable: definition.executable,
    args: [...definition.args],
    workingDirectory: definition.workingDirectory,
    environment: sortedEnv,
    stopEvent: channels.stopEvent,
    stopMarker: channels.stopMarker,
  };
  return JSON.stringify(data, null, 2) + '\n';
}

/**
 * Fixed launcher script executed by Task Scheduler (`conhost.exe --headless <node> <launcher> <definition.json>`).
 * Stays alive for the lifetime of the child so Task Scheduler tracks running state and `/End`,
 * and restarts the child with bounded exponential backoff on non-zero exits (Task Scheduler's
 * RestartOnFailure does not fire on normal non-zero exits), while never restarting after a requested stop.
 */
export function windowsLauncherScript(): string {
  return [
    '// Managed by alpacawork Windows service adapter. Do not edit manually.',
    "import { spawn } from 'node:child_process';",
    "import { existsSync, readFileSync, unlinkSync } from 'node:fs';",
    'const defPath = process.argv[2];',
    "if (!defPath) { console.error('Missing service definition path'); process.exit(2); }",
    "const config = JSON.parse(readFileSync(defPath, 'utf8'));",
    'const stopMarker = config.stopMarker || null;',
    'const clearStopMarker = () => { if (!stopMarker) return; try { unlinkSync(stopMarker); } catch {} };',
    'const isStopRequested = () => Boolean(stopMarker && existsSync(stopMarker));',
    'clearStopMarker();',
    'const env = { ...process.env };',
    'for (const [k, v] of Object.entries(config.environment ?? {})) {',
    '  for (const existing of Object.keys(env)) { if (existing.toLowerCase() === k.toLowerCase()) delete env[existing]; }',
    '  env[k] = v;',
    '}',
    `if (config.stopEvent) env[${JSON.stringify(WIN_STOP_EVENT_ENV)}] = config.stopEvent;`,
    `env[${JSON.stringify(WIN_SERVICE_PID_ENV)}] = String(process.pid);`,
    'const MAX_CONSECUTIVE_RESTARTS = 5;',
    'const STABLE_RUN_MS = 60_000;',
    'const BASE_BACKOFF_MS = 1_000;',
    'const MAX_BACKOFF_MS = 30_000;',
    'let consecutiveFailures = 0;',
    'const runOnce = () => new Promise(resolve => {',
    '  const startedAt = Date.now();',
    '  const child = spawn(config.executable, config.args ?? [], {',
    '    cwd: config.workingDirectory,',
    '    env,',
    "    stdio: 'inherit',",
    '    shell: false,',
    '    detached: false,',
    '    windowsHide: true,',
    '  });',
    "  child.on('error', err => { console.error(err); resolve({ code: 1, signal: null, elapsed: Date.now() - startedAt }); });",
    "  child.on('exit', (code, signal) => { resolve({ code, signal, elapsed: Date.now() - startedAt }); });",
    '});',
    'const sleepCheckingStop = async ms => {',
    '  const deadline = Date.now() + ms;',
    '  while (Date.now() < deadline) {',
    '    if (isStopRequested()) return true;',
    '    await new Promise(r => setTimeout(r, Math.min(100, deadline - Date.now())));',
    '  }',
    '  return isStopRequested();',
    '};',
    'for (;;) {',
    '  const { code, signal, elapsed } = await runOnce();',
    '  if (code === 0 || isStopRequested()) {',
    '    clearStopMarker();',
    '    process.exit(0);',
    '  }',
    '  if (elapsed >= STABLE_RUN_MS) consecutiveFailures = 0;',
    '  consecutiveFailures += 1;',
    '  if (consecutiveFailures > MAX_CONSECUTIVE_RESTARTS) {',
    "    process.exit(typeof code === 'number' && code !== 0 ? code : signal ? 1 : 1);",
    '  }',
    '  const waitMs = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * (2 ** (consecutiveFailures - 1)));',
    '  if (await sleepCheckingStop(waitMs)) {',
    '    clearStopMarker();',
    '    process.exit(0);',
    '  }',
    '}',
    '',
  ].join('\n');
}

export function windowsConhostPath(env: Readonly<Record<string, string | undefined>>): string {
  const systemRoot = winEnvGet(env, 'SystemRoot') || 'C:\\Windows';
  return normalizeWindowsPathPure(win32.join(systemRoot, 'System32', 'conhost.exe'));
}

export function windowsTaskExecSpec(
  definition: ServiceDefinition,
  launcherPath: string,
  definitionFile: string,
  nodeExecutable: string,
): { command: string; args: string } {
  const conhost = windowsConhostPath(definition.environment);
  return {
    command: conhost,
    args: `--headless "${nodeExecutable}" "${launcherPath}" "${definitionFile}"`,
  };
}

/** Task Scheduler 1.2 XML for a standard-user interactive logon task. */
export function windowsTaskXml(
  definition: ServiceDefinition,
  userId: string,
  launcherPath: string,
  definitionFile: string,
  nodeExecutable: string = definition.executable,
): string {
  validateService(definition, 'windows');
  const exec = windowsTaskExecSpec(definition, launcherPath, definitionFile, nodeExecutable);
  return (
    '<?xml version="1.0" encoding="UTF-16"?>\r\n' +
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">\r\n' +
    '  <RegistrationInfo>\r\n' +
    '    <Description>alpacawork</Description>\r\n' +
    '  </RegistrationInfo>\r\n' +
    '  <Triggers>\r\n' +
    '    <LogonTrigger>\r\n' +
    '      <Enabled>true</Enabled>\r\n' +
    `      <UserId>${xmlEscape(userId)}</UserId>\r\n` +
    '    </LogonTrigger>\r\n' +
    '  </Triggers>\r\n' +
    '  <Principals>\r\n' +
    '    <Principal id="Author">\r\n' +
    `      <UserId>${xmlEscape(userId)}</UserId>\r\n` +
    '      <LogonType>InteractiveToken</LogonType>\r\n' +
    '      <RunLevel>LeastPrivilege</RunLevel>\r\n' +
    '    </Principal>\r\n' +
    '  </Principals>\r\n' +
    '  <Settings>\r\n' +
    '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>\r\n' +
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>\r\n' +
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>\r\n' +
    '    <AllowHardTerminate>true</AllowHardTerminate>\r\n' +
    '    <StartWhenAvailable>true</StartWhenAvailable>\r\n' +
    '    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>\r\n' +
    '    <AllowStartOnDemand>true</AllowStartOnDemand>\r\n' +
    '    <Enabled>true</Enabled>\r\n' +
    '    <Hidden>true</Hidden>\r\n' +
    '    <RunOnlyIfIdle>false</RunOnlyIfIdle>\r\n' +
    '    <WakeToRun>false</WakeToRun>\r\n' +
    '    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>\r\n' +
    '    <Priority>7</Priority>\r\n' +
    '    <RestartOnFailure>\r\n' +
    '      <Interval>PT1M</Interval>\r\n' +
    '      <Count>999</Count>\r\n' +
    '    </RestartOnFailure>\r\n' +
    '  </Settings>\r\n' +
    '  <Actions Context="Author">\r\n' +
    '    <Exec>\r\n' +
    `      <Command>${xmlEscape(exec.command)}</Command>\r\n` +
    `      <Arguments>${xmlEscape(exec.args)}</Arguments>\r\n` +
    `      <WorkingDirectory>${xmlEscape(definition.workingDirectory)}</WorkingDirectory>\r\n` +
    '    </Exec>\r\n' +
    '  </Actions>\r\n' +
    '</Task>\r\n'
  );
}

export type ParsedTaskXml = {
  command: string | null;
  args: string | null;
  workingDirectory: string | null;
  logonUserId: string | null;
  principalUserId: string | null;
  logonType: string | null;
  runLevel: string | null;
  multipleInstances: string | null;
  executionTimeLimit: string | null;
  disallowBatteries: string | null;
  stopBatteries: string | null;
};

function xmlTag(xml: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(xml);
  return match ? xmlUnescape(match[1]!.trim()) : null;
}

export function parseTaskXml(xml: string): ParsedTaskXml {
  const triggerBlock = /<LogonTrigger[^>]*>([\s\S]*?)<\/LogonTrigger>/i.exec(xml)?.[1] ?? '';
  const principalBlock = /<Principal[^>]*>([\s\S]*?)<\/Principal>/i.exec(xml)?.[1] ?? '';
  const execBlock = /<Exec[^>]*>([\s\S]*?)<\/Exec>/i.exec(xml)?.[1] ?? '';
  return {
    command: xmlTag(execBlock, 'Command'),
    args: xmlTag(execBlock, 'Arguments'),
    workingDirectory: xmlTag(execBlock, 'WorkingDirectory'),
    logonUserId: xmlTag(triggerBlock, 'UserId'),
    principalUserId: xmlTag(principalBlock, 'UserId'),
    logonType: xmlTag(principalBlock, 'LogonType'),
    runLevel: xmlTag(principalBlock, 'RunLevel'),
    multipleInstances: xmlTag(xml, 'MultipleInstancesPolicy'),
    executionTimeLimit: xmlTag(xml, 'ExecutionTimeLimit'),
    disallowBatteries: xmlTag(xml, 'DisallowStartIfOnBatteries'),
    stopBatteries: xmlTag(xml, 'StopIfGoingOnBatteries'),
  };
}

function unquoteXmlPath(value: string): string {
  return value.length >= 2 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
}

function sameUserId(actual: string | null, expectedIds: readonly string[]): boolean {
  if (!actual) return false;
  const lower = actual.toLowerCase();
  return expectedIds.some(id => id.toLowerCase() === lower);
}

function xmlMatchesDefinition(
  queriedXml: string,
  definition: ServiceDefinition,
  launcherPath: string,
  definitionFile: string,
  nodeExecutable: string,
  expectedUserIds: readonly string[],
): boolean {
  const parsed = parseTaskXml(queriedXml);
  const expectedExec = windowsTaskExecSpec(definition, launcherPath, definitionFile, nodeExecutable);
  // Task Scheduler omits XML elements whose values equal the schema default (`LeastPrivilege`, `IgnoreNew`).
  const runLevel = parsed.runLevel ?? 'LeastPrivilege';
  const multipleInstances = parsed.multipleInstances ?? 'IgnoreNew';
  return (
    parsed.command !== null &&
    normalizeWindowsPathPure(unquoteXmlPath(parsed.command)).toLowerCase() === normalizeWindowsPathPure(expectedExec.command).toLowerCase() &&
    parsed.args !== null &&
    parsed.args.toLowerCase() === expectedExec.args.toLowerCase() &&
    parsed.workingDirectory !== null &&
    normalizeWindowsPathPure(unquoteXmlPath(parsed.workingDirectory)).toLowerCase() === normalizeWindowsPathPure(definition.workingDirectory).toLowerCase() &&
    sameUserId(parsed.logonUserId, expectedUserIds) &&
    sameUserId(parsed.principalUserId, expectedUserIds) &&
    parsed.logonType?.toLowerCase() === 'interactivetoken' &&
    runLevel.toLowerCase() === 'leastprivilege' &&
    multipleInstances.toLowerCase() === 'ignorenew' &&
    parsed.executionTimeLimit?.toUpperCase() === 'PT0S' &&
    parsed.disallowBatteries?.toLowerCase() === 'false' &&
    parsed.stopBatteries?.toLowerCase() === 'false'
  );
}

export type WindowsServiceOptions = {
  command?: ServiceCommand;
  userIds?: () => { sid: string; primary: string; accepted: string[] };
  signalStopEvent?: (eventName: string) => boolean;
  nodeExecutable?: (definition: ServiceDefinition) => string;
  resolvePaths?: typeof windowsServicePaths;
};

const defaultCommand: ServiceCommand = (file, args) =>
  spawnSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...WINDOWS_HIDDEN_SPAWN_OPTIONS });

const defaultUserIds = () => {
  const sid = currentUserSid();
  const account = currentUserAccount();
  const shortName = account.includes('\\') ? account.slice(account.lastIndexOf('\\') + 1) : account;
  return { sid, primary: account, accepted: [...new Set([account, sid, shortName])] };
};

const defaultNodeExecutable = (definition: ServiceDefinition): string =>
  definition.executable.toLowerCase().endsWith('node.exe') ? definition.executable : process.execPath;

export function createWindowsService(options: WindowsServiceOptions = {}): HostAdapter['service'] {
  const command = options.command ?? defaultCommand;
  const getUserIds = options.userIds ?? defaultUserIds;
  const sendStopEvent = options.signalStopEvent ?? signalNamedEventWin32;
  const getNodeExecutable = options.nodeExecutable ?? defaultNodeExecutable;
  const getPaths = options.resolvePaths ?? windowsServicePaths;

  const schtasks = (...args: string[]) => command('schtasks.exe', args);

  const taskNameFor = (name: string): string => windowsScopedTaskName(name, getUserIds().sid);

  const isMissingTask = (out: ReturnType<ServiceCommand>): boolean => {
    if (out.status === 0) return false;
    const msg = `${out.stderr ?? ''}\n${out.stdout ?? ''}`;
    return /cannot find the file specified|cannot find the path|does not exist|指定されたファイルが見つかりません|見つかりません/i.test(msg);
  };

  const isManagerUnavailable = (out: ReturnType<ServiceCommand>): boolean => {
    if (out.status === 0) return false;
    const msg = `${out.stderr ?? ''}\n${out.stdout ?? ''}`;
    return /service cannot be started|not running|RPC server is unavailable|RPC サーバーを利用できません|タスク スケジューラ サービスは実行されていません/i.test(msg);
  };

  /** Locale-independent check of whether the task is currently running (MSFT_ScheduledTask.State === 4). */
  const isTaskRunning = (taskName: string): boolean => {
    const out = command('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      `$t = Get-ScheduledTask -TaskName '${taskName.replace(/'/g, "''")}' -ErrorAction SilentlyContinue; if ($t) { [int]$t.State }`,
    ]);
    if (out.status === 0) {
      const code = Number(out.stdout.trim());
      if (Number.isInteger(code)) return code === 4;
    }
    return false;
  };

  const buildArtifacts = (definition: ServiceDefinition) => {
    validateService(definition, 'windows');
    const ids = getUserIds();
    const taskName = windowsScopedTaskName(definition.name, ids.sid);
    const paths = getPaths(definition.name, definition.environment);
    const channels = { ...windowsServiceChannelNames(taskName, paths.definitionFile), stopMarker: paths.stopMarker };
    const definitionContent = windowsDefinitionFileContent(definition, channels);
    const launcherText = windowsLauncherScript();
    const nodeExe = getNodeExecutable(definition);
    const xmlText = windowsTaskXml(definition, ids.primary, paths.launcher, paths.definitionFile, nodeExe);
    return { taskName, paths, channels, definitionContent, launcherText, nodeExe, xmlText, ids };
  };

  const observe: HostAdapter['service']['observe'] = definition => {
    const { taskName, paths, definitionContent, launcherText, nodeExe, ids } = buildArtifacts(definition);
    const queried = schtasks('/Query', '/TN', taskName, '/XML');
    const localDef = definitionText(paths.definitionFile);
    const localLauncher = definitionText(paths.launcher);

    if (queried.status !== 0) {
      if (isManagerUnavailable(queried)) {
        return { state: 'unavailable', running: false, registrationStarts: false };
      }
      if (isMissingTask(queried)) {
        const anyLocal = localDef !== null || localLauncher !== null;
        return { state: anyLocal ? 'conflict' : 'absent', running: false, registrationStarts: false };
      }
      return { state: 'unavailable', running: false, registrationStarts: false };
    }

    const matches =
      localDef === definitionContent &&
      localLauncher === launcherText &&
      xmlMatchesDefinition(queried.stdout, definition, paths.launcher, paths.definitionFile, nodeExe, ids.accepted);
    const running = isTaskRunning(taskName);
    return { state: matches ? 'matching' : 'conflict', running, registrationStarts: false };
  };

  const stop: HostAdapter['service']['stop'] = service => {
    const logicalName = typeof service === 'string' ? service : service.name;
    const taskName = taskNameFor(logicalName);
    let paths: ReturnType<typeof windowsServicePaths>;
    if (typeof service !== 'string') {
      const state = observe(service);
      if (state.state === 'absent') return true;
      if (state.state !== 'matching') return false;
      paths = getPaths(service.name, service.environment);
    } else {
      paths = getPaths(logicalName, process.env);
    }
    const { definitionFile } = paths;

    // Attempt graceful shutdown via the shared Win32 Named Event before falling back to `/End`.
    let stopEvent = windowsServiceChannelNames(taskName, definitionFile).stopEvent;
    let stopMarker = paths.stopMarker;
    if (existsSync(definitionFile)) {
      try {
        const parsed = JSON.parse(readFileSync(definitionFile, 'utf8')) as Partial<WindowsServiceDefinitionFile>;
        if (parsed.stopEvent) stopEvent = parsed.stopEvent;
        if (parsed.stopMarker) stopMarker = parsed.stopMarker;
      } catch { /* Fall back to computed channel names. */ }
    }
    const clearMarker = () => {
      try { unlinkSync(stopMarker); } catch { /* Best-effort cleanup. */ }
    };
    try {
      mkdirSync(dirname(stopMarker), { recursive: true });
      writeFileSync(stopMarker, 'stop\n', 'utf8');
    } catch { /* Proceed to event / /End even if marker cannot be written. */ }
    try {
      if (sendStopEvent(stopEvent)) {
        for (let i = 0; i < 60; i++) {
          if (!isTaskRunning(taskName)) { clearMarker(); return true; }
          Atomics.wait(sleepBuf, 0, 0, 100);
        }
      }
    } catch { /* Fall through to Task Scheduler /End. */ }

    if (!isTaskRunning(taskName)) { clearMarker(); return true; }
    const ended = schtasks('/End', '/TN', taskName);
    if (ended.status !== 0 && !isMissingTask(ended)) return false;
    for (let i = 0; i < 100; i++) {
      if (!isTaskRunning(taskName)) { clearMarker(); return true; }
      Atomics.wait(sleepBuf, 0, 0, 100);
    }
    return false;
  };

  return {
    managerName: 'Windows Task Scheduler',
    unavailableAdvice: 'Windows Task Scheduler is unavailable. Ensure the Task Scheduler service is running in your Windows user session, then run setup again.',
    conflictAdvice: name => {
      const tn = taskNameFor(name);
      return `Windows Task Scheduler task "${tn}" conflicts with this installation. Inspect the existing task with: schtasks /Query /TN ${quoteForWindowsDisplay(tn)} /XML`;
    },
    removalCommands(name, env) {
      const tn = taskNameFor(name);
      const paths = getPaths(name, env);
      return [
        `schtasks /End /TN ${quoteForWindowsDisplay(tn)}`,
        `schtasks /Delete /TN ${quoteForWindowsDisplay(tn)} /F`,
        `del /f ${quoteForWindowsDisplay(paths.definitionFile)}`,
        `del /f ${quoteForWindowsDisplay(paths.launcher)}`,
      ].join('\n');
    },
    observe,
    register(definition) {
      const state = observe(definition);
      if (!['absent', 'matching'].includes(state.state)) return false;
      const { taskName, paths, definitionContent, launcherText, xmlText } = buildArtifacts(definition);
      mkdirSync(dirname(paths.definitionFile), { recursive: true });
      if (state.state === 'absent') {
        writeFileSync(paths.definitionFile, definitionContent, 'utf8');
        writeFileSync(paths.launcher, launcherText, 'utf8');
        // Task Scheduler expects UTF-16LE with BOM for /XML files.
        const tempXml = `${paths.xml}.${randomBytes(4).toString('hex')}.tmp`;
        writeFileSync(tempXml, '\ufeff' + xmlText, 'utf16le');
        try {
          const created = schtasks('/Create', '/TN', taskName, '/XML', tempXml, '/F');
          if (created.status !== 0) {
            try { unlinkSync(paths.definitionFile); } catch { /* Best-effort rollback. */ }
            try { unlinkSync(paths.launcher); } catch { /* Best-effort rollback. */ }
            return false;
          }
        } finally {
          try { unlinkSync(tempXml); } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
        }
      }
      return true;
    },
    unregister(definition) {
      const state = observe(definition);
      if (state.state !== 'matching' || state.running) return false;
      const { taskName, paths, definitionContent, launcherText } = buildArtifacts(definition);
      const deleted = schtasks('/Delete', '/TN', taskName, '/F');
      if (deleted.status !== 0 && !isMissingTask(deleted)) return false;
      if (definitionText(paths.definitionFile) !== definitionContent || definitionText(paths.launcher) !== launcherText) {
        throw new Error('Service definition changed; retained');
      }
      try { unlinkSync(paths.definitionFile); } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
      try { unlinkSync(paths.launcher); } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
      try { unlinkSync(paths.stopMarker); } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
      return true;
    },
    known(name) {
      return schtasks('/Query', '/TN', taskNameFor(name), '/XML').status === 0;
    },
    stop,
    start(definition) {
      if (observe(definition).state !== 'matching') return false;
      try { unlinkSync(getPaths(definition.name, definition.environment).stopMarker); } catch { /* Best-effort. */ }
      return schtasks('/Run', '/TN', taskNameFor(definition.name)).status === 0;
    },
    restart(service) {
      if (typeof service !== 'string' && observe(service).state !== 'matching') return false;
      if (!stop(service)) return false;
      const logicalName = typeof service === 'string' ? service : service.name;
      const marker = typeof service === 'string'
        ? getPaths(logicalName, process.env).stopMarker
        : getPaths(service.name, service.environment).stopMarker;
      try { unlinkSync(marker); } catch { /* Best-effort. */ }
      return schtasks('/Run', '/TN', taskNameFor(logicalName)).status === 0;
    },
    // Task Scheduler does not expose a direct restart count for RestartOnFailure; contract returns 0.
    restarts: () => 0,
  };
}

export const windowsService = createWindowsService();
