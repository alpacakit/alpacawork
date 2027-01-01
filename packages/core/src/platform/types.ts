import type { ServiceDefinition, ServiceObservation } from './service-definition.js';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import type { HostTarget } from './targets.js';

export type Environment = Readonly<NodeJS.ProcessEnv>;
export type CommandPlan = { command: string; args: string[]; env: NodeJS.ProcessEnv; windowsVerbatimArguments?: boolean; windowsHide?: boolean };
export type FilePolicy = { directory?: boolean; private?: boolean };
export type PrivateFileStatus = 'ok' | 'owner' | 'permissions' | 'not_regular_file';
export type WorkspaceLocationIssue = 'unc' | 'synced_folder' | 'unsupported_filesystem';
export type InstallationIssue = 'root' | 'sudo';
export type ProcessGroup = { pid: number; started: string | null; scope?: string | null };
export type SpawnedGroup = { child: ChildProcess; group: ProcessGroup | null };
export type GroupEntry = { unit?: string; withinParent?: boolean } &
  ({ kind: 'external'; bootstrap: string } | { kind: 'owned'; nodeEntry?: string });
export type StopRequest = 'requested' | 'unavailable' | 'gone';
export type HostProcess = { pid: number; parent: number; command: string; unreadable?: true };

/** One live process incarnation; age is measured by the host, never by wall-clock subtraction in the manager. */
export type RunProcess = { pid: number; parent: number; session: number; started: string; ageMs: number };

/**
 * A process to run, as `execFile` takes it, and whether how it ended was the person closing it without choosing (these
 * commands also end with status 1 when they cannot show the window at all).
 */
export type FolderDialog = { command: string; args: string[]; cancelled(status: number | null, stderr: string): boolean };

export type HostAdapter = {
  target: HostTarget;
  telemetry: { os: 'linux' | 'darwin'; arch: 'x64' | 'arm64' } | null;
  user: {
    home(env?: Environment): string;
    homeEnvironment(home: string): Record<string, string>;
    owner(): string;
    underSudo(env: Environment): boolean;
    installationIssue(env: Environment): InstallationIssue | null;
    owns(path: string, policy?: FilePolicy): boolean;
    /** Create a private directory if missing. Existing entries are left for the caller to validate. */
    createPrivateDirectory(path: string): void;
    /** Restrict an existing regular file or directory to the current user (owner-only mode/DACL). */
    restrictPrivate(path: string, policy?: Pick<FilePolicy, 'directory'>): void;
    /** Verify an already-open descriptor is a regular file owned by and accessible only to this user. */
    inspectPrivateFile(fd: number): PrivateFileStatus;
    isSandboxed(): boolean;
  };
  paths: {
    isAbsolute(path: string): boolean;
    acceptsWorkspacePathSyntax(value: string): boolean;
    normalize(path: string): string;
    same(a: string, b: string): boolean;
    contains(directory: string, path: string): boolean;
    validName(name: string): boolean;
    safeName(name: string): string;
    compareNames(a: string, b: string): number;
    sameName(a: string, b: string): boolean;
    /** True when `sameName` treats letter-case differences as the same name. */
    readonly caseInsensitiveNames: boolean;
    /** True when `value` is a normalized, non-root absolute path in this host's syntax (no NUL; no backslash on POSIX). */
    isValidAbsolute(value: string): boolean;
    /** Reason a path cannot host an alpacawork workspace on this OS, or null when supported. */
    workspaceLocationIssue(path: string, env?: Environment): WorkspaceLocationIssue | null;
    /** Paths to system-managed agent configuration files and directories. */
    managedAgentConfigPaths(kind: 'claude' | 'codex' | 'grok' | 'opencode', env?: Environment): string[];
    /** What this OS and the updater keep for the desktop app outside alpacawork's own folder. */
    desktopAppFiles(env: Environment): string[];
  };
  files: {
    tryLock(fd: number): boolean;
    trySharedLock(fd: number): boolean;
    unlock(fd: number): void;
    syncFile(fd: number): void;
    /** Flush a regular file by path (handles Windows' requirement for write access on FlushFileBuffers). */
    syncFilePath(path: string): void;
    syncDirectory(path: string): void;
    replace(source: string, destination: string): void;
    /** Atomically create or replace a file restricted to the current user and flush both file and parent directory. */
    writePrivate(path: string, data: string | Uint8Array): void;
    /** Publish a completed file without replacing an existing destination. */
    publish(source: string, destination: string): void;
    /** Reject a link or reparse point in the final component. The caller owns the parent path. */
    openNoFollow(path: string, flags: number, mode?: number): number;
    /** Open an existing file read-only without blocking on a named pipe or special file. */
    openReadOnly(path: string): number;
    /** Link a single file when the host allows unprivileged file links; returns false otherwise. */
    linkFile(target: string, path: string): boolean;
    linkDirectory(target: string, path: string): void;
    /** Remove a directory link (symlink on POSIX, junction on Windows) without touching its target. */
    unlinkDirectoryLink(path: string): void;
    /**
     * Once process `pid` has ended, remove `paths` and then `folder` if nothing is left in it. For what a process cannot
     * remove while it runs: its own program, and the files it holds open. Nothing is removed while the process stays.
     */
    removeAfterExit(pid: number, paths: readonly string[], folder: string): void;
    /** Real path of an open file descriptor, or null when it cannot be verified. */
    realPathOfFd(fd: number, fallbackPath: string): string | null;
    releasePointer: {
      read(path: string): string | null;
      write(path: string, release: string): void;
    };
  };
  commands: {
    readonly supportsRepositoryBuild: boolean;
    path(env: Environment): string;
    /**
     * The PATH a terminal opened now would have, for a process that started before it changed. Rejects when it cannot be
     * read in time. `running` is told the shell asked, which leads its own process group, and null once it has ended.
     */
    terminalPath(env: Environment, timeoutMs: number, running?: (shell: number | null) => void): Promise<string>;
    runPath(path: string, node: string, releaseBin?: string): string;
    readonly pathDelimiter: string;
    defaultPath(): string;
    npmCli(nodeExecutable: string): string;
    npmConfig(env: Environment, nodeExecutable: string, home: string): { userConfig: string; globalConfig: string };
    executablePaths(command: string, env: Environment, cwd?: string): string[];
    find(command: string, env: Environment, cwd?: string): string[];
    plan(executable: string, args: readonly string[], env?: Environment, cwd?: string): CommandPlan;
    npmGlobalModules(prefix: string): string;
    npmDirectory(prefix: string): string;
    browser(url: string, env: Environment): CommandPlan | null;
    environmentKey(name: string): string;
    childEnvironment(env: Environment, inherited?: Environment): NodeJS.ProcessEnv;
    quote(value: string): string;
    containsPath(commandLine: string, path: string): boolean;
  };
  /** Native decode only; the caller owns format and container validation. */
  decodeImage(absolute: string): boolean;
  /**
   * The command that shows this OS's own window for choosing a folder, opened at `start` and titled `title`: it prints
   * the chosen folder's path and exits 0. Null when `env` has no desktop to show it on or the host has no such command.
   */
  folderDialog(start: string, title: string, env: Readonly<Record<string, string | undefined>>): FolderDialog | null;
  run: {
    readonly supportsCommandTimeout: boolean;
    /** Start an owned group. External commands use a host bootstrap when one is required. */
    spawnGroup(command: string, args: readonly string[], options: SpawnOptions, entry: GroupEntry): SpawnedGroup;
    /** Run the bootstrap entry that joins its group before spawning the external command. POSIX spawns directly. */
    runExternalCommand(): void;
    groupAlive(group: ProcessGroup): boolean;
    requestStop(group: ProcessGroup): StopRequest;
    forceStop(group: ProcessGroup): boolean;
    /** Join an owned group before running any code that can create children. */
    enterGroup(stop?: () => void): ProcessGroup;
    /** Start a manager and confirm the child owns the borrowed lock before allowing the caller to close it. */
    transferManagerLock(command: string, args: readonly string[], options: SpawnOptions, lock: number, unit: string): Promise<ChildProcess>;
    /** Establish ownership of inherited fd 3 before publishing any manager evidence. */
    receiveManagerLock(): Promise<void>;
    /** Live process IDs in the captured group, for supervision and recovery witnesses. */
    groupProcesses(group: ProcessGroup): Promise<number[]>;
    /**
     * Sweep processes that left their group but remain inside this Run's containment unit.
     * Returns `'contained'` when the host isolated the whole Run and confirmed nothing remains, or `'uncontained'` when no whole-Run scope existed beyond the process group.
     */
    cleanupManagerScope(recorded?: { scope: string; ours: (unit: string) => boolean }): Promise<'contained' | 'uncontained'>;
    /** What names this boot of the host, as an opaque value: a recorded PID means nothing on another boot. */
    bootId(): string;
    /** The unit process `pid` runs in, as an opaque value; null when it has ended or the host has none. */
    scope(pid: number): string | null;
    /** When process `pid` started, as an opaque value; null when no such process. Tells a reused PID apart. */
    started(pid: number): string | null;
    /** Signal this one process, unless its PID now names another. Every host can end it (`SIGKILL`); Windows only that. */
    signalCommand(process: RunProcess, signal: NodeJS.Signals): 'sent' | 'stale' | 'EPERM' | 'ESRCH';
    /** Scope members (except this manager), or the root and its descendants from one ps snapshot. */
    commandProcesses(root: number, scope: string | null): RunProcess[];
    /** Environment names a detached process needs from its caller to place its own children (`unit`). */
    readonly environment: readonly string[];
    /** This user's processes and their command lines: which release a process runs shows in its paths. */
    processes(): HostProcess[];
  };
  /** The user's service manager that keeps serve running (systemd user units, launchd agents). */
  service: {
    readonly manager: string;
    /** What else to do when setup finds another definition under the service's name. */
    readonly conflictAdvice?: string;
    /** Shell commands for inspecting, starting and removing this host's native registration. */
    guidance(name: string, env?: Environment, quote?: (value: string) => string): { inspect: string; start: string; remove: string; startupNote?: 'launchdLogs' };
    /** Install the cooperative stop listener, if the service manager needs one. */
    onStop(stop: () => void): (drained?: boolean) => void;
    observe(definition: ServiceDefinition): ServiceObservation;
    /** Identify the managed serve when its command line names a concrete release. */
    activeProcess?(definition: ServiceDefinition): number | null;
    /** Called only when the switch has selected its target; registration may start it. */
    register(definition: ServiceDefinition): boolean;
    /** Remove this exact definition after its process stopped; retain all application data. */
    unregister(definition: ServiceDefinition): boolean;
    /** Whether the manager holds `name` to start by itself, as `register` leaves it; false also when the manager cannot be reached. */
    known(name: string): boolean;
    /** Stop `name` and return once it has ended; false when this host cannot stop and wait. */
    stop(service: string | ServiceDefinition): boolean;
    /** Start the saved service without interrupting an already-running instance. */
    start(definition: ServiceDefinition): boolean;
    /** Start `name` again, or start it when stopped; false when the manager refused. */
    restart(service: string | ServiceDefinition): boolean;
    /** How often the manager restarted `name` after it failed; 0 where the host does not count. */
    restarts(name: string, env?: Environment): number;
  };
};
