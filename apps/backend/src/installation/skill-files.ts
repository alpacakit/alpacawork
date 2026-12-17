/** Ordinary filesystem operations used by the overwrite writer. */
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { platform, withResources } from '@alpacawork/core';
export function syncDirectory(path: string): void {
  platform.files.syncDirectory(path);
}
export function readRecord(path: string): unknown | null {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  return withResources(resources => { resources.defer(() => closeSync(fd)); return JSON.parse(readFileSync(fd, 'utf8')); });
}
export function publishRecord(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  platform.files.writePrivate(path, JSON.stringify(value));
}
export const exists = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
