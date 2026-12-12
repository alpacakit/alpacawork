import { randomUUID } from 'node:crypto';
import { closeSync, constants, fsyncSync, linkSync, openSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { hasCode } from '../errors.js';
import { withResources } from '../resource-scope.js';
import type { HostAdapter } from './types.js';

export const fileOperations = {
  syncFile: (fd: number) => fsyncSync(fd),
  publish: (source: string, destination: string) => linkSync(source, destination),
};

export function releaseName(value: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(value) || value.endsWith('.')) throw new Error('Invalid release name');
  return value;
}

export function writePrivateFile(
  path: string,
  data: string | Uint8Array,
  files: Pick<HostAdapter['files'], 'syncFile' | 'replace' | 'syncDirectory'>,
  user: Pick<HostAdapter['user'], 'restrictPrivate'>,
): void {
  const directory = dirname(path);
  const temporary = join(directory, `.${basename(path)}.${randomUUID()}.tmp`);
  withResources(resources => {
    const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    const cancelUnlink = resources.defer(() => {
      try { unlinkSync(temporary); } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
    });
    withResources(file => {
      file.defer(() => closeSync(fd));
      user.restrictPrivate(temporary);
      writeFileSync(fd, data);
      files.syncFile(fd);
    });
    files.replace(temporary, path);
    cancelUnlink();
    files.syncDirectory(directory);
  });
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
