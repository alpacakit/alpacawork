/** Select one host implementation before storage or Run control starts. */
import { PROBLEM_CODE, Problem } from '../errors.js';
import { darwinAdapter } from './darwin.js';
import { linuxAdapter } from './linux.js';
import { windowsAdapter } from './windows.js';
import { TARGETS } from './targets.js';
import { configDirectory } from './user-config.js';
import type { Environment, HostAdapter } from './types.js';

const hosts = [darwinAdapter, linuxAdapter, windowsAdapter];

function selectHost(): HostAdapter {
  for (const adapter of hosts) {
    const target = TARGETS[adapter.target];
    if (target.os === process.platform && target.arch === process.arch) return adapter;
  }
  throw new Problem(PROBLEM_CODE.unsupportedPlatform,
    `alpacawork requires macOS arm64, Linux x64 or Windows x64; ${process.platform} ${process.arch} is unsupported`);
}

export const platform = selectHost();

export const userConfigDirectory = (env: Environment): string => configDirectory(env, platform.user.home(env));

/** `paths`, then each of `more` that names none of the folders before it. */
function withFolders(paths: readonly string[], more: readonly string[]): string {
  const all = [...paths];
  for (const path of more) if (path && !all.some(existing => platform.paths.same(existing, path))) all.push(path);
  return all.join(platform.commands.pathDelimiter);
}
export function environmentWithPath(env: Environment, first: string, fallback = ''): NodeJS.ProcessEnv {
  const commands = platform.commands;
  return { ...commands.childEnvironment(env),
    PATH: withFolders([], [first, ...(commands.path(env) || fallback).split(commands.pathDelimiter)]) };
}
/** `path` as written, then the folders only `added` has: what `path` finds stays first. */
export function extendPath(path: string, added: string): string {
  const { pathDelimiter } = platform.commands;
  return withFolders(path ? path.split(pathDelimiter) : [], added.split(pathDelimiter).filter(platform.paths.isAbsolute));
}
export function browserCommand(url: string, env: Environment, host?: string) {
  const adapter = host === undefined ? platform : hosts.find(adapter => TARGETS[adapter.target].os === host);
  return adapter?.commands.browser(url, env) ?? null;
}

/** Select service guidance for a named host when generating instructions for a different machine. */
export function serviceForHost(host?: string): HostAdapter['service'] {
  return hosts.find(adapter => TARGETS[adapter.target].os === host)?.service ?? platform.service;
}

/** Creation mode used by database and protocol files on hosts that support Unix modes. */
export const FILE_MODE = 0o600;
export const { tryLock, trySharedLock, unlock } = platform.files;

export function isSandboxed(): boolean {
  try { return platform.user.isSandboxed(); }
  catch (cause) {
    throw new Problem(PROBLEM_CODE.unavailable, 'Cannot determine whether the caller is sandboxed', undefined,
      { cause, reason: { kind: 'cannot_determine_whether_caller_sandboxed' } });
  }
}
