import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostAdapter } from './types.js';
import { posixRun } from './posix-process.js';
import { createPosixCommands, createPosixFiles, loadPosixLibc, posixPaths, posixUser } from './posix-common.js';
import { launchdService } from './launchd-service.js';

const DARWIN_LIBC = '/usr/lib/libSystem.B.dylib';

let sandboxCheckFn: ((pid: number, operation: string | null, type: number) => number) | undefined;

export const darwinAdapter: HostAdapter = {
  target: 'darwin-arm64',
  arch: 'arm64',
  telemetryOs: () => 'darwin',
  isSandboxed() {
    sandboxCheckFn ??= loadPosixLibc(DARWIN_LIBC).libc.func('int sandbox_check(int pid, const char *operation, int type)') as
      (pid: number, operation: string | null, type: number) => number;
    const result = sandboxCheckFn(process.pid, null, 0);
    if (result === 1) return true;
    if (result === 0) return false;
    throw new Error('Cannot determine whether the caller is sandboxed');
  },
  canDecodeImage(absolute) {
    const scratch = mkdtempSync(join(tmpdir(), 'alpacawork-report-image-'));
    try {
      execFileSync('/usr/bin/sips', ['-s', 'format', 'png', '--out', join(scratch, 'decoded.png'), absolute],
        { timeout: 5000, stdio: 'ignore' });
      return true;
    } catch { return false; }
    finally { rmSync(scratch, { recursive: true, force: true }); }
  },
  folderDialog(start, title) {
    // Finder's chooser, brought to the front (a background service's window opens behind the others otherwise). Every
    // AppleScript error ends osascript with status 1; a cancel is error -128.
    return { command: '/usr/bin/osascript', args: ['-e', 'on run argv', '-e', 'tell current application to activate',
      '-e', 'POSIX path of (choose folder with prompt (item 2 of argv) default location (POSIX file (item 1 of argv)))',
      '-e', 'end run', start, title],
    cancelled: (status, stderr) => status === 1 && stderr.includes('(-128)') };
  },
  user: posixUser,
  paths: posixPaths,
  files: createPosixFiles(DARWIN_LIBC),
  commands: createPosixCommands(url => ({ command: 'open', args: [url] })),
  run: posixRun,
  service: launchdService,
};
