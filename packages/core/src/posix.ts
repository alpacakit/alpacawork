/** Descriptor and sandbox operations delegated to the selected host adapter. No native library loads on import. */
import { platform } from './platform/index.js';
import { PROBLEM_CODE, Problem } from './errors.js';

export function isSandboxed(): boolean {
  try { return platform.isSandboxed(); }
  catch {
    throw new Problem(PROBLEM_CODE.unavailable, 'Cannot determine whether the caller is sandboxed', undefined,
      { reason: { kind: 'cannot_determine_whether_caller_sandboxed' } });
  }
}

/** Creation mode used by DB files. */
export const FILE_MODE = 0o600;

/** Takes the exclusive lock without waiting; false when another holder has it. */
export function tryLock(fd: number): boolean {
  return platform.files.tryLock(fd);
}

/** Takes a shared lock without waiting; multiple readers may hold it. */
export function trySharedLock(fd: number): boolean {
  return platform.files.trySharedLock(fd);
}

export function unlock(fd: number): void {
  platform.files.unlock(fd);
}
