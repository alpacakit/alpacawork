import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, linkSync, openSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { hasCode } from '../errors.js';
import type { HostAdapter } from './types.js';

export const fileOperations = {
  syncFile: (fd: number) => fsyncSync(fd),
  publish: (source: string, destination: string) => linkSync(source, destination),
};

export function releaseName(value: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(value) || value.endsWith('.')) throw new Error('Invalid release name');
  return value;
}

export function writePointer(path: string, value: string, files: Pick<HostAdapter['files'], 'replace' | 'syncDirectory'>): void {
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    const fd = openSync(temporary, 'wx', 0o600);
    try { writeFileSync(fd, value); fsyncSync(fd); } finally { closeSync(fd); }
    files.replace(temporary, path);
    files.syncDirectory(dirname(path));
  } finally {
    try { unlinkSync(temporary); } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
  }
}
