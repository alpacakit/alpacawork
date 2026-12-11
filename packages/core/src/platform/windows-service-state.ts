import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { hasCode } from '../errors.js';
import { writePointer } from './files.js';
import { windowsFiles } from './windows-files.js';

export type ServiceState = {
  phase: 'running' | 'retrying' | 'stopped' | 'exhausted';
  restarts: number;
  lastExitCode: number | null;
  serving?: { pid: number; started: string };
};

// The fixed launcher must read its definition and locate the release before it can load native code.
export function readLauncherInput(path: string, maximum: number): string {
  const expected = lstatSync(path, { bigint: true });
  if (!expected.isFile()) throw new Error(`Expected a regular file: ${path}`);
  const fd = openSync(path, 'r');
  try {
    const actual = fstatSync(fd, { bigint: true });
    if (actual.dev !== expected.dev || actual.ino !== expected.ino || actual.size > maximum)
      throw new Error(`File changed or exceeds its limit: ${path}`);
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

export function serviceArtifacts(definition: string) {
  const base = definition.slice(0, -'.json'.length);
  return { state: base + '.state.json', log: base + '.log', launcher: base + '.mjs' };
}

export function readServiceState(path: string): ServiceState | null {
  let fd;
  try { fd = windowsFiles.openNoFollow(path, constants.O_RDONLY); }
  catch (error) { if (hasCode(error, 'ENOENT')) return null; throw error; }
  try {
    if (fstatSync(fd).size > 2048) throw new Error('Service state is too large');
    const state: ServiceState = JSON.parse(readFileSync(fd, 'utf8'));
    if (!['running', 'retrying', 'stopped', 'exhausted'].includes(state.phase) ||
        !Number.isSafeInteger(state.restarts) || state.restarts < 0 ||
        (state.lastExitCode !== null && !Number.isInteger(state.lastExitCode)) ||
        (state.serving !== undefined && (state.phase !== 'running' || !state.serving ||
          !Number.isInteger(state.serving.pid) || state.serving.pid < 1 || state.serving.pid > 0xffffffff ||
          typeof state.serving.started !== 'string' || !/^[1-9]\d*$/.test(state.serving.started))))
      throw new Error('Invalid Windows service state');
    return state;
  } finally { closeSync(fd); }
}

export function writeServiceState(path: string, state: ServiceState): void {
  writePointer(path, JSON.stringify(state) + '\n', windowsFiles);
}
