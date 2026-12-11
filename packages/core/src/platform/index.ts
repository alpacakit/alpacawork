/** Select one host implementation before storage or Run control starts. */
import { PROBLEM_CODE, Problem } from '../errors.js';
import { darwinAdapter } from './darwin.js';
import { linuxAdapter } from './linux.js';
import { windowsAdapter } from './windows.js';
import { TARGETS } from './targets.js';
import type { HostAdapter } from './types.js';

function selectHost(): HostAdapter {
  for (const adapter of [darwinAdapter, linuxAdapter, windowsAdapter]) {
    const target = TARGETS[adapter.target];
    if (target.os === process.platform && target.arch === process.arch) return adapter;
  }
  throw new Problem(PROBLEM_CODE.unsupportedPlatform,
    `alpacawork requires macOS arm64, Linux x64 or Windows x64; ${process.platform} ${process.arch} is unsupported`);
}

export const platform = selectHost();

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
