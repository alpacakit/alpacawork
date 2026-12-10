import { type Stats, closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { hasCode } from '@alpacawork/core';
import { RUN_FILES } from '@alpacawork/contract/run';
import { RunFileRejected } from '../runs/files.js';
import { tallySchema, type Tally } from '../agents/adapters/tally.js';

const MAX_TALLY = 8 * 1024 * 1024;

export function ordinaryFile<T>(path: string, read: (fd: number, size: number, stat: Stats) => T): T {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new RunFileRejected('Expected a regular Run file');
    return read(fd, stat.size, stat);
  } finally { closeSync(fd); }
}

const expectedMissing = (error: unknown) =>
  ['ENOENT', 'ELOOP', 'ENOTDIR'].some(code => hasCode(error, code)) || error instanceof RunFileRejected || error instanceof SyntaxError;

const parseTally = (text: string): Tally | null => {
  const parsed = tallySchema.safeParse(JSON.parse(text));
  return parsed.success ? parsed.data : null;
};

/** One read of the current cache format, shared with the worker that replaces older versions. */
export type TallyObservation = { tally: Tally; observedAt: number };
export type RunTallyObservation = TallyObservation & { id: string };

export function readRunTallyObservation(folder: string): TallyObservation | null {
  try {
    if (!lstatSync(dirname(folder)).isDirectory() || !lstatSync(folder).isDirectory()) return null;
    return ordinaryFile(join(folder, RUN_FILES.tally), (fd, size, stat) => {
      if (size > MAX_TALLY) return null;
      const tally = parseTally(readFileSync(fd, 'utf8'));
      return tally ? { tally, observedAt: Math.ceil(stat.mtimeMs) } : null;
    });
  } catch (error) {
    if (expectedMissing(error)) return null;
    throw error;
  }
}

/** The same cache format and regular-file checks, without blocking the HTTP listener on the filesystem. */
async function readRunTallyAsync(folder: string): Promise<Tally | null> {
  try {
    if (!(await lstat(dirname(folder))).isDirectory() || !(await lstat(folder)).isDirectory()) return null;
    const file = await open(join(folder, RUN_FILES.tally), constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat();
      if (!stat.isFile()) throw new RunFileRejected('Expected a regular Run file');
      return stat.size <= MAX_TALLY ? parseTally(await file.readFile('utf8')) : null;
    } finally { await file.close(); }
  } catch (error) {
    if (expectedMissing(error)) return null;
    throw error;
  }
}

export function readRunTally(folder: string): Tally | null;
export function readRunTally(folder: string, mode: 'async'): Promise<Tally | null>;
export function readRunTally(folder: string, mode?: 'async') {
  return mode === 'async' ? readRunTallyAsync(folder) : readRunTallyObservation(folder)?.tally ?? null;
}
