import type { ServiceDefinition, ServiceObservation } from './service-definition.js';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import type { PlatformTarget } from './targets.js';

export type TelemetryOs = 'linux' | 'darwin' | 'wsl';

/** Result of checking that a secret/private file is a regular file owned by this user and inaccessible to others. */
export type PrivateFileStatus = 'ok' | 'absent' | 'not_regular_file' | 'owner' | 'permissions' | 'unreadable';

/** Reason a user-chosen file or folder name cannot be stored safely on this host. */
export type FileNameIssue =
  | 'empty'
  | 'control_char'
  | 'path_separator'
  | 'reserved_char'
  | 'reserved_name'
  | 'trailing_dot_or_space'
  | 'dot_segment';

/** One live process incarnation; age is measured by the host, never by wall-clock subtraction in the manager. */
export type RunProcess = { pid: number; parent: number; session: number; started: string; ageMs: number };

/**
 * A process to run, as `execFile` takes it, and whether how it ended was the person closing it without choosing (these
 * commands also end with status 1 when they cannot show the window at all).
 */
export type FolderDialog = { command: string; args: string[]; cancelled(status: number | null, stderr: string): boolean };

/** Safe direct-spawn plan for a command name or path, avoiding shell injection and CVE-2024-27980 on Windows. */
export type LaunchPlan = {
  /** Executable passed to `spawn`/`execFile` with `shell: false`. */
  executable: string;
  /** Arguments passed to `executable`. */
  args: string[];
  /** Original resolved command file (e.g. `claude.cmd` before unwrapping an npm shim to `node.exe`). */
  resolvedPath: string;
  /** True when `args` carry a verbatim Windows command string (`windowsVerbatimArguments: true`). */
  verbatimArgs?: boolean;
  /** Hide console windows on Windows (`windowsHide: true`). */
  windowsHide?: boolean;
};

/**
 * Lock ownership transfer from a launcher (scheduler) to a spawned child (Run manager) with zero unheld window
 * visible to observers (`tryLock` / `trySharedLock`).
 */
export type LockHandoff = {
  /** Inherited descriptor for `stdio[3]` when the OS transfers locks across exec (POSIX); undefined on Windows. */
  readonly inheritFd?: number;
  /** Extra environment variables passed to the child so `claimLockHandoff` can take ownership. */
  readonly env: Readonly<Record<string, string>>;
  /**
   * Finish transfer after spawning `child`. On POSIX closes the parent's fd copy; on Windows waits until `child`
   * holds the primary lock slot before releasing the parent's reservation slot.
   */
  complete(child: ChildProcess, timeoutMs?: number): Promise<void>;
  /** Release the parent's lock/reservation if spawning or handoff failed. Idempotent. */
  release(): void;
};

/** Lock handle claimed by the spawned manager inside `claimLockHandoff`. */
export type ClaimedLock = {
  readonly fd: number;
  release(): void;
};

export type ReplaceFileOptions = {
  /** Maximum attempts on transient Windows sharing violations (`EPERM`/`EBUSY`/`EACCES`). */
  maxAttempts?: number;
  /** Initial backoff delay in milliseconds. */
  initialDelayMs?: number;
};

export type HostProcess = {
  pid: number;
  command: string;
  /** True when the process belongs to this user on Windows but its command line could not be read. */
  unreadable?: boolean;
};

/** Opaque process group handle binding a group identifier to its recorded start identity. */
export type ProcessGroupHandle = {
  readonly id: string;
  readonly pid: number;
  readonly started: string | null;
};

export type HostAdapter = {
  readonly target: PlatformTarget;
  readonly arch: 'x64' | 'arm64';
  /** Telemetry OS identifier, or null when usage telemetry is not sent on this OS (Windows). */
  telemetryOs(env?: Readonly<Record<string, string | undefined>>): TelemetryOs | null;
  /** True when the current process runs inside an OS sandbox or restricted isolation boundary. */
  isSandboxed(): boolean;
  /** Native decode only; the caller owns format and container validation. */
  canDecodeImage(absolute: string): boolean;
  /**
   * The command that shows this OS's own window for choosing a folder, opened at `start` and titled `title`: it prints
   * the chosen folder's path and exits 0. Null when `env` has no desktop to show it on or the host has no such command.
   */
  folderDialog(start: string, title: string, env: Readonly<Record<string, string | undefined>>): FolderDialog | null;

  user: {
    /** Authoritative home directory (POSIX: `env.HOME || os.homedir()`; Windows: `USERPROFILE` / `os.homedir()`, ignoring `HOME`). */
    home(env?: Readonly<Record<string, string | undefined>>): string;
    /** Stable principal identifier for the current OS user (POSIX: numeric uid string; Windows: user SID string). */
    owner(): string;
    /** True when running as a privileged account (POSIX root; Windows elevated Administrator). */
    isPrivileged(): boolean;
    /** Verify `path` is a non-symlink regular file owned by this user and inaccessible to other non-admin users. */
    checkPrivateFile(path: string): PrivateFileStatus;
    /** Restrict an existing private file to this user only (POSIX `0o600`; Windows owner+SYSTEM DACL). */
    restrictPrivateFile(path: string): void;
  };

  paths: {
    readonly sep: '/' | '\\';
    readonly caseSensitive: boolean;
    /** True when `value` is a host-native absolute path (POSIX `/...`; Windows drive absolute `C:\...`, rejecting UNC). */
    isAbsolute(value: string): boolean;
    /** True when `value` is a filesystem root (POSIX `/`; Windows `C:\`). */
    isRoot(value: string): boolean;
    /**
     * Normalize an absolute or relative path to canonical host form. On Windows: `\` separators, uppercase drive
     * letter, no trailing `\` except root, and when `real: true` resolves actual filesystem casing of the deepest
     * existing ancestor.
     */
    normalize(value: string, options?: { real?: boolean }): string;
    /** Whether two paths refer to the same location under this OS's separator and case rules. */
    same(a: string, b: string): boolean;
    /** Whether `child` is equal to or inside `parent` under this OS's path rules. */
    contains(parent: string, child: string): boolean;
    /** Check whether a single filename segment is legal on this host (Windows checks reserved names, trailing dot/space, etc.). */
    validateFileName(name: string): FileNameIssue | null;
    /** Canonical collision key for comparing sibling filenames on this host (lowercase on Windows). */
    fileNameKey(name: string): string;
  };

  files: {
    /** Non-blocking exclusive lock on an open descriptor; false when held by another process. */
    tryLock(fd: number): boolean;
    /** Non-blocking shared lock on an open descriptor; false when an exclusive holder exists. */
    trySharedLock(fd: number): boolean;
    /** Release the lock held on an open descriptor. */
    unlock(fd: number): void;
    /** Acquire `lockPath` for handoff to a spawned child with zero unobserved gap; null when already held. */
    prepareLockHandoff(lockPath: string): LockHandoff | null;
    /** Claim the lock prepared by `prepareLockHandoff` inside the spawned child process. */
    claimLockHandoff(env?: Readonly<Record<string, string | undefined>>): Promise<ClaimedLock>;
    /** Flush a regular file's data to storage by path. */
    syncFile(path: string): void;
    /** Flush directory metadata after create/rename/unlink (POSIX `O_DIRECTORY` fsync; Windows explicit no-op). */
    syncDirectory(directory: string): void;
    /** Replace `to` with `from` (bounded retry on transient sharing violations on Windows). */
    replaceFile(from: string, to: string, options?: ReplaceFileOptions): void;
    /** Publish `from` at `to` without overwriting an existing entry; returns `'exists'` when `to` already exists. */
    publishExclusive(from: string, to: string): 'published' | 'exists';
    /** Open an existing regular file refusing symlinks/reparse points and blocking devices. */
    openNoFollow(path: string, flags?: number): number;
    /** Release pointer (`current` / `previous`): relative symlink on POSIX, small text file on Windows. */
    releasePointer: {
      read(dir: string, name: string): string | null;
      write(dir: string, name: string, targetName: string | null): void;
    };
    /** Create a directory link without requiring elevated rights (POSIX dir symlink; Windows NTFS junction). */
    linkDirectory(target: string, linkPath: string): void;
    /** Read a directory link's resolved target path, or null when absent or not a link. */
    readDirectoryLink(linkPath: string): string | null;
    /** Remove a directory link without deleting its target directory's contents. */
    removeDirectoryLink(linkPath: string): void;
  };

  commands: {
    readonly pathDelimiter: ':' | ';';
    readonly defaultPath: string;
    /** Host environment variable names forwarded to spawned child processes. */
    readonly childEnvironmentNames: readonly string[];
    /** Look up an environment variable (case-insensitive on Windows). */
    envGet(env: Readonly<Record<string, string | undefined>>, name: string): string | undefined;
    /** Set an environment variable, removing case-variant duplicates on Windows (e.g. `Path` vs `PATH`). */
    envSet(env: Record<string, string | undefined>, name: string, value: string): void;
    /** Delete an environment variable (and any case-variant duplicates on Windows). */
    envDelete(env: Record<string, string | undefined>, name: string): void;
    /** Return a clean string-valued environment map with unified casing on Windows. */
    normalizeEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string>;
    /** Build a child environment from `source`, setting `PATH` cleanly and merging `extra`. */
    childEnvironment(
      source: Readonly<Record<string, string | undefined>>,
      pathValue: string,
      extra?: Readonly<Record<string, string | undefined>>,
    ): Record<string, string>;
    /** Resolve `command` against `PATH` (and `PATHEXT` on Windows); null when not found or not runnable. */
    findExecutable(command: string, env: Readonly<Record<string, string | undefined>>, cwd?: string): string | null;
    /** Build a safe direct-spawn plan for `command` and `args` (unwrapping npm `.cmd` shims on Windows). */
    planLaunch(
      command: string,
      args: readonly string[],
      env: Readonly<Record<string, string | undefined>>,
      cwd?: string,
    ): LaunchPlan;
    /** Path to the npm CLI script paired with `nodeExecutable`. */
    npmCliPath(nodeExecutable: string): string;
    /** Directory where `npm install -g --prefix <prefix> <packageName>` places the package. */
    npmGlobalPackageDir(prefix: string, packageName: string): string;
    /** Launcher command to open `url` in the user's browser, or null when no desktop browser is available. */
    browserCommand(url: string, env: Readonly<Record<string, string | undefined>>): { command: string; args: string[] } | null;
    /** Quote an argument or path for copy-pasteable CLI instructions shown to the user. */
    quoteForDisplay(value: string): string;
  };

  run: {
    /**
     * Start a process that leads its own group. With `unit`, the process also leaves serve's service, so stopping
     * or restarting serve does not stop it; the host names it `unit` where it has such a name.
     */
    spawnDetached(command: string, args: readonly string[], options: SpawnOptions, unit?: string): ChildProcess;
    /** Build an opaque group handle for `pid` (recording start identity to prevent PID-reuse signaling). */
    groupHandle(pid: number, started?: string | null): ProcessGroupHandle;
    /** True when the process group still has live members; false when gone or PID was reused. */
    isGroupAlive(group: ProcessGroupHandle): boolean;
    /** Ask the group to stop gracefully (POSIX SIGTERM; Windows shared Named Event). Returns false if already gone or target cannot accept a graceful request. */
    requestGroupStop(group: ProcessGroupHandle): boolean;
    /** Forcefully stop the group (POSIX SIGKILL; Windows TerminateJobObject). Returns true on delivery, false when already gone. */
    forceStopGroup(group: ProcessGroupHandle): boolean;
    /**
     * Stop every process but this one left in the unit `spawnDetached` placed this process in, also those that left
     * its process group, and return once none is left; a process without a unit of its own has none to stop. With
     * `recorded`, the unit is instead the one a process ran in: `scope` is what `scope(pid)` read of it, and only a
     * unit `ours` names (by its name) and this process is not in is stopped, so a recovery stops a lost manager's unit
     * and never its own. Reports whether any remaining processes needed termination.
     */
    stopUnitOthers(recorded?: { scope: string; ours: (unit: string) => boolean }): Promise<boolean>;
    /** What names this boot of the host, as an opaque value: a recorded PID means nothing on another boot. */
    bootId(): string;
    /** The unit process `pid` runs in, as an opaque value `stopUnitOthers` reads; null when it has ended or the host has none. */
    scope(pid: number): string | null;
    /** Extract the `unit` name from an opaque `scope` string returned by `scope(pid)`, or null when none. */
    unitFromScope(scope: string | null): string | null;
    /** When process `pid` started, as an opaque value; null when no such process. Tells a reused PID apart. */
    started(pid: number): string | null;
    /** Live member PIDs currently in process group/job `group`. */
    groupMembers(group: number): number[];
    /** Scope members (except this manager), or the root and its descendants from one snapshot. */
    commandProcesses(root: number, scope: string | null): RunProcess[];
    /** Environment names a detached process needs from its caller to place its own children (`unit`). */
    readonly environment: readonly string[];
    /** This user's processes and their command lines: which release a process runs shows in its paths. */
    processes(): HostProcess[];
    /** Register a graceful shutdown callback (POSIX SIGINT/SIGTERM; Windows SIGINT + shared Named Event). */
    onShutdownSignal(handler: () => void): () => void;
  };

  /** The user's service manager that keeps serve running (systemd user units, launchd agents, Windows Task Scheduler). */
  service: {
    readonly managerName: string;
    readonly unavailableAdvice: string;
    conflictAdvice(name: string): string;
    removalCommands(name: string, env: Readonly<Record<string, string | undefined>>): string;
    observe(definition: ServiceDefinition): ServiceObservation;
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
    restarts(name: string): number;
  };
};
