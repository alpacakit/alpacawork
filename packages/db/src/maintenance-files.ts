/** Durability and resumable stages used by migration and recovery. */
import { createHash } from 'node:crypto';
import { closeSync, constants, openSync, readSync, statSync } from 'node:fs';
import { platform } from '@alpacawork/core';
/** Stream large database backups without allocating their entire contents. */
export function fileHash(file: string): string {
  const hash = createHash('sha256'), buffer = Buffer.alloc(1 << 20), fd = openSync(file, constants.O_RDONLY);
  try { let n; while ((n = readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, n)); }
  finally { closeSync(fd); }
  return hash.digest('hex');
}
export function syncFile(file: string): void {
  if (statSync(file).isDirectory()) platform.files.syncDirectory(file);
  else platform.files.syncFilePath(file);
}
export function openMaintenanceStage(file: string): number {
  const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC, 0o600);
  try { platform.user.restrictPrivate(file); }
  catch (error) { closeSync(fd); throw error; }
  return fd;
}
