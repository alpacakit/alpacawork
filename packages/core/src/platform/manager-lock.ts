import type { SpawnOptions } from 'node:child_process';

export const managerLockDescriptor = 3;
export function managerStdio(options: SpawnOptions, lock: number, ipc = false): SpawnOptions['stdio'] {
  const io = Array.isArray(options.stdio) ? options.stdio.slice(0, managerLockDescriptor) : [];
  while (io.length < managerLockDescriptor) io.push(typeof options.stdio === 'string' ? options.stdio : 'pipe');
  return ipc ? [...io, lock, 'ipc'] : [...io, lock];
}
