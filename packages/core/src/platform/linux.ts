import { release } from 'node:os';
import { posixCommands, posixFiles, posixPaths, posixRealPathOfFd, posixUser } from './posix-boundary.js';
import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, statfsSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import type { Environment, HostAdapter, InstallationIssue } from './types.js';
import { linuxRun } from './linux-process.js';
import { systemdService } from './systemd-service.js';

function isSandboxed(): boolean {
  try {
    const status = readFileSync('/proc/self/status', 'utf8');
    const seccomp = /^Seccomp:[ \t]*(\d+)$/m.exec(status)?.[1];
    const noNewPrivs = /^NoNewPrivs:[ \t]*(\d+)$/m.exec(status)?.[1];
    const capabilities = /^CapEff:[ \t]*([0-9a-fA-F]+)$/m.exec(status)?.[1];
    // SELinux returns a NUL-terminated initial context before a policy is loaded.
    const rawProfile = readFileSync('/proc/self/attr/current', 'utf8');
    const profile = rawProfile.trim();
    const uidMap = readFileSync('/proc/self/uid_map', 'utf8').trim();
    const euid = process.geteuid?.();
    if (euid !== undefined && seccomp !== undefined && noNewPrivs !== undefined && capabilities && profile && uidMap)
      return euid === 0 || seccomp !== '0' || noNewPrivs !== '0' ||
        !/^0+$/.test(capabilities) || (profile !== 'unconfined' && rawProfile !== 'kernel\0') ||
        !/^0\s+0\s+4294967295$/.test(uidMap);
  } catch { /* An unknown isolation state cannot authorize run control. */ }
  throw new Error('Cannot determine whether the caller is sandboxed');
}

export const isWsl = (env: Environment) => /microsoft/i.test(release()) || !!env.WSL_DISTRO_NAME;

export function linuxInstallationIssue(path: string, env: Environment, host = {
  root: process.geteuid?.() === 0, wsl: isWsl(env), filesystem: (value: string) => statfsSync(value).type,
}): InstallationIssue | null {
  if (host.root) return 'root';
  if (posixUser.underSudo(env)) return 'sudo';
  if (!host.wsl) return null;
  if (/^\/mnt\/[a-z](?:\/|$)/i.test(path) || /^\/{2}|^[a-z]:/i.test(path)) return 'wsl_filesystem_refused';
  let parent = path;
  while (!existsSync(parent)) {
    parent = dirname(parent);
    if (parent === '/') return 'wsl_filesystem_unknown';
  }
  const excluded = [0x01021997, 0x5346544e, 0x4d44, 0x2011bab0, 0xff534d42, 0xfe534d42, 0x65735546];
  return excluded.includes(host.filesystem(parent) >>> 0) ? 'wsl_filesystem_refused' : null;
}

export const linuxAdapter: HostAdapter = {
  target: 'linux-x64-glibc',
  telemetry: { get os() { return /microsoft/i.test(release()) ? 'wsl' as const : 'linux' as const; }, arch: 'x64' },
  paths: posixPaths,
  files: { ...posixFiles, realPathOfFd: (fd, fallbackPath) => posixRealPathOfFd(fd, fallbackPath, true) },
  commands: { ...posixCommands, browser(url, env) {
    if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) return posixCommands.plan('rundll32.exe', ['url.dll,FileProtocolHandler', url], env);
    return env.DISPLAY || env.WAYLAND_DISPLAY ? posixCommands.plan('xdg-open', [url], env) : null;
  } },
  user: { ...posixUser, isSandboxed, installationIssue: linuxInstallationIssue },
  decodeImage(absolute) {
    try {
      execFileSync('/usr/bin/ffmpeg', ['-v', 'error', '-xerror', '-i', absolute, '-f', 'null', '-'],
        { timeout: 5000, stdio: 'ignore' });
      return true;
    } catch { return false; }
  },
  folderDialog(start, title, env) {
    if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return null;
    // GNOME's and KDE's own choosers; the first found on PATH is the one shown.
    const found = (name: string) => (env.PATH ?? '').split(delimiter).filter(Boolean).map(folder => join(folder, name)).find(path => {
      try { accessSync(path, constants.X_OK); return true; } catch { return false; }
    });
    // Both end with status 1 when closed, and also when they cannot reach the display ("Failed to open display",
    // "could not connect to display").
    const cancelled = (status: number | null, stderr: string) => status === 1 && !/\bdisplay\b/i.test(stderr);
    const zenity = found('zenity');
    if (zenity) return { command: zenity, args: ['--file-selection', '--directory', `--title=${title}`, `--filename=${start.replace(/\/*$/, '/')}`], cancelled };
    const kdialog = found('kdialog');
    if (kdialog) return { command: kdialog, args: ['--title', title, '--getexistingdirectory', start], cancelled };
    return null;
  },
  run: linuxRun,
  service: systemdService,
};
